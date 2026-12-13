import { useState } from 'react';
import { LayoutGroup, motion } from 'motion/react';
import { Check, Columns2, EyeOff, List, MessageSquarePlus, RefreshCw, Sparkles, Square, TriangleAlert } from 'lucide-react';
import type { DocumentAttachment } from '../../../shared/schemas/document';
import type { BlindBatch } from '../../../shared/schemas/groupChat';
import type { ContextSummary } from '../../../shared/schemas/summary';
import type { RunSnapshot } from '../../../shared/types/run';
import { EASE_EMIL, SPRING_GENTLE, SPRING_SNAPPY, isJsdomEnv } from '../../components/ui/Motion';
import { Button, MemberOrb, ShimmerText, SlidingPill, SpringPresence, Tooltip, cx } from '../../components/ui';
import type { TimelineSlot } from '../host/model';
import type { HostCommands } from '../host/useHostCommands';
import { SlotItem } from './MessageItem';
import { memberOf, type ProviderNames } from './model';

export function buildDefaultChallengePrompt(speakers: readonly string[]): string {
  const unique = [...new Set(speakers.map(name => name.trim()).filter(Boolean))];
  if (!unique.length) {
    return '请各位互相阅读彼此刚才的独立回答，直接指出对方方案中最关键的漏洞、隐含前提或未考虑的代价，不要客套。';
  }
  return `请 ${unique.join('、')} 互相阅读彼此刚才的独立回答，直接指出各自方案中最关键的漏洞、隐含前提或未考虑的代价，不要客套。`;
}

type Props = {
  batch: BlindBatch;
  slots: TimelineSlot[];
  snapshot: RunSnapshot;
  commands: HostCommands;
  providers?: ProviderNames;
  usedSummary?: ContextSummary;
  onRetryTurn?: (turnId: string) => void;
  onPreviewDocument?: (doc: DocumentAttachment) => void;
  onForkMessage?: (messageId: string, messageNumber?: number) => void;
  forkingMessageId?: string;
  revealedKey?: string;
  onAnalyzeBlindBatch?: (batchId: string) => void;
  analyzingBatchId?: string;
  onPrefillChallenge?: (promptText: string) => void;
};

