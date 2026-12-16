import { useState, type FormEvent } from 'react';
import { Check, CircleAlert, FlaskConical, RefreshCw } from 'lucide-react';
import type { AgentConfiguration, CreateAgentInput, ProviderReadiness, ProviderSummary } from '../../../shared/contracts/configuration';
import { createAgentInputSchema } from '../../../shared/schemas/configuration';
import { catalogServiceAt, modelNote, serviceCatalog } from '../../../shared/serviceCatalog';
import { Button, Choice, Field, Modal } from '../../components/ui';
import { delistedText, modelBlockText, multimodalText } from '../settings/model';
import { defaultModelFor, roleTemplates, roomErrorText } from './templates';

const SEPARATOR = '\u0000';
type Option = {
  value: string;
  providerId: string;
  group: string;
  modelId: string;
  label: string;
  multimodal: boolean;
  usable?: boolean;
  reason: string;
  mock: boolean;
  source?: 'catalog' | 'discovered';
};

/** Every configured model of every usable service, labelled with why it cannot take part when it cannot. */
export function modelOptions(providers: readonly ProviderSummary[], readiness: readonly ProviderReadiness[] | undefined): Option[] {
  return providers.filter(provider => provider.enabled && provider.configurationValid && provider.kind !== null).flatMap(provider => {
    const ids = provider.kind === 'mock' ? ['mock'] : [...new Set([...provider.customModels.map(model => model.id), provider.defaultModelId].filter((id): id is string => Boolean(id)))];
    const row = readiness?.find(item => item.providerId === provider.id);
    return ids.flatMap(modelId => {
      const state = row?.models.find(model => model.modelId === modelId);
      if (row && !state || state?.blockedBy === 'unsupported') return [];
      const name = provider.customModels.find(model => model.id === modelId)?.name ?? modelId;
      const listed = catalogServiceAt(serviceCatalog, row?.baseUrl)?.models.find(model => model.id === modelId);
      const note = listed && modelNote(listed);
      return [{
        value: `${provider.id}${SEPARATOR}${modelId}`,
        providerId: provider.id,
        group: provider.name,
        modelId,
        multimodal: Boolean(listed?.multimodal),
        mock: provider.kind === 'mock',
        source: state?.source ?? (provider.kind === 'mock' ? undefined : listed ? 'catalog' : undefined),
        label: provider.kind === 'mock' ? '演示（不联网）' : `${name === modelId ? modelId : `${name}（${modelId}）`}${note ? ` · ${note}` : ''}`,
        usable: state?.usable,
        reason: state?.delisted ? delistedText : modelBlockText(state),
      }];
    });
  });
}

/** The value a model select holds for this member; empty when none is chosen. */
export const modelValue = (agent: Pick<AgentConfiguration, 'providerId' | 'modelId'>) => agent.providerId && agent.modelId ? `${agent.providerId}${SEPARATOR}${agent.modelId}` : '';
/** What that value means for the member's two fields. */
export function modelChoice(value: string): { providerId: string | null; modelId: string | null } {
  const [providerId, modelId] = value ? value.split(SEPARATOR) : [null, null];
  return { providerId: providerId ?? null, modelId: modelId ?? null };
}

/** The choices of a model select, grouped by source when discovered models exist, else under each service's name. */
export function ModelOptions({ options, value, emptyLabel = '暂不选择' }: { options: readonly Option[]; value: string; emptyLabel?: string }) {
  const hasDiscovered = options.some(option => option.source === 'discovered');
  const realProviders = new Set(options.filter(option => !option.mock).map(option => option.providerId)).size;
  const formatOption = (option: Option, prefixProvider = false) =>
    `${prefixProvider ? `${option.group} · ` : ''}${option.label}${option.reason ? ` — ${option.reason}` : ''}`;

  if (hasDiscovered) {
    const catalogGroup = options.filter(option => !option.mock && option.source !== 'discovered');
    const discoveredGroup = options.filter(option => !option.mock && option.source === 'discovered');
    const mockGroup = options.filter(option => option.mock);
    return <>
      <option value="">{emptyLabel}</option>
      {value !== '' && !options.some(option => option.value === value) && <option value={value}>原来的选择已不可用，请换一个模型</option>}
      {catalogGroup.length > 0 && <optgroup label="内置推荐">
        {catalogGroup.map(option => <option key={option.value} value={option.value}>{formatOption(option, realProviders > 1)}</option>)}
      </optgroup>}
      {discoveredGroup.length > 0 && <optgroup label="账号新发现">
        {discoveredGroup.map(option => <option key={option.value} value={option.value}>{formatOption(option, realProviders > 1)}</option>)}
      </optgroup>}
      {mockGroup.length > 0 && <optgroup label={mockGroup[0]!.group}>
        {mockGroup.map(option => <option key={option.value} value={option.value}>{formatOption(option, false)}</option>)}
      </optgroup>}
    </>;
  }

  return <>
    <option value="">{emptyLabel}</option>
    {value !== '' && !options.some(option => option.value === value) && <option value={value}>原来的选择已不可用，请换一个模型</option>}
    {[...new Set(options.map(option => option.providerId))].map(providerId => {
      const group = options.filter(option => option.providerId === providerId);
      return <optgroup key={providerId} label={group[0]!.group}>{group.map(option => <option key={option.value} value={option.value}>{formatOption(option, false)}</option>)}</optgroup>;
    })}
  </>;
}

