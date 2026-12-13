import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Brain, Pencil, Plus, Trash2 } from 'lucide-react';
import type { MemoryApiContract } from '../../../shared/contracts/memory';
import type { Memory } from '../../../shared/schemas/memory';
import { MEMORY_MAX_CHARS } from '../../../shared/schemas/memory';
import { Button, CollapseMotion, Field, Modal, SpringPresence, Switch, cx } from '../../components/ui';
import './memory.css';

type MemoryScope = 'global' | 'project';

const sourceText = (memory: Memory) => memory.sourceType === 'manual' ? '手动添加' : '来自讨论（经主持人确认）';
const dateTimeText = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

type ListState = { items: Memory[]; loading: boolean; failed: boolean };

function useMemoryList(api: MemoryApiContract, input: { scope: MemoryScope; projectRoomId?: string }) {
  const [state, setState] = useState<ListState>({ items: [], loading: true, failed: false });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => {
    let alive = true;
    setState(previous => ({ ...previous, loading: true, failed: false }));
    void Promise.resolve().then(() => api.list(input)).then(items => {
      if (alive) setState({ items: Array.isArray(items) ? items : [], loading: false, failed: false });
    }).catch(() => {
      if (alive) setState(previous => ({ ...previous, loading: false, failed: true }));
    });
    return () => { alive = false; };
  }, [api, input.scope, input.projectRoomId, version]);
  return { ...state, reload };
}

function useGlobalMemorySetting(api: MemoryApiContract) {
  const [enabled, setEnabled] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void Promise.resolve().then(() => api.getSettings()).then(value => {
      if (alive) { setEnabled(value.enabled); setFailed(false); }
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [api]);
  const update = async (value: boolean) => {
    try { const result = await api.setEnabled({ enabled: value }); setEnabled(result.enabled); setFailed(false); }
    catch { setFailed(true); }
  };
  return { enabled, failed, update };
}

type EditorProps = {
  api: MemoryApiContract;
  memory?: Memory;
  scope: MemoryScope;
  projectRoomId?: string;
  onClose: () => void;
  onSaved: () => void;
};

function MemoryEditor({ api, memory, scope, projectRoomId, onClose, onSaved }: EditorProps) {
  const [content, setContent] = useState(memory?.content ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const over = content.length > MEMORY_MAX_CHARS;
  const trimmed = content.trim();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed || over) return;
    setBusy(true); setError('');
    try {
      if (memory) await api.update({ id: memory.id, content: trimmed });
      else await api.create({ scope, ...(scope === 'project' && projectRoomId ? { projectRoomId } : {}), content: trimmed, sourceType: 'manual' });
      onSaved();
    } catch { setError('记忆没有保存下来，请稍后重试。'); setBusy(false); }
  };
  return <Modal title={memory ? '编辑记忆' : '添加记忆'} description="记忆会作为背景材料提供给符合范围的讨论。" onClose={onClose} busy={busy}
    footer={<><Button disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" type="submit" form="memory-form" disabled={busy || !trimmed || over}>{busy ? '正在保存…' : '保存'}</Button></>}>
    <form id="memory-form" className="form-stack" onSubmit={event => void save(event)} noValidate>
      <Field label="记忆内容" help={`${content.length} / ${MEMORY_MAX_CHARS} 字${over ? '，超出了上限，请删减。' : ''}`} error={error || undefined}>
        {props => <textarea {...props} className="textarea memory-editor" autoFocus rows={5} value={content} disabled={busy} aria-invalid={over || undefined}
          onChange={event => setContent(event.target.value)} placeholder="例如：主持人偏好的表达方式，或这个项目已经确认的决定。" />}
      </Field>
    </form>
  </Modal>;
}

function DeleteMemory({ memory, onClose, onDeleted, api }: { memory: Memory; api: MemoryApiContract; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    setBusy(true); setError('');
    try { await api.delete({ id: memory.id }); onDeleted(); }
    catch { setError('记忆没有删除，请稍后重试。'); setBusy(false); }
  };
  return <Modal title="删除这条记忆？" description="删除后，之后的讨论不会再使用它。这个操作不能撤销。" onClose={onClose} busy={busy}
    footer={<><Button data-autofocus disabled={busy} onClick={onClose}>取消</Button><Button variant="danger" solid icon={Trash2} disabled={busy} onClick={() => void remove()}>{busy ? '正在删除…' : '删除'}</Button></>}>
    <p className="memory-delete-preview">“{memory.content}”</p>
    {error && <p role="alert" className="field-error">{error}</p>}
  </Modal>;
}

function MemoryRows({ api, items, scope, projectRoomId, onChanged, disabled }: { api: MemoryApiContract; items: Memory[]; scope: MemoryScope; projectRoomId?: string; onChanged: () => void; disabled?: boolean }) {
  const [editor, setEditor] = useState<Memory | 'new'>();
  const [deleting, setDeleting] = useState<Memory>();
  if (!items.length) return <div className="memory-empty"><Brain aria-hidden size={18} /><span>还没有记忆。你可以手动添加一条。</span></div>;
  return <>
    <ul className="memory-list">
      {items.map(item => <li className="memory-row" key={item.id}>
        <div className="memory-copy"><p>{item.content}</p>
          <div className="memory-provenance">
            <small>{sourceText(item)}{item.sourceType === 'manual' ? ' · 没有讨论来源' : ''}</small>
            {item.sourceContext && <>
              <small>来源讨论：{item.sourceContext.discussionName}</small>
              <small>来源消息：{item.sourceContext.messagePreview}</small>
              <small>来源时间：{dateTimeText(item.sourceContext.messageCreatedAt)}</small>
            </>}
            {item.updatedAt && <small>更新时间：{dateTimeText(item.updatedAt)}</small>}
          </div>
        </div>
        <div className="memory-actions">
          <Button size="sm" variant="quiet" disabled={disabled} icon={Pencil} aria-label={`编辑「${item.content}」`} onClick={() => setEditor(item)}>编辑</Button>
          <Button size="sm" variant="quiet" disabled={disabled} icon={Trash2} aria-label={`删除「${item.content}」`} onClick={() => setDeleting(item)}>删除</Button>
        </div>
      </li>)}
    </ul>
    {editor && <MemoryEditor api={api} memory={editor === 'new' ? undefined : editor} scope={scope} projectRoomId={projectRoomId} onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); onChanged(); }} />}
    {deleting && <DeleteMemory api={api} memory={deleting} onClose={() => setDeleting(undefined)} onDeleted={() => { setDeleting(undefined); onChanged(); }} />}
  </>;
}

