import { useId, useMemo, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import type { RunSnapshot } from '../../../shared/types/run';
import { IconButton, MemberOrb, Tag } from '../../components/ui';
import { usageOfMessage } from '../usage';
import { timelineSlots, usedSummary, type TimelineSlot } from '../host/model';
import type { HostCommands } from '../host/useHostCommands';
import type { SummaryCommands } from '../host/useSummaryCommands';
import { Markdown } from './Markdown';
import { stageOfTurn } from '../workflows/productionAdapter';
import { AttemptInspectorContext, RequestDetails, SlotItem, type SlotProps } from './MessageItem';
import { BlindBatchGroup } from './BlindBatchGroup';
import { GroupChatPlanCard, activeTaskSteps } from './GroupChatPlanCard';
import { SummaryCard } from './SummaryCard';
import { Timeline, type TimelineItem } from './Timeline';
import type { DocumentAttachment } from '../../../shared/schemas/document';
import { MessageDocuments } from '../attachments/documents';
import { memberOf, messageStatusText, modelLabel, providerLabel, type ProviderNames } from './model';
import './timeline.css';

export { Markdown, markdownSchema, safeHref } from './Markdown';
export { Timeline, VIRTUALIZE_AT, type TimelineItem } from './Timeline';
export { RunNotices, ContextHint } from './RunNotices';
export { SummaryDialog } from './SummaryDialog';
export { requestFailureText } from './failure';
export { BlindBatchGroup, buildDefaultChallengePrompt } from './BlindBatchGroup';
export { NextStepBar, DecisionMenuButton, buildDecisionPrompt, settledDecisionCandidates, latestRoundHasSettledBlindBatch } from './NextStepBar';
export { GroupChatPlanCard, GROUP_CHAT_INTENT_LABELS, activeTaskSteps, groupChatMessageTag } from './GroupChatPlanCard';
export { SummaryCard } from './SummaryCard';
export { AgentMessage, HostMessage, SlotItem } from './MessageItem';
export { ContextInspectorDrawer, type AttemptInspectorTarget } from './ContextInspectorDrawer';
export { providerNamesFrom, modelLabel, providerLabel, type ProviderNames } from './model';

type Props = { snapshot: RunSnapshot; commands: HostCommands; providers?: ProviderNames; summaries: SummaryCommands;
  onRegenerateSummary: (summaryId: string) => void; onChooseSummary?: (summaryId: string) => void; header?: ReactNode; footer?: ReactNode;
  onRetryTurn?: (turnId: string) => void;
  onPreviewDocument?: (doc: DocumentAttachment) => void;
  onForkMessage?: (messageId: string, messageNumber?: number) => void;
  forkingMessageId?: string;
  onAnalyzeBlindBatch?: (batchId: string) => void;
  analyzingBatchId?: string;
  onPrefillChallenge?: (promptText: string) => void;
  onInspectAttempt?: SlotProps['onInspectAttempt'];
  inspectingRequestId?: string;
  /** R14: a message to bring into view, by slot id (from an artifact's sources). */
  reveal?: { key: string; nonce: number } };

/** The shared public timeline of one Run: one item per message slot, its effective version first. */
export function DiscussionTimeline({ snapshot, commands, providers, summaries, onRegenerateSummary, onChooseSummary, header, footer, reveal, onRetryTurn, onPreviewDocument, onForkMessage, forkingMessageId, onAnalyzeBlindBatch, analyzingBatchId, onPrefillChallenge, onInspectAttempt, inspectingRequestId }: Props) {
  const items = useMemo<TimelineItem[]>(() => {
    const slots = timelineSlots(snapshot);
    if (!slots) return snapshot.messages.map(message => ({ key: message.id, render: () => <LegacyMessage snapshot={snapshot} messageId={message.id} providers={providers} onPreviewDocument={onPreviewDocument} onInspectAttempt={onInspectAttempt} inspectingRequestId={inspectingRequestId} /> }));
    const used = usedSummary(snapshot);
    const blindBatches = snapshot.groupChat?.blindBatches ?? [];
    const batchByTurnId = new Map(blindBatches.flatMap(batch => batch.turnIds.map(turnId => [turnId, batch] as const)));
    const list: TimelineItem[] = [];

    for (let index = 0; index < slots.length; index += 1) {
      const slot = slots[index]!;
      const batch = slot.turnId ? batchByTurnId.get(slot.turnId) : undefined;
      if (batch) {
        const groupSlots: TimelineSlot[] = [slot];
        while (index + 1 < slots.length) {
          const next = slots[index + 1]!;
          const nextBatch = next.turnId ? batchByTurnId.get(next.turnId) : undefined;
          if (nextBatch?.batchId !== batch.batchId) break;
          groupSlots.push(next);
          index += 1;
        }
        if (groupSlots.length >= 2) {
          list.push({
            key: `blind-batch:${batch.batchId}`,
            matchKeys: groupSlots.map(item => item.slotId),
            grouped: true,
            render: (revealedKey) => (
              <BlindBatchGroup
                batch={batch}
                slots={groupSlots}
                snapshot={snapshot}
                commands={commands}
                providers={providers}
                usedSummary={used}
                onRetryTurn={onRetryTurn}
                onPreviewDocument={onPreviewDocument}
                onForkMessage={onForkMessage}
                forkingMessageId={forkingMessageId}
                revealedKey={revealedKey}
                onAnalyzeBlindBatch={onAnalyzeBlindBatch}
                analyzingBatchId={analyzingBatchId}
                onPrefillChallenge={onPrefillChallenge}
              />
            ),
          });
          continue;
        }
        // Fallback when fewer than 2 slots match this batch yet.
        for (const item of groupSlots) {
          list.push({
            key: item.slotId,
            render: () => <SlotItem slot={item} snapshot={snapshot} commands={commands} providers={providers} onRetryTurn={onRetryTurn} onPreviewDocument={onPreviewDocument} onForkMessage={onForkMessage} forkingMessageId={forkingMessageId}
              coveredBy={used?.coveredSlotIds.includes(item.slotId) ? used : undefined} revisedAfterSummary={used?.revisedSlotIds?.includes(item.slotId) ?? false} />,
          });
        }
        continue;
      }

      list.push({
        key: slot.slotId,
        render: () => slot.author === 'summary'
          ? <SummaryCard slot={slot} snapshot={snapshot} commands={commands} summaries={summaries} onRegenerate={onRegenerateSummary} onChoose={onChooseSummary} />
          : <SlotItem slot={slot} snapshot={snapshot} commands={commands} providers={providers} onRetryTurn={onRetryTurn} onPreviewDocument={onPreviewDocument} onForkMessage={onForkMessage} forkingMessageId={forkingMessageId}
            coveredBy={used?.coveredSlotIds.includes(slot.slotId) ? used : undefined} revisedAfterSummary={used?.revisedSlotIds?.includes(slot.slotId) ?? false} />,
      });
    }
    // D179: mount the lightweight collaboration-plan card right before the first turn of this task round (or right after the triggering host message while steps are still queued).
    const taskSteps = activeTaskSteps(snapshot);
    const round = snapshot.groupChat?.round;
    if (round && taskSteps.length >= 2) {
      const planItem: TimelineItem = { key: `group-chat-plan:${round.roundId}`, render: () => <GroupChatPlanCard snapshot={snapshot} /> };
      const roundSlotIds = new Set(slots.filter(slot => slot.turnId && taskSteps.some(step => step.turnId === slot.turnId)).map(slot => slot.slotId));
      const firstRoundIndex = roundSlotIds.size
        ? list.findIndex(item => roundSlotIds.has(item.key) || item.matchKeys?.some(key => roundSlotIds.has(key)))
        : -1;
      if (firstRoundIndex >= 0) {
        list.splice(firstRoundIndex, 0, planItem);
      } else {
        let lastHostIndex = -1;
        for (let index = list.length - 1; index >= 0; index -= 1) {
          const slot = slots.find(s => s.slotId === list[index]!.key);
          if (slot?.author === 'host') { lastHostIndex = index; break; }
        }
        list.splice(lastHostIndex + 1, 0, planItem);
      }
    }
    return list;
  }, [snapshot, commands, providers, summaries, onRegenerateSummary, onChooseSummary, onRetryTurn, onPreviewDocument, onForkMessage, forkingMessageId, onAnalyzeBlindBatch, analyzingBatchId, onPrefillChallenge, onInspectAttempt, inspectingRequestId]);
  const inspectorValue = useMemo(
    () => (onInspectAttempt ? { onInspectAttempt, inspectingRequestId } : undefined),
    [onInspectAttempt, inspectingRequestId],
  );
  const last = snapshot.messages.at(-1);
  return <AttemptInspectorContext.Provider value={inspectorValue}>
    <Timeline viewKey={snapshot.runId} label="讨论时间线" items={items} header={header} footer={footer}
      contentVersion={`${snapshot.sequence}:${snapshot.messages.length}:${last?.content.length ?? 0}`}
      latestFromHost={[...snapshot.messages].reverse().find(message => message.senderName === '主持人')?.id} reveal={reveal} />
  </AttemptInspectorContext.Provider>;
}

/** Builds without version data keep a flat rendering. */
function LegacyMessage({ snapshot, messageId, providers, onPreviewDocument, onInspectAttempt, inspectingRequestId }: { snapshot: RunSnapshot; messageId: string; providers?: ProviderNames; onPreviewDocument?: (doc: DocumentAttachment) => void; onInspectAttempt?: SlotProps['onInspectAttempt']; inspectingRequestId?: string }) {
  const [details, setDetails] = useState(false);
  const detailsId = useId();
  const message = snapshot.messages.find(item => item.id === messageId)!;
  const attempt = snapshot.attempts?.find(value => value.messageId === message.id);
  const turn = snapshot.turns.find(value => attempt ? value.turnId === attempt.turnId : value.messageId === message.id);
  const member = memberOf(snapshot, turn?.agentId);
  const name = member?.displayName ?? message.senderName;
  const hasDocs = Boolean(message.documents?.length);
  return <article className="msg" aria-label={name}>
    <div className="msg-head"><MemberOrb name={name} size="md" /><span className="msg-name">{name}</span><span className="msg-meta">{modelLabel(member, providers)}</span>
      {stageOfTurn(snapshot, turn?.turnId) && <Tag title="讨论方式里的阶段">{stageOfTurn(snapshot, turn?.turnId)}</Tag>}</div>
    <MessageDocuments documents={message.documents} onPreview={onPreviewDocument} />
    {(message.content.trim() || !hasDocs) && <div className="msg-body">{message.content ? <Markdown text={message.content} /> : <p className="muted small">（没有生成文字）</p>}</div>}
    <div className="msg-foot">{messageStatusText(message) && <span>{messageStatusText(message)}</span>}<span className="grow" />
      <IconButton size="sm" icon={Ellipsis} label="请求详情" aria-expanded={details} aria-controls={detailsId} onClick={() => setDetails(value => !value)} /></div>
    {details && <RequestDetails id={detailsId} usage={attempt ? usageOfMessage(snapshot, message.id) : undefined}
      lines={[['角色', member?.roleTemplateId || '未记录'], ['服务', providerLabel(member, providers)], ['模型 ID', member?.modelId ?? '未记录']]}
      onInspect={onInspectAttempt && attempt?.requestId ? () => onInspectAttempt({
        requestId: attempt.requestId,
        messageId: message.id,
        agentName: name,
        modelId: member?.modelId ?? undefined,
      }) : undefined}
      inspecting={Boolean(attempt?.requestId && inspectingRequestId === attempt.requestId)} />}
  </article>;
}
