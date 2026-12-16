import { useCallback, useId, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronDown, Gavel, MessageSquarePlus, RefreshCw, Sparkles } from 'lucide-react';
import type { RunSnapshot } from '../../../shared/types/run';
import { MemberOrb, PopoverMotion, SPRING_SNAPPY, ShimmerText, SpringPresence, Tooltip, cx, useDismiss } from '../../components/ui';
import { roleShown } from '../rooms/templates';

export type DecisionCandidate = {
  agentId: string;
  displayName: string;
  roleTemplateId?: string;
};

export function settledDecisionCandidates(snapshot: RunSnapshot): DecisionCandidate[] {
  const round = snapshot.groupChat?.round;
  const members = snapshot.execution?.membersSnapshot ?? [];
  const settledRound = round && (round.state === 'done' || round.state === 'limit') ? round : undefined;
  const showDecision = Boolean(
    settledRound
    && members.length > 0
    && (settledRound.mode === 'opinion' || settledRound.mode === 'task')
    && settledRound.spoke.length >= 2
    && (settledRound.steps?.some(step => step.state === 'started' && step.length !== 'short') ?? true),
  );
  if (!showDecision) return [];
  return members.map(member => ({
    agentId: member.agentId,
    displayName: member.displayName,
    roleTemplateId: member.roleTemplateId,
  }));
}

export function latestRoundHasSettledBlindBatch(snapshot: RunSnapshot): boolean {
  const round = snapshot.groupChat?.round;
  if (!round || (round.state !== 'done' && round.state !== 'limit')) return false;
  const batch = snapshot.groupChat?.blindBatches?.find(item => item.roundId === round.roundId && item.status === 'completed');
  if (!batch) return false;
  const completedCount = batch.turnIds.filter(turnId => {
    const turn = snapshot.turns.find(t => t.turnId === turnId);
    const msg = turn?.messageId ? snapshot.messages.find(m => m.id === turn.messageId) : undefined;
    return msg?.status === 'completed' && msg.content.trim().length > 0;
  }).length;
  return completedCount >= 2;
}

export function buildDecisionPrompt(memberName: string): string {
  return `@${memberName} 请综合以上各位的观点，明确取舍并给出最终拍板结论。`;
}

/**
 * Compact "请某人拍板 ▾" dropdown trigger with spring MemberOrb menu; prefills composer without sending.
 */
export function DecisionMenuButton({
  candidates,
  disabled = false,
  draft = '',
  origin = 'top',
  onPick,
}: {
  candidates: readonly DecisionCandidate[];
  disabled?: boolean;
  draft?: string;
  origin?: 'top' | 'bottom';
  onPick: (prompt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, [wrapRef]);

  if (!candidates.length) return null;

  return (
    <div ref={wrapRef} className="next-decision-wrap">
      <Tooltip content="点选一位成员直接给出最终拍板结论（仅填入输入框）">
        <button
          type="button"
          className={cx('next-bar-btn', 'is-quiet', open && 'is-active')}
          disabled={disabled}
          aria-haspopup="true"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen(prev => !prev)}
        >
          <Gavel aria-hidden size={13.5} />
          <span>请某人拍板</span>
          <ChevronDown aria-hidden size={12.5} className={cx('next-decision-chevron', open && 'is-open')} />
        </button>
      </Tooltip>
      <SpringPresence>
        {open && (
          <PopoverMotion
            id={menuId}
            origin={origin}
            className={cx('popover', 'decision-pop', origin === 'bottom' && 'is-up')}
            role="group"
            aria-label="指定最终拍板"
          >
            <h4>请谁综合各方观点拍板？</h4>
            <div className="decision-pop-list">
              {candidates.map((member, index) => {
                const picked = draft.trimStart().startsWith(`@${member.displayName} `);
                const role = member.roleTemplateId
                  ? roleShown({ displayName: member.displayName, roleTemplateId: member.roleTemplateId })
                  : undefined;
                return (
                  <button
                    key={member.agentId}
                    type="button"
                    className={cx('decision-pop-item', picked && 'is-picked')}
                    disabled={disabled}
                    aria-label={`指定${member.displayName}做最终拍板`}
                    onClick={() => {
                      setOpen(false);
                      onPick(buildDecisionPrompt(member.displayName));
                    }}
                  >
                    <MemberOrb name={member.displayName} size="sm" index={index} />
                    <span className="decision-pop-name">{member.displayName}</span>
                    {role && <span className="decision-pop-role">{role}</span>}
                  </button>
                );
              })}
            </div>
          </PopoverMotion>
        )}
      </SpringPresence>
    </div>
  );
}

