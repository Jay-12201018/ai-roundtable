import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { EASE_EMIL } from '../../components/ui/Motion';
import { IconButton, ShimmerText, copyText, cx } from '../../components/ui';

export type ReasoningBlockProps = {
  /** Message identity so switching versions resets any manual toggle state. */
  messageId: string;
  /** Real provider reasoning text streamed or persisted for this message. */
  reasoning: string;
  /** Whether this message is still streaming. */
  streaming: boolean;
  /** Whether visible reply content has begun arriving. */
  hasContent: boolean;
  /** Elapsed time display while actively thinking. */
  elapsed?: ReactNode;
  /** Attempt start timestamp used if `elapsed` is omitted. */
  startedAt?: string | null;
};

function DefaultElapsed({ since }: { since: string | null | undefined }) {
  const [mounted] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor(Math.max(0, now - (since ? Date.parse(since) : mounted)) / 1000);
  return <>已等待 {seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}</>;
}

function CopyReasoningButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <IconButton
      size="sm"
      icon={done ? Check : Copy}
      label={done ? '已复制思考过程' : '复制思考过程'}
      className="reasoning-copy"
      onClick={() => void copyText(text).then(setDone)}
    />
  );
}

/**
 * D181: restrained collapsible reasoning panel placed directly above message prose.
 * Auto-expands while thinking streams ahead of content, gently collapses once prose arrives
 * or generation ends, and respects explicit user toggles.
 */
export function ReasoningBlock({ messageId, reasoning, streaming, hasContent, elapsed, startedAt }: ReasoningBlockProps) {
  const trimmed = reasoning.trim();
  const [manualOpen, setManualOpen] = useState<boolean | undefined>(undefined);
  const panelId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  useEffect(() => {
    setManualOpen(undefined);
    pinnedRef.current = true;
  }, [messageId]);

  const thinkingLive = streaming && !hasContent;
  const open = manualOpen ?? thinkingLive;

  useEffect(() => {
    const element = bodyRef.current;
    if (!open || !thinkingLive || !element || !pinnedRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [open, thinkingLive, reasoning]);

  if (!trimmed) return null;

  const charCount = trimmed.length.toLocaleString('zh-CN');
  const title = thinkingLive
    ? '正在思考…'
    : !streaming && !hasContent
      ? '思考过程（未输出正文）'
      : '思考过程';

  const onBodyScroll = () => {
    const element = bodyRef.current;
    if (!element) return;
    pinnedRef.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 28;
  };

  return (
    <div className={cx('reasoning-block', open && 'is-open', thinkingLive && 'is-live')} data-reasoning-block="">
      <div className="reasoning-head">
        <button
          type="button"
          className="reasoning-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setManualOpen(!open)}
        >
          <ChevronRight className={cx('reasoning-chevron', open && 'is-open')} aria-hidden size={14} strokeWidth={2} />
          {thinkingLive && <span className="reasoning-dot" aria-hidden />}
          <span className="reasoning-title">{thinkingLive ? <ShimmerText>{title}</ShimmerText> : title}</span>
          <span className="reasoning-meta">
            {thinkingLive ? (
              <>
                <span aria-hidden>· </span>
                {elapsed ?? <DefaultElapsed since={startedAt} />}
                <span aria-hidden> · </span>
                约 {charCount} 字
              </>
            ) : (
              <>· 约 {charCount} 字</>
            )}
          </span>
        </button>
        {open && !thinkingLive && <CopyReasoningButton text={reasoning} />}
      </div>
      <div
        id={panelId}
        ref={bodyRef}
        hidden={!open}
        className="reasoning-body"
        role="region"
        aria-label="思考过程内容"
        onScroll={onBodyScroll}
      >
        {open ? (
          <motion.div
            key="reasoning-prose"
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: EASE_EMIL }}
          >
            {reasoning}
          </motion.div>
        ) : null}
      </div>
    </div>
  );
}
