import { useEffect, useId, useState } from 'react';
import { LayoutGroup } from 'motion/react';
import { ChevronDown, ChevronUp, CircleAlert, Image, ImageOff, Minus, Pencil, Plus } from 'lucide-react';
import type { AgentConfiguration, AgentInput, CreateAgentInput, ProviderReadiness, ProviderSummary, RoomManagementApiContract } from '../../../shared/contracts/configuration';
import { CollapseMotion, IconButton, MemberOrb, SlidingPill, SpringPresence, Tag, Tooltip, cx } from '../../components/ui';
import { MAX_PARTICIPANTS, MIN_PARTICIPANTS, groupChatMode, isFixedPair, modeSummary, nextDraft, participantsFor, speakersOf, speakingOrder, templateLabel, templates, type DiscussionMode, type WorkflowDraft } from '../workflows/model';
import { readRoomCount, writeRoomCount } from '../workflows/storage';
import { MemberDialog, ModelOptions, modelChoice, modelOptions, modelValue } from './MemberDialog';
import { memberLine } from './RoomPage';
import { agentInput, defaultModelFor, nextMemberInput, roleShown, roomErrorText } from './templates';
import { imageSupportLabels, memberImageSupport } from '../attachments/support';
import { artifactKindLabels, type ProjectArtifact } from '../../../shared/schemas/artifact';
import '../attachments/images.css';

