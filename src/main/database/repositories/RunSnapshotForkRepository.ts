import { randomUUID } from 'node:crypto';
import { ContractError } from '../../../shared/contracts/errors';
import { sequenceSchema } from '../../../shared/schemas/common';
import { runForkOriginSchema, type RunForkOrigin } from '../../../shared/schemas/run';
import { STANDALONE_ROOM_NAME, type PersistedRunEvent, type RunRecord } from '../types';
import type { ArtifactRepository } from './ArtifactRepository';
import { now, type RepositoryContext } from './context';
import type { DocumentAttachmentRepository } from './DocumentAttachmentRepository';
import type { GroupChatRepository } from './GroupChatRepository';
import type { HostActionRepository } from './HostActionRepository';
import type { ProviderKeyRepository } from './ProviderKeyRepository';
import type { RoomAgentRepository } from './RoomAgentRepository';
import type { RunExecutionRepository } from './RunExecutionRepository';
import type { UsageSummaryRepository } from './UsageSummaryRepository';

type RunSnapshotFacadeHooks = {
  getRun: (id: string) => RunRecord | undefined;
};

/** Aggregates read-only Run snapshots/subscriptions and handles atomic Run forking. */
export class RunSnapshotForkRepository {
  private readonly facade: RunSnapshotFacadeHooks;

  constructor(
    private readonly ctx: RepositoryContext,
    private readonly providerKeys: ProviderKeyRepository,
    private readonly usageSummaries: UsageSummaryRepository,
    private readonly groupChats: GroupChatRepository,
    private readonly hostActions: HostActionRepository,
    private readonly roomAgents: RoomAgentRepository,
    private readonly docAttachments: DocumentAttachmentRepository,
    private readonly artifacts: ArtifactRepository,
    private readonly runExecution: RunExecutionRepository,
    facade?: RunSnapshotFacadeHooks,
  ) {
    this.facade = facade ?? { getRun: id => this.runExecution.getRun(id) };
  }

  readRunSnapshot(runId: string) {
    return this.ctx.transaction(() => {
      const run = this.facade.getRun(runId);
      if (!run) throw new Error('Run not found');
      const ids = this.ctx.db.prepare('SELECT id FROM messages WHERE run_id=? ORDER BY sort_key').pluck().all(runId) as string[];
      const taskAttachments = this.docAttachments.getTaskAttachments(runId);
      const taskDocuments = this.docAttachments.getTaskDocuments(runId);
      const projectDocuments = this.docAttachments.getRunProjectDocuments(runId);
      // D168: the 项目说明 as it reads now, so a change reaches the next request of a discussion that is still going.
      const room = this.roomAgents.getRoomConfiguration(run.roomId);
      const projectBrief = room?.kind === 'project' ? room.brief.trim() : '';
      let forkedFrom: RunForkOrigin | undefined;
      if (run.forkedFromRunId && run.forkedAtMessageNumber) {
        const origin = this.ctx.db.prepare('SELECT id,room_id AS roomId,title,task FROM workflow_runs WHERE id=?').get(run.forkedFromRunId) as
          | { id: string; roomId: string; title: string | null; task: string | null }
          | undefined;
        if (origin) {
          const originTitle = (origin.title?.trim() || origin.task?.trim() || '').slice(0, 80);
          forkedFrom = runForkOriginSchema.parse({
            runId: origin.id,
            roomId: origin.roomId,
            ...(originTitle ? { title: originTitle } : {}),
            ...(run.forkedFromMessageId ? { messageId: run.forkedFromMessageId } : {}),
            messageNumber: run.forkedAtMessageNumber,
          });
        }
      }
      return {
        run,
        ...(projectBrief ? { projectBrief } : {}),
        ...(forkedFrom ? { forkedFrom } : {}),
        turns: this.runExecution.listTurns(runId),
        messages: ids.map(id => this.runExecution.getMessage(id)!),
        ...(taskAttachments.length ? { taskAttachments } : {}),
        ...(taskDocuments.length ? { taskDocuments } : {}),
        ...(projectDocuments.length ? { projectDocuments } : {}),
        attempts: this.runExecution.listAttempts(runId),
        sequence: this.runExecution.getRunEventSequence(runId),
        versions: this.runExecution.listVersions(runId),
        hostActions: this.hostActions.listHostActions(runId),
        instructions: this.hostActions.listInstructionRevisions(runId),
        usage: this.usageSummaries.listRunUsage(runId),
        summaries: this.usageSummaries.listSummaries(runId),
        continuations: this.hostActions.listContinuations(runId),
        artifactRequestIds: this.artifacts.listArtifactRequestIds(runId),
        groupChatRound: this.groupChats.latestGroupChatRound(runId),
        scheduleRequests: this.groupChats.listScheduleRequests(runId),
        blindBatches: this.groupChats.listBlindBatches(runId),
      };
    });
  }