type PanelProps = { api: MemoryApiContract; projectRoomId?: string };

export function GlobalMemoryPanel({ api }: PanelProps) {
  const setting = useGlobalMemorySetting(api);
  const list = useMemoryList(api, useMemo(() => ({ scope: 'global' as const }), []));
  const [editor, setEditor] = useState(false);
  return <section className="section memory-panel" aria-label="全局记忆">
    <div className="memory-panel-head"><div className="grow"><h2>关于你的记忆</h2><p className="lead">全局记忆可以用于所有项目和独立讨论。只记录你说过或明确认可的内容。</p></div>
      <Button size="sm" icon={Plus} disabled={list.loading || setting.failed} onClick={() => setEditor(true)}>添加记忆</Button></div>
    <div className="card memory-setting"><div className="card-row"><span className="grow"><b>允许讨论使用全局记忆</b><small>关闭后所有讨论都不会带全局记忆或项目记忆，已保存的记忆仍会保留。</small></span>
      <Switch label="允许讨论使用记忆（全局开关）" checked={setting.enabled ?? false} disabled={setting.enabled === undefined || setting.failed} onChange={value => void setting.update(value)} /></div></div>
    {setting.failed && <p role="alert" className="field-error">记忆设置没有读出来，请稍后重试。</p>}
    {list.failed && <p role="alert" className="field-error">记忆没有读出来。<button type="button" className="link-btn" onClick={list.reload}>重试</button></p>}
    {list.loading ? <p role="status" className="muted">正在读取记忆…</p> : <div className="card"><MemoryRows api={api} items={list.items} scope="global" onChanged={list.reload} /></div>}
    {editor && <MemoryEditor api={api} scope="global" onClose={() => setEditor(false)} onSaved={() => { setEditor(false); list.reload(); }} />}
  </section>;
}