const SETUP_COLLAPSED_KEY = 'roundtable.setupCollapsed';
const readSetupCollapsed = (): boolean => {
  try {
    const raw = localStorage.getItem(SETUP_COLLAPSED_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
};
const writeSetupCollapsed = (value: boolean) => {
  try { localStorage.setItem(SETUP_COLLAPSED_KEY, String(value)); }
  catch { /* The choice still applies to this window. */ }
};

export type NewDiscussionSetupProps = {
  api: Pick<RoomManagementApiContract, 'createAgent' | 'updateAgent'>; roomId: string;
  /** The room's members, without the archived ones. */
  members: readonly AgentConfiguration[];
  /** The room's remembered flow, if it has one to remember. */
  draft: WorkflowDraft | undefined;
  /** How this room talks: the flow's template, or 群聊 or free discussion, which have no flow. */
  mode: DiscussionMode;
  providers: readonly ProviderSummary[]; readiness: readonly ProviderReadiness[] | undefined; readOnly?: boolean;
  /** Reads the members again; what it resolves with is what the page now shows. */
  reload: () => Promise<readonly AgentConfiguration[]>;
  /** Remembers the mode for this room; false when this profile cannot store it. */
  onDraft: (draft: WorkflowDraft | null, mode: DiscussionMode) => boolean;
  onOpenSettings: () => void; onConnectMore: () => void; onCustomFlow: () => void;
  /** This page shows models: a moment a service's list may be looked at again. */
  onShown?: () => void;
  /** D167: a 独立讨论. Its members are its own copy of the 常用阵容, so what is changed here stays in this discussion. */
  standalone?: boolean; onOpenLineup?: () => void;
  /** D173: optional project results. An empty selection is intentional and is the default. */
  projectArtifacts?: readonly ProjectArtifact[]; selectedArtifactVersionIds?: readonly string[]; onArtifactSelectionChange?: (ids: string[]) => void;
  /** D185: refresh discovered models directly from the member dialog. */
  onRefreshModels?: (providerId: string) => Promise<void>;
  /** D185: active scenario preset title when this standalone session was seeded from a scenario preset. */
  activeScenarioTitle?: string;
  /** D189: incremented when a Hero Roundtable orb is clicked to expand setup smoothly. */
  expandRequestNonce?: number;
};

const byOrder = (members: readonly AgentConfiguration[]) => [...members].sort((a, b) => a.displayOrder - b.displayOrder);
const asWorkflowMembers = (members: readonly AgentConfiguration[]) => members.map(member => ({ id: member.id, name: member.displayName, enabled: member.enabled, role: member.roleTemplateId }));

/**
 * 新讨论 (D187 / D189): defaults to a whisper-quiet borderless single-line summary below the presets; expands cleanly
 * when the host clicks 调整 or clicks a hero orb, or whenever any member needs model attention.
 */
export function NewDiscussionSetup({ api, roomId, members, draft, mode, providers, readiness, readOnly, reload, onDraft, onOpenSettings, onConnectMore, onCustomFlow, onShown, standalone, onOpenLineup, projectArtifacts, selectedArtifactVersionIds = [], onArtifactSelectionChange, onRefreshModels, activeScenarioTitle, expandRequestNonce = 0 }: NewDiscussionSetupProps) {
  const [changing, setChanging] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState<Record<string, Partial<AgentInput>>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<AgentConfiguration>();
  const [collapsed, setCollapsed] = useState<boolean>(() => readSetupCollapsed());
  const bodyId = useId();
  useEffect(() => { onShown?.(); setError(''); setNotice(''); }, [roomId]);
  useEffect(() => { if (editor) onShown?.(); }, [Boolean(editor)]);
  useEffect(() => {
    if (!expandRequestNonce) return;
    setCollapsed(false);
    writeSetupCollapsed(false);
  }, [expandRequestNonce]);

  const ordered = byOrder(members);
  const template: DiscussionMode = draft?.template ?? mode;
  const fixed = isFixedPair(template);
  const shown = speakersOf(draft, ordered);
  const count = shown.length;
  const options = modelOptions(providers, readiness);
  const realServices = providers.filter(provider => provider.enabled && provider.kind !== null && provider.kind !== 'mock').length;
  const disabled = changing || readOnly;

  const memberRows = speakingOrder(shown, draft).map(agent => {
    const current = { ...agent, ...saving[agent.id] } as AgentConfiguration;
    const value = modelValue(current);
    const busy = agent.id in saving;
    const role = roleShown(agent);
    const line = memberLine(current, providers, readiness);
    const sight = current.providerId || agent.builtInDemo ? memberImageSupport(current, providers, readiness) : undefined;
    return { agent, value, busy, role, line, sight };
  });
  const hasWarning = Boolean(error) || Object.keys(errors).length > 0 || memberRows.some(row => row.line.warn);
  const expanded = !collapsed || hasWarning;

  function toggleCollapsed() {
    if (hasWarning) return;
    const next = !collapsed;
    setCollapsed(next);
    writeSetupCollapsed(next);
  }

  /** Takes the room to this mode and number of members: only what differs is written, and members who step out keep everything. */
  async function arrange(nextTemplate: DiscussionMode, nextCount: number) {
    setChanging(true); setError(''); setNotice('');
    try {
      let current = byOrder(members);
      const wanted = isFixedPair(nextTemplate) ? 2 : nextCount;
      for (let missing = wanted - current.length; missing > 0; missing--) {
        await api.createAgent(nextMemberInput(roomId, current, defaultModelFor(providers, readiness)));
        current = byOrder(await reload());
      }
      const taking = new Set(participantsFor(nextTemplate, asWorkflowMembers(current), wanted));
      for (const agent of current) if (agent.enabled !== taking.has(agent.id)) await api.updateAgent({ ...agentInput(agent), enabled: taking.has(agent.id) });
      const next = byOrder(await reload());
      const plan = nextDraft({ template: nextTemplate, previous: draft, previousMembers: asWorkflowMembers(ordered), members: asWorkflowMembers(next) });
      writeRoomCount(roomId, isFixedPair(nextTemplate) ? readRoomCount(roomId) ?? 3 : wanted);
      if (!onDraft(plan.draft, nextTemplate)) setError('这台电脑没能记住讨论方式，这次按默认的群聊进行。');
      else if (plan.notice) setNotice(plan.notice);
    } catch (cause) {
      setError(`没有全部改好，下面是现在的样子。${roomErrorText(cause)}`);
      await reload().catch(() => {});
    } finally { setChanging(false); }
  }
  function chooseMode(next: DiscussionMode) {
    if (next === template) return;
    if (!fixed) writeRoomCount(roomId, count);
    void arrange(next, isFixedPair(next) ? 2 : fixed ? readRoomCount(roomId) ?? 3 : Math.max(MIN_PARTICIPANTS, count));
  }
  async function change(agent: AgentConfiguration, patch: Partial<AgentInput>) {
    setSaving(value => ({ ...value, [agent.id]: patch })); setErrors(({ [agent.id]: _old, ...rest }) => rest);
    try {
      await api.updateAgent({ ...agentInput(agent), ...patch });
      await reload();
    } catch (cause) {
      setErrors(value => ({ ...value, [agent.id]: `没有保存，还是原来的选择。${roomErrorText(cause)}` }));
    } finally { setSaving(({ [agent.id]: _done, ...rest }) => rest); }
  }

  return <section className={cx('setup', !expanded && 'is-collapsed')} aria-label="这场讨论怎么进行">
    <div className="setup-head">
      <div className="setup-summary">
        {memberRows.length > 0 && (
          <span className="member-orb-stack setup-avatars" aria-hidden>
            {memberRows.slice(0, 5).map(({ agent }, index) => <MemberOrb key={agent.id} name={agent.displayName} size="sm" index={index} />)}
          </span>
        )}
        <span className="setup-summary-text">
          <span className="setup-summary-mode">{templateLabel(template)}</span>
          <span className="setup-summary-dot" aria-hidden>·</span>
          <span>{count} 位成员</span>
          {!standalone && selectedArtifactVersionIds.length > 0 && (
            <>
              <span className="setup-summary-dot" aria-hidden>·</span>
              <span className="setup-summary-artifacts">已带入 {selectedArtifactVersionIds.length} 项成果</span>
            </>
          )}
        </span>
        {hasWarning && <Tag tone="warn">需处理模型</Tag>}
      </div>
      <Tooltip content={hasWarning ? '存在需处理的成员模型，已保持展开' : expanded ? '收起成员与模式配置' : '调整成员、模型与讨论方式'}>
        <button
          type="button"
          className="setup-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          disabled={hasWarning}
          onClick={toggleCollapsed}
        >
          <span>{expanded ? '收起' : '调整'}</span>
          {expanded ? <ChevronUp aria-hidden size={14} /> : <ChevronDown aria-hidden size={14} />}
        </button>
      </Tooltip>
    </div>
    <SpringPresence>
      {expanded && (
        <CollapseMotion key="setup-body" className="setup-body" id={bodyId}>
          <div className="setup-toolbar">
            <LayoutGroup id={`setup-modes-${bodyId}`}>
              <div className="setup-modes" role="group" aria-label="讨论方式">
                <div className="seg has-sliding setup-seg">
                  <button type="button" aria-pressed={template === groupChatMode.id} disabled={disabled} onClick={() => chooseMode(groupChatMode.id)}>
                    {template === groupChatMode.id && <SlidingPill layoutId="setup-mode-pill" className="seg-pill" />}
                    <span className="seg-inner">{groupChatMode.label}</span>
                  </button>
                </div>
                <span className="setup-strict">
                  <span className="setup-strict-label" id="setup-strict">更严格的流程</span>
                  <span className="seg has-sliding setup-seg" role="group" aria-labelledby="setup-strict">
                    {templates.map(item => (
                      <button key={item.id} type="button" aria-pressed={template === item.id} disabled={disabled} onClick={() => chooseMode(item.id)}>
                        {template === item.id && <SlidingPill layoutId="setup-mode-pill" className="seg-pill" />}
                        <span className="seg-inner">{item.label}</span>
                      </button>
                    ))}
                  </span>
                </span>
              </div>
            </LayoutGroup>
            <div className="setup-count-wrap">
              {fixed ? <span className="setup-fixed">固定 2 人</span>
                : <span className="member-count" role="group" aria-label="几位成员">
                  <IconButton size="sm" icon={Minus} label="减少一位成员" disabled={disabled || count <= MIN_PARTICIPANTS} onClick={() => void arrange(template, count - 1)} />
                  <output className="member-count-value tabular" aria-live="polite">{count}</output>
                  <IconButton size="sm" icon={Plus} label="增加一位成员" disabled={disabled || count >= MAX_PARTICIPANTS} onClick={() => void arrange(template, count + 1)} /></span>}
            </div>
          </div>
          <p className="small muted setup-hint">{modeSummary(template, draft, shown)}{!readOnly && template !== groupChatMode.id && <button type="button" className="link-btn setup-link" onClick={onCustomFlow}>自定义流程</button>}</p>
          <div className="setup-members"><span className="setup-label">成员和模型</span>
            {shown.length === 0 ? <p className="small muted setup-empty">{fixed ? '这个方式需要两位成员。' : '点上方加号添加成员。'}</p>
              : <ol className="setup-list" aria-label="成员和模型">{memberRows.map(({ agent, value, busy, role, line, sight }) => (
                <li key={agent.id} className="setup-row">
                  <MemberOrb name={agent.displayName} size="md" />
                  <div className="setup-who"><b>{agent.displayName}</b>{role && <> <Tag>{role}</Tag></>}
                    {sight && <small className="setup-vision">{sight === 'no' ? <ImageOff aria-hidden size={12} /> : <Image aria-hidden size={12} />}{imageSupportLabels[sight]}</small>}</div>
                  <select className="select input setup-model" aria-label={`${agent.displayName} 的模型`} value={value} disabled={busy || disabled}
                    onChange={event => void change(agent, modelChoice(event.target.value))}>
                    <ModelOptions options={options} value={value} emptyLabel={agent.builtInDemo ? '内置演示（不联网）' : undefined} />
                  </select>
                  <IconButton size="sm" icon={Pencil} label={`编辑「${agent.displayName}」`} disabled={busy || disabled} onClick={() => setEditor(agent)} />
                  {errors[agent.id] ? <p className="setup-note field-error" role="alert">{errors[agent.id]}</p>
                    : line.warn && <p className="setup-note small warn-text"><CircleAlert aria-hidden size={13} className="inline-icon" />{line.text}</p>}
                </li>
              ))}</ol>}
          </div>
          {!standalone && projectArtifacts && <fieldset className="setup-artifacts"><legend>带入项目成果</legend>
            {projectArtifacts.length === 0 ? <p className="small muted">当前项目暂无有效成果。</p> : <div className="setup-artifact-options">{projectArtifacts.map(artifact => <label key={artifact.versionId} className="setup-artifact-option">
              <input type="checkbox" checked={selectedArtifactVersionIds.includes(artifact.versionId)} disabled={disabled} onChange={event => {
                const next = new Set(selectedArtifactVersionIds); if (event.target.checked) next.add(artifact.versionId); else next.delete(artifact.versionId); onArtifactSelectionChange?.([...next]);
              }} />
              <span><b>{artifact.title}</b><small>{artifactKindLabels[artifact.kind]} · {artifact.sourceDiscussion.task || artifact.sourceDiscussion.name}</small></span>
            </label>)}</div>}
          </fieldset>}
          {error && <p className="field-error setup-message" role="alert">{error}</p>}
          {notice && <p className="small muted setup-message" role="status">{notice}</p>}
          <p className="small muted setup-foot">{standalone ? <>{activeScenarioTitle ? `当前为「${activeScenarioTitle}」阵容，改动仅用于本场。` : '成员来自常用阵容，这里的改动只用于这一场。'}{onOpenLineup && <button type="button" className="link-btn setup-link setup-link-first" onClick={onOpenLineup}>修改常用阵容</button>}</>
            : '每位成员可以用不同的模型。这里改的是项目的成员和默认讨论方式，对这场和之后的讨论生效，已有讨论不变。'}
            {!readOnly && realServices <= 1 && <button type="button" className="link-btn setup-link" onClick={onConnectMore}>连接更多模型服务</button>}</p>
        </CollapseMotion>
      )}
    </SpringPresence>
    {editor && <MemberDialog key={editor.id} agent={editor} roomId={roomId} order={editor.displayOrder} providers={providers} readiness={readiness} onOpenSettings={onOpenSettings} onRefreshModels={onRefreshModels}
      onClose={() => setEditor(undefined)} onSave={async (input: CreateAgentInput) => {
        await api.updateAgent({ ...input, id: editor.id });
        await reload();
        setEditor(undefined);
      }} />}
  </section>;
}