/**
 * Unified frosted pure-white "下一步" capsule action bar consolidating synthesis, cross-examination,
 * and final-decision member selection into one cohesive strip (D189).
 */
export function NextStepBar({
  mode,
  isGenerating = false,
  canAnalyze = false,
  canPrefill = false,
  hasFailedAnalysis = false,
  onAnalyze,
  onPrefillChallenge,
  onPrefillDefaultChallenge,
  onPrefillDecision,
  decisionCandidates = [],
  draft = '',
  disabled = false,
  popoverOrigin = 'top',
}: {
  mode: 'blind-pre' | 'blind-post' | 'settled-round';
  isGenerating?: boolean;
  canAnalyze?: boolean;
  canPrefill?: boolean;
  hasFailedAnalysis?: boolean;
  onAnalyze?: () => void;
  onPrefillChallenge?: () => void;
  onPrefillDefaultChallenge?: () => void;
  onPrefillDecision?: (prompt: string) => void;
  decisionCandidates?: readonly DecisionCandidate[];
  draft?: string;
  disabled?: boolean;
  popoverOrigin?: 'top' | 'bottom';
}) {
  return (
    <div className="next-step-bar" role="toolbar" aria-label="下一步">
      {mode === 'blind-pre' && (
        <>
          {isGenerating ? (
            <motion.div
              layoutId="synth-morph"
              className="blind-generating blind-generating-pill"
              role="status"
              transition={SPRING_SNAPPY}
            >
              <span className="blind-dot" aria-hidden />
              <ShimmerText>正在提炼共识与分歧…</ShimmerText>
            </motion.div>
          ) : (
            <Tooltip content="发送 1 次轻量请求，提炼本轮共识与分歧">
              <motion.button
                type="button"
                layoutId="synth-morph"
                className="next-bar-btn is-synth"
                disabled={disabled || !canAnalyze}
                onClick={onAnalyze}
                transition={SPRING_SNAPPY}
              >
                <span className="blind-synth-sweep" aria-hidden />
                <Sparkles aria-hidden size={13.5} className="blind-synth-sparkle" />
                <span>{hasFailedAnalysis ? '重新提炼' : '提炼分歧'}</span>
              </motion.button>
            </Tooltip>
          )}
          {canPrefill && onPrefillDefaultChallenge && (
            <Tooltip content="仅填入下方输入框，确认后再发送">
              <button
                type="button"
                className="next-bar-btn is-quiet"
                disabled={disabled}
                onClick={onPrefillDefaultChallenge}
              >
                <MessageSquarePlus aria-hidden size={13.5} />
                <span>交叉质疑</span>
              </button>
            </Tooltip>
          )}
        </>
      )}

      {mode === 'blind-post' && (
        <>
          {canPrefill && onPrefillChallenge && (
            <Tooltip content="仅填入下方输入框，确认后再发送">
              <button
                type="button"
                className="next-bar-btn is-primary"
                disabled={disabled}
                onClick={onPrefillChallenge}
              >
                <MessageSquarePlus aria-hidden size={13.5} />
                <span>基于分歧交叉质疑</span>
              </button>
            </Tooltip>
          )}
          <Tooltip content="发送 1 次轻量请求重新提炼本轮共识与分歧">
            <button
              type="button"
              className="next-bar-btn is-quiet"
              disabled={disabled || isGenerating || !canAnalyze}
              onClick={onAnalyze}
            >
              <RefreshCw aria-hidden size={13} className={cx(isGenerating && 'is-spinning')} />
              <span>{isGenerating ? '正在提炼…' : '重新提炼'}</span>
            </button>
          </Tooltip>
        </>
      )}

      {decisionCandidates.length > 0 && onPrefillDecision && (
        <DecisionMenuButton
          candidates={decisionCandidates}
          disabled={disabled}
          draft={draft}
          origin={popoverOrigin}
          onPick={onPrefillDecision}
        />
      )}
    </div>
  );
}