export function ProjectMemorySection({ api, projectRoomId, readOnly = false }: Required<PanelProps> & { readOnly?: boolean }) {
  const [settings, setSettings] = useState<{ useGlobalMemory: boolean }>();
  const [failed, setFailed] = useState(false);
  const list = useMemoryList(api, useMemo(() => ({ scope: 'project' as const, projectRoomId }), [projectRoomId]));
  const [editor, setEditor] = useState(false);
  const loadSettings = useCallback(async () => {
    try { const value = await api.getProjectSettings(projectRoomId); setSettings({ useGlobalMemory: value.useGlobalMemory }); setFailed(false); }
    catch { setFailed(true); }
  }, [api, projectRoomId]);
  useEffect(() => { void loadSettings(); }, [loadSettings]);
  const updateGlobal = async (useGlobalMemory: boolean) => {
    try { const value = await api.setProjectUseGlobalMemory({ projectRoomId, useGlobalMemory }); setSettings({ useGlobalMemory: value.useGlobalMemory }); setFailed(false); }
    catch { setFailed(true); }
  };
  return <section className="section memory-panel" aria-label="项目记忆">
    <div className="memory-panel-head"><div className="grow"><h2>项目记忆</h2><p className="lead">项目记忆只在当前项目的讨论中使用；全局记忆是否一起使用由下面开关决定。</p></div>
      <Button size="sm" icon={Plus} disabled={readOnly || list.loading || failed} onClick={() => setEditor(true)}>添加记忆</Button></div>
    <div className="card memory-setting"><div className="card-row"><span className="grow"><b>在本项目中使用全局记忆</b><small>关闭这个项目开关后，本项目仍会使用项目记忆；其他项目不受影响。全局开关关闭时，本项目也不会使用任何记忆。</small></span>
      <Switch label="在本项目中使用全局记忆（项目开关）" checked={settings?.useGlobalMemory ?? false} disabled={readOnly || !settings || failed} onChange={value => void updateGlobal(value)} /></div></div>
    {failed && <p role="alert" className="field-error">项目记忆设置没有读出来。<button type="button" className="link-btn" onClick={() => void loadSettings()}>重试</button></p>}
    {list.failed && <p role="alert" className="field-error">项目记忆没有读出来。<button type="button" className="link-btn" onClick={list.reload}>重试</button></p>}
    {list.loading ? <p role="status" className="muted">正在读取项目记忆…</p> : <div className="card"><MemoryRows api={api} items={list.items} scope="project" projectRoomId={projectRoomId} disabled={readOnly} onChanged={list.reload} /></div>}
    {editor && <MemoryEditor api={api} scope="project" projectRoomId={projectRoomId} onClose={() => setEditor(false)} onSaved={() => { setEditor(false); list.reload(); }} />}
  </section>;
}

export function MemoryUsage({ api, roomId, roomKind }: { api: MemoryApiContract; roomId: string; roomKind: 'project' | 'standalone' }) {
  const [items, setItems] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setFailed(false); setOpen(false);
    try {
      const settings = await api.getSettings();
      if (!settings.enabled) { setItems([]); return; }
      const global = roomKind === 'project' ? await api.getProjectSettings(roomId) : undefined;
      const results = await Promise.all([
        roomKind === 'standalone' || global?.useGlobalMemory ? api.list({ scope: 'global' }) : Promise.resolve([]),
        roomKind === 'project' ? api.list({ scope: 'project', projectRoomId: roomId }) : Promise.resolve([]),
      ]);
      const unique = new Map<string, Memory>();
      for (const value of results.flat()) unique.set(value.id, value);
      setItems([...unique.values()]);
    } catch { setItems([]); setFailed(true); }
    finally { setLoading(false); }
  }, [api, roomId, roomKind]);
  useEffect(() => { void load(); }, [load]);
  if (loading) return null;
  if (failed) return <p className="memory-usage field-error" role="alert">本场记忆暂时无法读取。<button type="button" className="link-btn" onClick={() => void load()}>重试</button></p>;
  if (!items.length) return null;
  const global = items.filter(item => item.scope === 'global');
  const project = items.filter(item => item.scope === 'project');
  const group = (label: string, values: Memory[]) => values.length ? <li key={label}><b>{label}（{values.length}）</b><ul>{values.map(item => <li key={item.id}>{item.content}</li>)}</ul></li> : null;
  return <div className={cx('memory-usage', open && 'is-open')}>
    <button type="button" className="memory-usage-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Brain aria-hidden size={15} />本场当前使用了 {items.length} 条记忆<span className="memory-usage-hint">{open ? '收起' : '展开查看'}</span>
    </button>
    <SpringPresence>
      {open && (
        <CollapseMotion key="memory-list">
          <ul className="memory-usage-list">{group('全局记忆', global)}{group('本项目记忆', project)}</ul>
        </CollapseMotion>
      )}
    </SpringPresence>
  </div>;
}