export type MemberDialogProps = {
  agent?: AgentConfiguration; roomId: string; order: number; providers: readonly ProviderSummary[]; readiness: readonly ProviderReadiness[] | undefined;
  onSave: (input: CreateAgentInput) => Promise<void>; onClose: () => void; onOpenSettings: () => void;
  onRefreshModels?: (providerId: string) => Promise<void>;
};

/** 添加 / 编辑成员: a role template fills name, role and 设定 (D5-A); the difference between name and role is written out. */
export function MemberDialog({ agent, roomId, order, providers, readiness, onSave, onClose, onOpenSettings, onRefreshModels }: MemberDialogProps) {
  const fallback = agent ? undefined : defaultModelFor(providers, readiness);
  const [template, setTemplate] = useState(agent ? '' : roleTemplates[0].id);
  const [name, setName] = useState(agent?.displayName ?? roleTemplates[0].name);
  const [role, setRole] = useState(agent?.roleTemplateId ?? roleTemplates[0].role);
  const [prompt, setPrompt] = useState(agent?.systemPrompt ?? roleTemplates[0].prompt);
  const [model, setModel] = useState(agent?.providerId && agent.modelId ? modelValue(agent) : fallback ? modelValue(fallback) : '');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false); const [refreshNote, setRefreshNote] = useState('');
  const options = modelOptions(providers, readiness);
  const selected = options.find(option => option.value === model);
  const stale = model !== '' && !selected;

  const hasSavedKey = (provider: ProviderSummary) => {
    const row = readiness?.find(item => item.providerId === provider.id);
    return row ? (row.keyState === 'configured' || row.keyState === 'session') : provider.hasStoredKey;
  };
  const selectedChoiceProviderId = modelChoice(model).providerId;
  const activeProvider = (selectedChoiceProviderId
    ? providers.find(item => item.id === selectedChoiceProviderId)
    : undefined)
    ?? providers.find(item => item.enabled && item.configurationValid && item.kind !== null && item.kind !== 'mock' && hasSavedKey(item));
  const canRefreshTarget = Boolean(
    onRefreshModels
    && activeProvider
    && activeProvider.enabled
    && activeProvider.configurationValid
    && activeProvider.kind !== null
    && activeProvider.kind !== 'mock'
    && hasSavedKey(activeProvider),
  );

  async function handleRefreshModels() {
    if (!onRefreshModels || !activeProvider || !canRefreshTarget || refreshing) return;
    setRefreshing(true);
    setRefreshNote('');
    try {
      await onRefreshModels(activeProvider.id);
      setRefreshNote(`已同步「${activeProvider.name}」最新模型列表`);
    } catch {
      setRefreshNote('未能刷新模型列表，请稍后重试');
    } finally {
      setRefreshing(false);
    }
  }

  function choose(id: string) {
    const next = roleTemplates.find(item => item.id === id)!;
    setTemplate(id); setName(next.name); setRole(next.role); setPrompt(next.prompt); setError('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = createAgentInputSchema.safeParse({ roomId, displayName: name, roleTemplateId: role, systemPrompt: prompt, ...modelChoice(model), enabled: agent?.enabled ?? true, displayOrder: agent?.displayOrder ?? order });
    if (!parsed.success) { setError(!name.trim() ? '请填写名字。' : !role.trim() ? '请填写角色，例如“审查”。' : '有一项填写不对，请检查。'); return; }
    setBusy(true); setError('');
    try { await onSave(parsed.data); }
    catch (cause) { setError(roomErrorText(cause)); setBusy(false); }
  }

  const footer = <><Button disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" type="submit" form="member-form" disabled={busy}>{busy ? '正在保存…' : agent ? '保存' : '添加'}</Button></>;
  return <Modal wide title={agent ? `编辑「${agent.displayName}」` : '添加成员'} description={agent ? '改动只影响之后开始的讨论；已有讨论保留当时的成员设定。' : '先选一个角色，名字和设定会自动填好，都可以再改。'}
    onClose={onClose} busy={busy} footer={footer}>
    <form id="member-form" className="form-stack" onSubmit={event => void submit(event)} noValidate>
      {!agent && <div className="choice-grid" role="group" aria-label="角色模板">{roleTemplates.map(item => <Choice key={item.id} selected={template === item.id} title={item.label} onSelect={() => choose(item.id)}>{item.summary}</Choice>)}</div>}
      <div className="form-grid">
        <Field label="名字" help="显示在讨论里，随你取，比如“架构师”或“B”。">{props => <input {...props} className="input" value={name} disabled={busy} onChange={event => setName(event.target.value)} aria-invalid={!name.trim() || undefined} />}</Field>
        <Field label="角色" help="决定 TA 做什么。起草、审查、总结在严格流程里会自动带上内置的发言要求；其他角色按下面的设定发言。">{props => <input {...props} className="input" value={role} disabled={busy} onChange={event => setRole(event.target.value)} aria-invalid={!role.trim() || undefined} />}</Field>
      </div>
      <Field label="设定" optional help="写给这位成员的长期要求，每次发言都会带上。">{props => <textarea {...props} className="textarea" rows={3} value={prompt} disabled={busy} onChange={event => setPrompt(event.target.value)} />}</Field>
      <Field label="模型">{props => <div className="member-model-row">
        <select {...props} className="select input" value={model} disabled={busy} onChange={event => { setModel(event.target.value); setError(''); setRefreshNote(''); }}>
          <ModelOptions options={options} value={model} />
        </select>
        {onRefreshModels && activeProvider && activeProvider.kind !== 'mock' && (
          <Button
            size="sm"
            variant="quiet"
            className="member-refresh-btn"
            icon={RefreshCw}
            disabled={busy || refreshing || !canRefreshTarget}
            title={canRefreshTarget ? `刷新「${activeProvider.name}」的最新模型列表` : '请先启用该服务并填写 Key'}
            onClick={() => void handleRefreshModels()}
          >
            {refreshing ? '刷新中…' : '刷新模型'}
          </Button>
        )}
      </div>}</Field>
      {refreshNote && <p className="small muted model-state" role="status">{refreshNote}</p>}
      <p className="model-state" role="status">{selected?.mock ? <span className="status-text muted"><FlaskConical aria-hidden />演示成员不联网，回复是预先写好的示例，不代表真实模型的水平。</span>
        : selected?.usable && selected.reason ? <span className="status-text warn-text"><CircleAlert aria-hidden />{selected.reason}。还可以继续用，由你决定。</span>
        : selected?.usable ? <span className="status-text ok-text"><Check aria-hidden />可以使用：Key 已保存。{selected.multimodal ? multimodalText : ''}</span>
          : selected ? <span className="status-text warn-text"><CircleAlert aria-hidden />暂时不能参与讨论：{selected.reason || '状态未知'}。<button type="button" className="link-btn" onClick={onOpenSettings}>去设置</button></span>
            : <span className="status-text warn-text"><CircleAlert aria-hidden />{agent?.withheldModelId ? '之前填的模型名像 API Key，已隐藏且不会使用；请重新选择。' : stale ? '原来选的模型已不可用，请重新选择。' : '还没选模型，暂时不会参与讨论。'}
              {options.length === 0 && <> 还没有可用的服务，<button type="button" className="link-btn" onClick={onOpenSettings}>去连接一个</button>。</>}</span>}</p>
      {error && <p className="field-error" role="alert">{error}</p>}
    </form>
  </Modal>;
}
