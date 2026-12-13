import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Download, FileDown, TriangleAlert } from 'lucide-react';
import type { ExportRunMarkdownInput, ExportRunMarkdownResult } from '../../../shared/contracts/run';
import { Button, IconButton, PopoverMotion, SpringPresence, copyText, cx, useDismiss } from '../../components/ui';

export type ExportDiscussionMenuProps = {
  runId: string;
  hasReasoning: boolean;
  effectiveArtifactCount: number;
  exportMarkdown: (input: ExportRunMarkdownInput) => Promise<ExportRunMarkdownResult>;
  externalNotice?: string;
};

type ExportFeedback = { tone: 'ok' | 'error'; text: string };

function exportErrorText(cause: unknown): string {
  const value = cause && typeof cause === 'object' ? cause as { code?: unknown; detail?: { code?: unknown } } : undefined;
  const code = value?.detail?.code ?? value?.code;
  if (code === 'not_found') return '这场讨论已经不存在。';
  if (code === 'invalid_input') return '导出参数无效，请重试。';
  return '导出失败，请稍后重试。';
}

/** Lightweight topbar popover to export the current discussion as clean Markdown. */
export function ExportDiscussionMenu({
  runId,
  hasReasoning,
  effectiveArtifactCount,
  exportMarkdown,
  externalNotice,
}: ExportDiscussionMenuProps) {
  const [open, setOpen] = useState(false);
  const [includeReasoning, setIncludeReasoning] = useState(false);
  const [includeArtifacts, setIncludeArtifacts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<ExportFeedback>();
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    setOpen(false);
    setIncludeReasoning(false);
    setIncludeArtifacts(false);
    setBusy(false);
    setFeedback(undefined);
  }, [runId]);

  useEffect(() => {
    if (!hasReasoning) setIncludeReasoning(false);
  }, [hasReasoning]);

  useEffect(() => {
    if (effectiveArtifactCount === 0) setIncludeArtifacts(false);
  }, [effectiveArtifactCount]);

  const closeMenu = useCallback(() => {
    setOpen(false);
  }, []);

  useDismiss(open, closeMenu, [wrapRef]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const handleExport = async (target: 'clipboard' | 'file') => {
    if (busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      const result = await exportMarkdown({
        runId,
        target,
        includeReasoning: hasReasoning && includeReasoning,
        includeArtifacts: effectiveArtifactCount > 0 && includeArtifacts,
      });
      if (target === 'clipboard') {
        const copied = await copyText(result.text ?? '');
        setFeedback(copied
          ? { tone: 'ok', text: '已复制 Markdown' }
          : { tone: 'error', text: '未能写入剪贴板，请重试。' });
      } else if (result.saved) {
        setFeedback({
          tone: 'ok',
          text: result.fileName ? `已保存 ${result.fileName}` : '已保存 Markdown 文件',
        });
      }
    } catch (cause) {
      setFeedback({ tone: 'error', text: exportErrorText(cause) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={wrapRef} className="export-menu-wrap">
      {externalNotice && !open && (
        <span className="export-toast" role="status">
          <Check aria-hidden size={13} strokeWidth={2.2} />
          {externalNotice}
        </span>
      )}
      <IconButton
        ref={triggerRef}
        icon={Download}
        label="导出讨论"
        tooltip="导出为 Markdown"
        tooltipSide="bottom"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          setFeedback(undefined);
          setOpen(value => !value);
        }}
      />
      <SpringPresence>
        {open && (
          <PopoverMotion id={menuId} origin="top" className="popover export-menu" role="dialog" aria-label="导出为 Markdown">
            <div className="export-menu-head">
              <h4>导出为 Markdown</h4>
            </div>
            <div className="export-options">
              <div className={cx('export-option', !hasReasoning && 'is-disabled')}>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={hasReasoning && includeReasoning}
                    disabled={!hasReasoning || busy}
                    onChange={event => setIncludeReasoning(event.target.checked)}
                  />
                  <span>包含思考过程</span>
                </label>
                {!hasReasoning && <span className="export-option-hint">本场暂无思考记录</span>}
              </div>
              <div className={cx('export-option', effectiveArtifactCount === 0 && 'is-disabled')}>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={effectiveArtifactCount > 0 && includeArtifacts}
                    disabled={effectiveArtifactCount === 0 || busy}
                    onChange={event => setIncludeArtifacts(event.target.checked)}
                  />
                  <span>附带本场产物</span>
                </label>
                <span className="export-option-hint">
                  {effectiveArtifactCount > 0 ? `将附带 ${effectiveArtifactCount} 份有效产物` : '本场暂无有效产物'}
                </span>
              </div>
            </div>
            <div className="export-menu-actions">
              <Button size="sm" variant="primary" icon={Copy} disabled={busy} onClick={() => void handleExport('clipboard')}>
                复制 Markdown
              </Button>
              <Button size="sm" icon={FileDown} disabled={busy} onClick={() => void handleExport('file')}>
                保存为 .md 文件
              </Button>
            </div>
            {feedback && (
              <p
                className={cx('export-menu-feedback', feedback.tone === 'ok' ? 'is-ok' : 'is-error')}
                role={feedback.tone === 'error' ? 'alert' : 'status'}
              >
                {feedback.tone === 'ok'
                  ? <Check aria-hidden size={14} strokeWidth={2.2} />
                  : <TriangleAlert aria-hidden size={14} strokeWidth={2} />}
                <span>{feedback.text}</span>
              </p>
            )}
          </PopoverMotion>
        )}
      </SpringPresence>
    </div>
  );
}
