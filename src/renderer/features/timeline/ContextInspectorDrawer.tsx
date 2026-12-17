import { useEffect, useId, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  EyeOff,
  FileText,
  Info,
  Layers,
  ShieldCheck,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { AttemptInspection } from '../../../shared/contracts/run';
import type { InspectedContextMessage } from '../../../shared/schemas/run';
import type { TurnStatus } from '../../../shared/types/run';
import { Button, IconButton, MemberOrb, Note, NoticeCard, SpringPresence, Tag, copyText, cx, trapTab, useReturnFocus } from '../../components/ui';
import { EASE_EMIL, SPRING_GENTLE, isJsdomEnv } from '../../components/ui/Motion';
import { reasoningEffortShortLabel } from '../composer/ReasoningEffortPicker';

export type AttemptInspectorTarget = {
  runId: string;
  requestId: string;
  messageId: string;
  agentName?: string;
  modelId?: string;
};

type Props = {
  open: boolean;
  target?: AttemptInspectorTarget;
  inspection?: AttemptInspection;
  loading: boolean;
  error?: string;
  onRetry: () => void;
  onClose: () => void;
};

const statusLabels: Record<TurnStatus, string> = {
  queued: '排队中',
  pending: '准备中',
  running: '进行中',
  completed: '已完成',
  failed: '生成失败',
  aborted: '已中止',
  cancelled: '已取消',
  interrupted: '已中断',
};

const roleLabels: Record<InspectedContextMessage['role'], string> = {
  system: 'system · 系统前置',
  user: 'user · 公共输入',
  assistant: 'assistant · 本成员发言',
};

function formatHitRate(rate: number): string {
  const pct = Math.min(100, Math.max(0, rate * 100));
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function previewText(text: string, maxChars = 160): string {
  const singleLine = text.replace(/\s+/gu, ' ').trim();
  if (!singleLine) return '';
  return singleLine.length > maxChars ? `${singleLine.slice(0, maxChars)}…` : singleLine;
}

/** D192: floating frosted-glass read-only drawer showing actual sent context messages, prompt-cache hit metrics, and security guards. */
export function ContextInspectorDrawer({
  open,
  target,
  inspection,
  loading,
  error,
  onRetry,
  onClose,
}: Props) {
  useReturnFocus(open);
  const drawerRef = useRef<HTMLDivElement>(null);
  const scrimPointerDown = useRef(false);
  const titleId = useId();
  const [copied, setCopied] = useState(false);
  const [prefixExpanded, setPrefixExpanded] = useState(false);
  const [dynamicExpanded, setDynamicExpanded] = useState(true);
  const [expandedMsgIndexes, setExpandedMsgIndexes] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    setCopied(false);
    setPrefixExpanded(false);
    setDynamicExpanded(true);
    setExpandedMsgIndexes(new Set());
  }, [target?.requestId]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      drawerRef.current?.focus({ preventScroll: true });
    });
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    };
  }, [open, onClose]);

  const displayName = inspection?.agentName ?? target?.agentName ?? '成员';
  const modelId = inspection?.modelId ?? target?.modelId ?? '';
  const usage = inspection?.usage;
  const isMock = modelId === 'mock' || (!inspection?.providerId && modelId === 'mock');

  const staticMessages = inspection?.messages.filter(msg => msg.section === 'static_prefix') ?? [];
  const dynamicMessages = inspection?.messages.filter(msg => msg.section === 'dynamic_history') ?? [];

  const allDynamicOpen = dynamicMessages.length > 0 && dynamicMessages.every(msg => expandedMsgIndexes.has(msg.index));

  const toggleDynamicMessage = (index: number) => {
    setExpandedMsgIndexes(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleAllDynamic = () => {
    if (allDynamicOpen) {
      setExpandedMsgIndexes(new Set());
    } else {
      setExpandedMsgIndexes(new Set(dynamicMessages.map(msg => msg.index)));
    }
  };

  const handleCopyJson = () => {
    if (!inspection) return;
    void copyText(JSON.stringify(inspection, null, 2)).then(ok => {
      if (ok) setCopied(true);
    });
  };

  const inputMetric = (() => {
    if (!inspection) return { value: '—', note: '' };
    if (isMock && !usage) return { value: '演示模式', note: '不联网、不计费' };
    if (usage?.state === 'reported') {
      return { value: usage.inputTokens!.toLocaleString('zh-CN'), note: '服务商实报 tokens' };
    }
    if (usage?.state === 'unknown') {
      return {
        value: usage.inputTokens !== null ? usage.inputTokens.toLocaleString('zh-CN') : '用量未知',
        note: usage.inputTokens !== null ? '已观察到部分输入' : '未拿到完整用量',
      };
    }
    if (usage?.state === 'in_flight') return { value: '生成中', note: '等待请求结束' };
    if (usage?.state === 'not_sent') return { value: '未发出', note: '请求未进入网络' };
    return { value: '未记录', note: '暂无用量记录' };
  })();

  const outputMetric = (() => {
    if (!inspection) return { value: '—', note: '' };
    if (isMock && !usage) return { value: '—', note: '演示回复不计费' };
    if (usage?.state === 'reported') {
      return {
        value: usage.outputTokens!.toLocaleString('zh-CN'),
        note: inspection.finishReason === 'length' ? '已达输出上限' : '服务商实报 tokens',
      };
    }
    if (usage?.state === 'unknown') {
      return {
        value: usage.outputTokens !== null ? usage.outputTokens.toLocaleString('zh-CN') : '用量未知',
        note: usage.outputTokens !== null ? '已观察到部分输出' : '请以服务商控制台为准',
      };
    }
    if (usage?.state === 'in_flight') return { value: '生成中', note: '等待请求结束' };
    if (usage?.state === 'not_sent') return { value: '未发出', note: '请求未进入网络' };
    return { value: '未记录', note: '暂无用量记录' };
  })();

  const hasReportedCache = Boolean(
    inspection
    && usage?.state === 'reported'
    && typeof inspection.cacheHitRate === 'number'
    && typeof usage.cacheHitTokens === 'number',
  );

  return (
    <SpringPresence>
      {open && (
        <motion.div
          className="ctx-insp-scrim"
          initial={isJsdomEnv ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.14, ease: EASE_EMIL } }}
          transition={{ duration: 0.18 }}
          onPointerDown={event => {
            scrimPointerDown.current = event.target === event.currentTarget;
          }}
          onClick={event => {
            if (scrimPointerDown.current && event.target === event.currentTarget && !document.querySelector('dialog[open]')) {
              onClose();
            }
            scrimPointerDown.current = false;
          }}
        >
          <motion.div
            ref={drawerRef}
            className="ctx-insp-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={isJsdomEnv ? false : { opacity: 0, x: 28 }}
            animate={{ opacity: 1, x: 0 }}
            exit={isJsdomEnv ? { opacity: 0 } : { opacity: 0, x: 22, transition: { duration: 0.14, ease: EASE_EMIL } }}
            transition={SPRING_GENTLE}
            onKeyDown={event => {
              if (event.key === 'Tab') trapTab(event, drawerRef.current);
            }}
          >
            <header className="ctx-insp-head">
              <div className="ctx-insp-identity">
                <MemberOrb name={displayName} size="md" />
                <div className="ctx-insp-title-wrap">
                  <div className="ctx-insp-title-row">
                    <h2 id={titleId}>{displayName}</h2>
                    <span className="ctx-insp-subtitle">实际发送上下文</span>
                  </div>
                  <div className="ctx-insp-tags">
                    {modelId && <code className="ctx-insp-model">{modelId}</code>}
                    {inspection && (
                      <Tag tone={inspection.status === 'failed' ? 'warn' : 'neutral'}>
                        {statusLabels[inspection.status]}
                        {inspection.finishReason === 'length' ? ' · 输出截断' : ''}
                      </Tag>
                    )}
                    {inspection?.fastReply && <Tag tone="accent">快速直答 · 关闭思考</Tag>}
                    {!inspection?.fastReply && inspection?.reasoningEffort && (
                      <Tag>思考强度：{reasoningEffortShortLabel(inspection.reasoningEffort)}</Tag>
                    )}
                    {inspection?.outputTokenLimit && (
                      <span className="ctx-insp-limit">
                        上限 {inspection.outputTokenLimit.toLocaleString('zh-CN')} tokens
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="ctx-insp-head-actions">
                <Button
                  size="sm"
                  icon={copied ? Check : Copy}
                  disabled={!inspection || loading}
                  onClick={handleCopyJson}
                >
                  {copied ? '已复制' : '复制 JSON'}
                </Button>
                <IconButton
                  icon={X}
                  label="关闭"
                  shortcut="Esc"
                  tooltipSide="bottom"
                  onClick={onClose}
                />
              </div>
            </header>

            <div className="ctx-insp-body">
              {loading && (
                <div className="ctx-insp-loading" role="status">
                  <span>正在读取本次请求的发送上下文与缓存命中…</span>
                </div>
              )}

              {!loading && error && (
                <Note
                  tone="danger"
                  icon={TriangleAlert}
                  role="alert"
                  action={<Button size="sm" onClick={onRetry}>重试</Button>}
                >
                  {error}
                </Note>
              )}

              {!loading && !error && inspection && (
                <>
                  <section className="ctx-insp-metrics" aria-label="Token 与缓存命中概览">
                    <div className="ctx-insp-metric">
                      <span className="ctx-insp-metric-label">输入 Token</span>
                      <strong className="ctx-insp-metric-value">{inputMetric.value}</strong>
                      <span className="ctx-insp-metric-note">{inputMetric.note}</span>
                    </div>

                    <div className="ctx-insp-metric is-cache">
                      <span className="ctx-insp-metric-label">缓存命中</span>
                      {isMock && !usage ? (
                        <>
                          <strong className="ctx-insp-metric-value is-plain">演示模型无真实缓存</strong>
                          <span className="ctx-insp-metric-note">不发起真实模型请求</span>
                        </>
                      ) : hasReportedCache && usage ? (
                        <>
                          <div className="ctx-insp-cache-row">
                            <strong className="ctx-insp-metric-value">
                              {usage.cacheHitTokens!.toLocaleString('zh-CN')}
                            </strong>
                            <span className="ctx-insp-hit-rate">{formatHitRate(inspection.cacheHitRate!)}</span>
                          </div>
                          <div
                            className="ctx-insp-hit-track"
                            role="progressbar"
                            aria-label="缓存命中率"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.round(inspection.cacheHitRate! * 100)}
                          >
                            <div
                              className="ctx-insp-hit-fill"
                              style={{ width: `${Math.min(100, Math.max(0, inspection.cacheHitRate! * 100)).toFixed(1)}%` }}
                            />
                          </div>
                          <span className="ctx-insp-metric-note">
                            命中 {usage.cacheHitTokens!.toLocaleString('zh-CN')} / {usage.inputTokens!.toLocaleString('zh-CN')} tokens
                          </span>
                        </>
                      ) : (
                        <>
                          <strong className="ctx-insp-metric-value is-plain">未上报缓存命中</strong>
                          <span className="ctx-insp-metric-note">
                            {usage?.state === 'reported' ? '服务商未返回缓存字段' : '暂无缓存命中数据'}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="ctx-insp-metric">
                      <span className="ctx-insp-metric-label">输出 Token</span>
                      <strong className="ctx-insp-metric-value">{outputMetric.value}</strong>
                      <span className="ctx-insp-metric-note">{outputMetric.note}</span>
                    </div>
                  </section>

                  {!inspection.available ? (
                    <NoticeCard tone="info" icon={Info} title="未保存发送上下文快照" role="status">
                      <p className="small muted">
                        {inspection.unavailableReason ?? '该历史请求未保存发送上下文快照'}
                      </p>
                    </NoticeCard>
                  ) : (
                    <>
                      {inspection.guards && (
                        <section className="ctx-insp-guards" aria-label="上下文安全与缓存工程守卫">
                          <div className="ctx-insp-guard">
                            <Layers aria-hidden size={14} />
                            <div>
                              <b>静态前缀隔离</b>
                              <span className="ctx-insp-guard-split">
                                <span className="ctx-insp-nowrap">
                                  前缀 {inspection.guards.staticPrefixCount} 段（约{' '}
                                  {inspection.guards.staticPrefixEstimatedTokens.toLocaleString('zh-CN')} tokens）
                                </span>
                                <span aria-hidden> · </span>
                                <span className="ctx-insp-nowrap">
                                  动态 {inspection.guards.dynamicMessageCount} 段（约{' '}
                                  {inspection.guards.dynamicEstimatedTokens.toLocaleString('zh-CN')} tokens）
                                </span>
                              </span>
                            </div>
                          </div>

                          <div className="ctx-insp-guard">
                            <EyeOff aria-hidden size={14} />
                            <div>
                              <b>思考过程已剥离</b>
                              <span>
                                {inspection.guards.runReasoningMessageCount > 0
                                  ? `本场已剥离 ${inspection.guards.runReasoningMessageCount} 条 <think> 思考过程，未送入模型`
                                  : '思考过程不进入公共上下文'}
                              </span>
                            </div>
                          </div>

                          {inspection.guards.documentSafeQuoted && (
                            <div className="ctx-insp-guard is-ok">
                              <FileText aria-hidden size={14} />
                              <div>
                                <b>文档安全引用</b>
                                <span>参考材料已用 &gt; 逐行引用隔离</span>
                              </div>
                            </div>
                          )}

                          {inspection.guards.blindIsolated && (
                            <div className="ctx-insp-guard is-ok">
                              <ShieldCheck aria-hidden size={14} />
                              <div>
                                <b>并行盲答隔离</b>
                                <span>并发期间彼此不可见草稿</span>
                              </div>
                            </div>
                          )}
                        </section>
                      )}

                      <section className="ctx-insp-section" aria-label="静态前缀 · System（Prompt Cache 命中区）">
                        <div className="ctx-insp-sec-head">
                          <button
                            type="button"
                            className="ctx-insp-sec-toggle"
                            aria-expanded={prefixExpanded}
                            onClick={() => setPrefixExpanded(value => !value)}
                          >
                            {prefixExpanded ? <ChevronDown aria-hidden size={15} /> : <ChevronRight aria-hidden size={15} />}
                            <span className="ctx-insp-sec-title">静态前缀 · System（Prompt Cache 命中区）</span>
                            {inspection.guards && (
                              <span className="ctx-insp-sec-meta">
                                {inspection.guards.staticPrefixCount} 段 ·{' '}
                                {inspection.guards.staticPrefixChars.toLocaleString('zh-CN')} 字 · 约{' '}
                                {inspection.guards.staticPrefixEstimatedTokens.toLocaleString('zh-CN')} tokens
                              </span>
                            )}
                          </button>
                          {staticMessages.length > 0 && (
                            <Button
                              size="sm"
                              variant="quiet"
                              onClick={() => setPrefixExpanded(value => !value)}
                            >
                              {prefixExpanded ? '收起全文' : '展开全文'}
                            </Button>
                          )}
                        </div>

                        {staticMessages.length === 0 ? (
                          <p className="small muted ctx-insp-empty">本次请求未附带前置 System 消息。</p>
                        ) : !prefixExpanded ? (
                          <div className="ctx-insp-prefix-summary">
                            {staticMessages.map(msg => (
                              <div key={msg.index} className="ctx-insp-summary-row">
                                <span className="ctx-insp-msg-badge">#{msg.index + 1} system</span>
                                <span className="ctx-insp-summary-snippet">{previewText(msg.text, 96) || '（空）'}</span>
                                {msg.hasQuotedDocument && <Tag tone="accent">文档安全引用</Tag>}
                                <span className="ctx-insp-msg-stat">
                                  {msg.charCount.toLocaleString('zh-CN')} 字 · 约 {msg.estimatedTokens.toLocaleString('zh-CN')} tokens
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="ctx-insp-msg-list">
                            {staticMessages.map(msg => (
                              <div key={msg.index} className="ctx-insp-msg-card">
                                <div className="ctx-insp-msg-meta-row">
                                  <span className="ctx-insp-msg-badge">#{msg.index + 1} {roleLabels[msg.role]}</span>
                                  {msg.hasQuotedDocument && <Tag tone="accent">文档安全引用</Tag>}
                                  <span className="ctx-insp-msg-stat">
                                    {msg.charCount.toLocaleString('zh-CN')} 字 · 约 {msg.estimatedTokens.toLocaleString('zh-CN')} tokens
                                  </span>
                                </div>
                                <pre className="ctx-insp-pre">{msg.text || '（空）'}</pre>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>

                      <section className="ctx-insp-section" aria-label="动态历史 · Messages">
                        <div className="ctx-insp-sec-head">
                          <button
                            type="button"
                            className="ctx-insp-sec-toggle"
                            aria-expanded={dynamicExpanded}
                            onClick={() => setDynamicExpanded(value => !value)}
                          >
                            {dynamicExpanded ? <ChevronDown aria-hidden size={15} /> : <ChevronRight aria-hidden size={15} />}
                            <span className="ctx-insp-sec-title">动态历史 · Messages</span>
                            {inspection.guards && (
                              <span className="ctx-insp-sec-meta">
                                {inspection.guards.dynamicMessageCount} 条 ·{' '}
                                {inspection.guards.dynamicChars.toLocaleString('zh-CN')} 字 · 约{' '}
                                {inspection.guards.dynamicEstimatedTokens.toLocaleString('zh-CN')} tokens
                              </span>
                            )}
                          </button>
                          {dynamicExpanded && dynamicMessages.length > 0 && (
                            <Button size="sm" variant="quiet" onClick={toggleAllDynamic}>
                              {allDynamicOpen ? '全部收起' : '全部展开'}
                            </Button>
                          )}
                        </div>

                        {dynamicExpanded && (
                          dynamicMessages.length === 0 ? (
                            <p className="small muted ctx-insp-empty">本次请求无动态历史消息。</p>
                          ) : (
                            <div className="ctx-insp-msg-list">
                              {dynamicMessages.map(msg => {
                                const msgOpen = expandedMsgIndexes.has(msg.index);
                                return (
                                  <div key={msg.index} className={cx('ctx-insp-msg-card', msgOpen && 'is-open')}>
                                    <div className="ctx-insp-msg-meta-row">
                                      <span className={cx('ctx-insp-msg-badge', `is-${msg.role}`)}>
                                        #{msg.index + 1} {roleLabels[msg.role]}
                                      </span>
                                      {msg.imageCount > 0 && <Tag>含 {msg.imageCount} 张图</Tag>}
                                      {msg.hasQuotedDocument && <Tag tone="accent">文档安全引用</Tag>}
                                      <span className="ctx-insp-msg-stat">
                                        {msg.charCount.toLocaleString('zh-CN')} 字 · 约 {msg.estimatedTokens.toLocaleString('zh-CN')} tokens
                                      </span>
                                      <button
                                        type="button"
                                        className="ctx-insp-msg-toggle"
                                        aria-expanded={msgOpen}
                                        onClick={() => toggleDynamicMessage(msg.index)}
                                      >
                                        {msgOpen ? '收起正文' : '展开正文'}
                                      </button>
                                    </div>
                                    {msgOpen ? (
                                      <pre className="ctx-insp-pre">{msg.text || '（无文本内容）'}</pre>
                                    ) : (
                                      <p className="ctx-insp-msg-preview">
                                        {previewText(msg.text) || (msg.imageCount > 0 ? `（附带 ${msg.imageCount} 张图片，未回传图片字节）` : '（空正文）')}
                                      </p>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )
                        )}
                      </section>
                    </>
                  )}
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </SpringPresence>
  );
}