  readRunSubscription(runId: string, cursor: number) {
    sequenceSchema.parse(cursor);
    return this.ctx.transaction(() => {
      const snapshot = this.readRunSnapshot(runId);
      if (cursor > snapshot.sequence) return { ...snapshot, events: [] as PersistedRunEvent[], resyncRequired: true };
      try {
        const page = this.runExecution.listRunEvents(runId, { cursor, throughSequence: snapshot.sequence, limit: 500 });
        const complete = !page.hasMore && page.nextCursor === snapshot.sequence && page.events.every((e, i) => e.sequence === cursor + i + 1);
        return { ...snapshot, events: complete ? page.events : [], resyncRequired: !complete };
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { ...snapshot, events: [] as PersistedRunEvent[], resyncRequired: true };
      }
    });
  }

  /**
   * D185: atomically forks a discussion at any completed public message without mutating the source Run.
   * Standalone forks create an isolated standalone room with remapped agent IDs; project forks stay in the
   * same project room. Never clones request_usage rows so token ledgers are never double-counted.
   */
  forkRunFromMessage(input: { sourceRunId: string; targetMessageId: string; title?: string; newId?: () => string }): {
    runId: string;
    roomId: string;
    roomKind: 'project' | 'standalone';
    title?: string;
    forkedAtMessageNumber: number;
  } {
    this.ctx.assertInitialized();
    const genId = input.newId ?? randomUUID;
    return this.ctx.transaction(() => {
      const sourceRun = this.runExecution.getRun(input.sourceRunId);
      if (!sourceRun) throw new ContractError('not_found');
      if (sourceRun.task === null || !sourceRun.task.trim() || sourceRun.membersSnapshot === null) {
        throw new ContractError('invalid_state');
      }
      const sourceRoom = this.roomAgents.getRoomConfiguration(sourceRun.roomId);
      if (!sourceRoom) throw new ContractError('not_found');
      if (sourceRoom.kind === 'lineup' || sourceRoom.archivedAt) throw new ContractError('invalid_state');

      const snapshot = this.readRunSnapshot(input.sourceRunId);
      const versionsByMsg = new Map(snapshot.versions.map(v => [v.messageId, v]));
      const slotOrder = new Map<string, number>();
      snapshot.messages.forEach((msg, index) => {
        const slotId = versionsByMsg.get(msg.id)?.slotId ?? msg.id;
        if (!slotOrder.has(slotId)) slotOrder.set(slotId, index);
      });
      const ordered = [...snapshot.messages.entries()]
        .sort(([a, left], [b, right]) => {
          const lv = versionsByMsg.get(left.id);
          const rv = versionsByMsg.get(right.id);
          const lp = lv && lv.versionNumber > 1 ? slotOrder.get(lv.slotId)! : a;
          const rp = rv && rv.versionNumber > 1 ? slotOrder.get(rv.slotId)! : b;
          return lp - rp || a - b;
        })
        .map(([, msg]) => msg);
      const publicMessages = ordered.filter(msg => {
        if (msg.senderType !== 'user' && msg.senderType !== 'agent') return false;
        const version = versionsByMsg.get(msg.id);
        return (!version || version.active) && msg.status === 'completed';
      });
      const targetIndex = publicMessages.findIndex(msg => msg.id === input.targetMessageId);
      if (targetIndex < 0) {
        const exists = snapshot.messages.some(msg => msg.id === input.targetMessageId);
        throw new ContractError(exists ? 'invalid_state' : 'not_found');
      }
      const chosen = publicMessages.slice(0, targetIndex + 1);
      const forkedAtMessageNumber = targetIndex + 1;
      const timestamp = now();

      let targetRoomId = sourceRoom.id;
      let agentIdMap: Map<string, string> | undefined;
      if (sourceRoom.kind === 'standalone') {
        targetRoomId = genId();
        agentIdMap = new Map<string, string>();
        this.ctx.db
          .prepare("INSERT INTO rooms(id,name,objective,kind,default_mode,created_at,updated_at) VALUES(?,?,'','standalone',?,?,?)")
          .run(targetRoomId, STANDALONE_ROOM_NAME, sourceRoom.defaultMode, timestamp, timestamp);
        const sortedMembers = [...sourceRun.membersSnapshot].sort((a, b) => a.displayOrder - b.displayOrder);
        sortedMembers.forEach((member, index) => {
          const clonedAgentId = genId();
          agentIdMap!.set(member.agentId, clonedAgentId);
          const hasProvider = member.providerId !== null && member.modelId !== null && Boolean(this.providerKeys.getProviderConfiguration(member.providerId));
          this.roomAgents.createAgent({
            id: clonedAgentId,
            roomId: targetRoomId,
            displayName: member.displayName,
            roleTemplateId: member.roleTemplateId,
            systemPrompt: member.systemPrompt,
            providerId: hasProvider ? member.providerId : null,
            modelId: hasProvider ? member.modelId : null,
            enabled: true,
            displayOrder: index,
          });
        });
      }

      const remapValue = (value: unknown): unknown => {
        if (!agentIdMap) return value;
        if (typeof value === 'string') return agentIdMap.get(value) ?? value;
        if (Array.isArray(value)) return value.map(remapValue);
        if (value && typeof value === 'object') {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value)) out[k] = remapValue(v);
          return out;
        }
        return value;
      };

      const clonedMembers = sourceRun.membersSnapshot.map(member => ({
        ...member,
        agentId: agentIdMap?.get(member.agentId) ?? member.agentId,
      }));
      const clonedWorkflowSnapshot = remapValue(sourceRun.workflowSnapshot) as Record<string, unknown>;

      const turnsById = new Map(snapshot.turns.map(turn => [turn.id, turn]));
      const attemptsByMessageId = new Map(snapshot.attempts.map(attempt => [attempt.messageId, attempt]));
      const clonedAgentMessages = chosen.filter(msg => msg.senderType === 'agent' && msg.turnId && turnsById.has(msg.turnId));
      const clonedTurnCount = clonedAgentMessages.length;

      const baseTitle = (input.title?.trim() || sourceRun.title?.trim() || sourceRun.task.trim().replace(/\s+/gu, ' ')).trim();
      const forkTitle = input.title?.trim()
        ? input.title.trim().slice(0, 60)
        : `${baseTitle.replace(/（分支）$/u, '').slice(0, 54).trim() || '讨论'}（分支）`;

      const newRunId = genId();
      const maxTurns = Math.max(sourceRun.maxTurns, clonedTurnCount + 12);
      this.ctx.db
        .prepare(
          `INSERT INTO workflow_runs(
        id,room_id,status,mode,workflow_snapshot,max_turns,max_duration_ms,output_token_limit,
        created_at,updated_at,started_at,finished_at,task,title,members_snapshot,next_turn_index,elapsed_execution_ms,
        forked_from_run_id,forked_from_message_id,forked_at_message_number
      ) VALUES(?,?,'completed',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          newRunId,
          targetRoomId,
          sourceRun.mode,
          JSON.stringify(clonedWorkflowSnapshot),
          maxTurns,
          sourceRun.maxDurationMs,
          sourceRun.outputTokenLimit,
          timestamp,
          timestamp,
          timestamp,
          timestamp,
          sourceRun.task,
          forkTitle,
          JSON.stringify(clonedMembers),
          clonedTurnCount,
          0,
          sourceRun.id,
          input.targetMessageId,
          forkedAtMessageNumber,
        );

      // Copy goal images, goal documents, project documents and valid project artifact references.
      (snapshot.taskAttachments ?? []).forEach((img, position) => {
        this.ctx.db.prepare('INSERT INTO run_task_attachments(run_id,position,sha256) VALUES(?,?,?)').run(newRunId, position, img.id);
      });
      (snapshot.taskDocuments ?? []).forEach((doc, position) => {
        this.ctx.db.prepare('INSERT INTO run_task_documents(run_id,position,document_id) VALUES(?,?,?)').run(newRunId, position, doc.id);
      });
      if (sourceRoom.kind === 'project') {
        (snapshot.projectDocuments ?? []).forEach((doc, position) => {
          this.ctx.db.prepare('INSERT INTO run_project_documents(run_id,position,document_id) VALUES(?,?,?)').run(newRunId, position, doc.id);
        });
        const artifactVersionIds = this.ctx.db
          .prepare('SELECT artifact_version_id FROM discussion_artifact_refs WHERE run_id=? ORDER BY created_at,rowid')
          .pluck()
          .all(sourceRun.id) as string[];
        if (artifactVersionIds.length) {
          this.artifacts.insertDiscussionArtifactRefs(newRunId, artifactVersionIds);
        }
      }

      let turnIndex = 0;
      for (const orig of chosen) {
        const origVersion = versionsByMsg.get(orig.id);
        const isEdited = origVersion?.origin === 'edit';
        const newMessageId = genId();
        if (orig.senderType === 'user') {
          this.runExecution.insertMessage(
            {
              id: newMessageId,
              roomId: targetRoomId,
              runId: newRunId,
              senderType: 'user',
              senderName: orig.senderName,
              content: orig.content,
              status: 'completed',
              ...(orig.attachments?.length ? { attachments: orig.attachments } : {}),
              ...(orig.documents?.length ? { documents: orig.documents } : {}),
            },
            { origin: isEdited ? 'edit' : 'original' },
          );
          continue;
        }
        const origTurn = orig.turnId ? turnsById.get(orig.turnId) : undefined;
        if (!origTurn) continue;
        const newTurnId = genId();
        const newRequestId = genId();
        const newAgentId = agentIdMap?.get(origTurn.agentId) ?? origTurn.agentId;
        this.ctx.db
          .prepare(
            `INSERT INTO turns(id,run_id,agent_id,status,request_id,turn_index,partial_content,created_at,updated_at)
          VALUES(?,?,?,'completed',?,?,?,?,?)`,
          )
          .run(newTurnId, newRunId, newAgentId, newRequestId, turnIndex++, orig.content, timestamp, timestamp);
        this.runExecution.insertMessage(
          {
            id: newMessageId,
            roomId: targetRoomId,
            runId: newRunId,
            turnId: newTurnId,
            senderType: 'agent',
            senderName: orig.senderName,
            content: orig.content,
            status: 'completed',
          },
          { origin: isEdited ? 'edit' : 'original' },
        );
        if (!isEdited) {
          const origAttempt = attemptsByMessageId.get(orig.id);
          const clonedInputSnapshot = origAttempt?.inputSnapshot ? JSON.stringify({ ...origAttempt.inputSnapshot, requestId: newRequestId }) : null;
          this.ctx.db
            .prepare(
              `INSERT INTO request_attempts(
            request_id,run_id,turn_id,message_id,attempt_index,status,input_snapshot,provider_request_id,created_at,started_at,finished_at,updated_at,finish_reason
          ) VALUES(?,?,?,?,0,'completed',?,NULL,?,?,?,?,?)`,
            )
            .run(newRequestId, newRunId, newTurnId, newMessageId, clonedInputSnapshot, timestamp, timestamp, timestamp, timestamp, origAttempt?.finishReason ?? 'stop');
        }
        if (orig.reasoning) {
          this.runExecution.updateMessageReasoning(newMessageId, orig.reasoning);
        }
      }

      return { runId: newRunId, roomId: targetRoomId, roomKind: sourceRoom.kind, title: forkTitle, forkedAtMessageNumber };
    });
  }
}