/** D186 / D187: borderless parallel blind-answer group with Compare/Timeline switch and clean single-layer synthesis. */
export function BlindBatchGroup({
  batch,
  slots,
  snapshot,
  commands,
  providers,
  usedSummary,
  onRetryTurn,
  onPreviewDocument,
  onForkMessage,
  forkingMessageId,
  revealedKey,
  onAnalyzeBlindBatch,
  analyzingBatchId,
  onPrefillChallenge,
}: Props) {
  const [view, setView] = useState<'compare' | 'timeline'>(() => (
    typeof window !== 'undefined' && window.innerWidth < 1024 ? 'timeline' : 'compare'
  ));

  const cols = slots.length === 2 || slots.length === 4 ? 2 : 3;
  const completedCount = slots.filter(
    slot => slot.active.message.status === 'completed' && slot.active.message.content.trim().length > 0,
  ).length;
  const canSynthesize = batch.status === 'completed' && completedCount >= 2;
  const isGenerating = batch.analysisStatus === 'generating' || analyzingBatchId === batch.batchId;

  const speakerNames = slots.map(slot => {
    const turn = slot.turnId ? snapshot.turns.find(item => item.turnId === slot.turnId) : undefined;
    return memberOf(snapshot, turn?.agentId)?.displayName ?? slot.active.message.senderName;
  });
  const defaultChallenge = buildDefaultChallengePrompt(speakerNames);
  const suggestedChallenge = batch.analysis?.suggestedQuestion?.trim() || defaultChallenge;

  return (
    <section
      className={cx('blind-group', view === 'compare' ? 'is-compare' : 'is-timeline', `is-${batch.status}`)}
      aria-label="并行盲答组"
      data-batch-id={batch.batchId}
    >
      <div className="blind-head">
        <div className="blind-status" role="status">
          {batch.status === 'running' ? (
            <>
              <span className="blind-dot" aria-hidden />
              <ShimmerText as="b">并行盲答中</ShimmerText>
              <span className="blind-meta">· {batch.turnIds.length} 位独立作答</span>
            </>
          ) : batch.status === 'aborted' ? (
            <>
              <Square aria-hidden size={12} />
              <b>并行盲答 · 已中止</b>
            </>
          ) : (
            <>
              <EyeOff aria-hidden size={14} />
              <b>并行盲答</b>
              <span className="blind-meta">· {batch.turnIds.length} 位独立作答</span>
            </>
          )}
        </div>
        <LayoutGroup id={`blind-view-${batch.batchId}`}>
          <div className="blind-view-switch" role="group" aria-label="盲答视图切换">
            <button
              type="button"
              className={cx('blind-view-btn', view === 'compare' && 'is-active')}
              aria-pressed={view === 'compare'}
              onClick={() => setView('compare')}
            >
              {view === 'compare' && <SlidingPill layoutId="blind-view-pill" className="blind-view-pill" />}
              <span className="blind-view-inner">
                <Columns2 aria-hidden size={13} />
                <span>并排对比</span>
              </span>
            </button>
            <button
              type="button"
              className={cx('blind-view-btn', view === 'timeline' && 'is-active')}
              aria-pressed={view === 'timeline'}
              onClick={() => setView('timeline')}
            >
              {view === 'timeline' && <SlidingPill layoutId="blind-view-pill" className="blind-view-pill" />}
              <span className="blind-view-inner">
                <List aria-hidden size={13} />
                <span>时间线</span>
              </span>
            </button>
          </div>
        </LayoutGroup>
      </div>

      <div
        className={cx('blind-cards', view === 'compare' ? 'blind-grid' : 'blind-timeline')}
        data-cols={cols}
      >
        {slots.map((slot, index) => {
          const itemClass = cx('thread-item', 'blind-item', revealedKey === slot.slotId && 'is-revealed');
          const content = (
            <SlotItem
              slot={slot}
              snapshot={snapshot}
              commands={commands}
              providers={providers}
              onRetryTurn={onRetryTurn}
              onPreviewDocument={onPreviewDocument}
              onForkMessage={onForkMessage}
              forkingMessageId={forkingMessageId}
              coveredBy={usedSummary?.coveredSlotIds.includes(slot.slotId) ? usedSummary : undefined}
              revisedAfterSummary={usedSummary?.revisedSlotIds?.includes(slot.slotId) ?? false}
            />
          );
          if (isJsdomEnv) {
            return (
              <div key={slot.slotId} className={itemClass} data-key={slot.slotId}>
                {content}
              </div>
            );
          }
          return (
            <motion.div
              key={slot.slotId}
              className={itemClass}
              data-key={slot.slotId}
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ ...SPRING_GENTLE, delay: Math.min(index * 0.045, 0.27) }}
            >
              {content}
            </motion.div>
          );
        })}
      </div>

      {canSynthesize && (
        <div className="blind-foot">
          <SpringPresence mode="wait">
            {batch.analysisStatus === 'completed' && batch.analysis ? (
              <motion.section
                key="blind-analysis-card"
                initial={{ opacity: 0, y: 8, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.24, ease: EASE_EMIL }}
                className="blind-analysis-card"
                aria-label="共识与分歧提炼"
              >
                <div className="blind-analysis-head">
                  <div className="blind-analysis-title">
                    <Sparkles aria-hidden size={15} />
                    <b>共识与分歧提炼</b>
                    <span className="blind-analysis-badge">· {completedCount} 份盲答</span>
                  </div>
                  <Tooltip content="发送 1 次轻量请求重新提炼本轮共识与分歧">
                    <Button
                      size="sm"
                      variant="quiet"
                      icon={RefreshCw}
                      disabled={isGenerating || !onAnalyzeBlindBatch}
                      onClick={() => onAnalyzeBlindBatch?.(batch.batchId)}
                    >
                      重新提炼
                    </Button>
                  </Tooltip>
                </div>

                {batch.analysis.summary && (
                  <p className="blind-analysis-summary">{batch.analysis.summary}</p>
                )}

                <div className="blind-analysis-sections">
                  <div className="blind-consensus">
                    <div className="blind-subhead">
                      <Check aria-hidden size={13} />
                      <span>共识点</span>
                    </div>
                    {batch.analysis.consensus.length > 0 ? (
                      <ul className="blind-consensus-list">
                        {batch.analysis.consensus.map((item, idx) => (
                          <li key={idx}>
                            <Check aria-hidden size={13} />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="small muted blind-empty-note">暂未提炼出明确共识点。</p>
                    )}
                  </div>

                  <div className="blind-divergences">
                    <div className="blind-subhead">
                      <span>分歧对比</span>
                    </div>
                    {batch.analysis.divergences.length > 0 ? (
                      <div className="blind-div-grid">
                        {batch.analysis.divergences.map((item, idx) => (
                          <div key={idx} className="blind-div-item">
                            <div className="blind-div-topic">{item.topic}</div>
                            <ul className="blind-div-positions">
                              {item.positions.map((pos, posIdx) => (
                                <motion.li
                                  key={`${pos.speaker}:${posIdx}`}
                                  className="blind-div-pos"
                                  initial={{ opacity: 0, y: 5 }}
                                  animate={{ opacity: 1, y: 0 }}
                                  transition={{ duration: 0.2, delay: Math.min(posIdx * 0.025, 0.15), ease: EASE_EMIL }}
                                >
                                  <div className="blind-div-who">
                                    <MemberOrb name={pos.speaker} size="sm" index={posIdx} />
                                    <span className="blind-div-speaker">{pos.speaker}</span>
                                  </div>
                                  <p className="blind-div-stance">{pos.stance}</p>
                                </motion.li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="small muted blind-empty-note">各成员判断方向基本一致，暂无明显分歧。</p>
                    )}
                  </div>
                </div>

                {onPrefillChallenge && (
                  <div className="blind-analysis-foot">
                    <Tooltip content="仅填入下方输入框，确认后再发送">
                      <Button
                        size="sm"
                        variant="primary"
                        icon={MessageSquarePlus}
                        onClick={() => onPrefillChallenge(suggestedChallenge)}
                      >
                        基于分歧交叉质疑
                      </Button>
                    </Tooltip>
                  </div>
                )}
              </motion.section>
            ) : (
              <div key="blind-actions-wrap" className="blind-actions-wrap">
                {batch.analysisStatus === 'failed' && (
                  <p className="blind-analysis-error" role="alert">
                    <TriangleAlert aria-hidden size={14} />
                    <span>{batch.analysisError ?? '共识与分歧提炼失败，请重试'}</span>
                  </p>
                )}
                <LayoutGroup id={`blind-synth-${batch.batchId}`}>
                  <div className="blind-actions">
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
                          className="btn is-sm blind-synth-btn"
                          disabled={!onAnalyzeBlindBatch}
                          onClick={() => onAnalyzeBlindBatch?.(batch.batchId)}
                          transition={SPRING_SNAPPY}
                        >
                          <span className="blind-synth-sweep" aria-hidden />
                          <Sparkles aria-hidden size={14} className="blind-synth-sparkle" />
                          <span>{batch.analysisStatus === 'failed' ? '重新提炼' : '提炼分歧'}</span>
                        </motion.button>
                      </Tooltip>
                    )}
                    {onPrefillChallenge && (
                      <Tooltip content="仅填入下方输入框，确认后再发送">
                        <Button
                          size="sm"
                          variant="quiet"
                          icon={MessageSquarePlus}
                          onClick={() => onPrefillChallenge(defaultChallenge)}
                        >
                          交叉质疑
                        </Button>
                      </Tooltip>
                    )}
                  </div>
                </LayoutGroup>
              </div>
            )}
          </SpringPresence>
        </div>
      )}
    </section>
  );
}
