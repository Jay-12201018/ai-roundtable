import { ContractError } from '../../../shared/contracts/errors';
import { publicError } from '../../../shared/schemas/error';
import { transitionTurn } from '../../orchestrator/stateMachine';
import type { GroupChatRoundHelpers } from './GroupChatRoundHelpers';
import type { RunRuntime } from './RunRuntime';
import type { RunContext } from './types';

/** Finalizes completed, paused, cancelled, and errored runs and settles any open turns, batches, and rounds. */
export class RunFinisher {
  constructor(
    private readonly runtime: RunRuntime,
    private readonly roundHelpers: GroupChatRoundHelpers,
  ) {}

  finishRun(
    context: RunContext,
    status: 'completed' | 'paused' | 'cancelled' | 'error',
    reason?: 'Maximum run duration reached',
    lastError?: string,
  ): void {
    if (status === 'cancelled' && this.runtime.requireRun(context.runId).status !== 'cancelling') {
      this.runtime.setRunState(context.runId, { status: 'cancelling' }, { status: 'cancelling' });
    }
    clearTimeout(context.deadline);
    const elapsed = this.runtime.elapsed(context);
    this.runtime.database.transaction(() => {
      if (status === 'error' || status === 'cancelled') {
        const aborted = status === 'cancelled' || context.timedOut;
        for (const turn of this.runtime.database.listTurns(context.runId).filter(t => t.status === 'running')) {
          const requestId = this.runtime.database.getLatestAttemptRequestId(turn.id);
          const attempt = requestId ? this.runtime.database.getAttempt(requestId) : undefined;
          if (!attempt || !['pending', 'running'].includes(attempt.status)) throw new ContractError('invalid_state');
          const message = this.runtime.database.getMessage(attempt.messageId)!;
          this.runtime.database.updateMessage(message.id, message.content, aborted ? 'aborted' : 'failed');
          this.runtime.database.updateTurn(turn.id, { status: transitionTurn('running', aborted ? 'aborted' : 'failed') });
          this.runtime.database.updateAttempt(attempt.requestId, { status: aborted ? 'aborted' : 'failed' });
          // Without terminal usage what the provider counted stays unknown, never zero.
          this.runtime.database.closeUsage(attempt.requestId, { state: 'unknown' });
          this.runtime.appendEvent(context.runId, aborted ? 'turn_aborted' : 'turn_failed', {
            turnId: turn.id,
            messageId: message.id,
            error: publicError(context.timedOut ? 'timeout' : aborted ? 'cancelled' : 'internal_error'),
          });
        }
        for (const batch of this.runtime.database.listBlindBatches(context.runId).filter(item => item.status === 'running')) {
          this.runtime.database.updateBlindBatchStatus(batch.batchId, aborted ? 'aborted' : 'completed');
        }
      }
      this.runtime.database.updateRunProgress(context.runId, { elapsedExecutionMs: elapsed });
      if (status === 'cancelled' && context.groupChat) this.roundHelpers.closeOpenRound(context.runId, 'stopped');
      const pending = status === 'completed' ? this.runtime.database.getPendingOverride(context.runId) : undefined;
      if (pending) this.runtime.database.settleHostAction(pending.id, 'expired');
      this.runtime.database.afterCommit(() => {
        context.elapsedBefore = elapsed;
        context.segmentStartedAt = undefined;
        context.executing = false;
        if (status !== 'paused') {
          this.runtime.contexts.delete(context.runId);
          this.runtime.activeRooms.delete(context.roomId);
        }
      });
      this.runtime.setRunState(
        context.runId,
        {
          status,
          finishedAt: status === 'paused' ? null : new Date().toISOString(),
          currentTurnId: null,
          currentAgentId: null,
          lastError: lastError ?? reason ?? null,
        },
        { status, reason },
      );
      if (!context.groupChat && status === 'completed') {
        this.runtime.database.afterCommit(() => this.runtime.memoryOrganizer?.schedule(context.runId));
      }
    });
  }
}
