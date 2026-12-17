import type { AgentConfiguration, ProviderSummary, RoomConfiguration } from '../../shared/contracts/configuration';
import { errorCodeSchema } from '../../shared/schemas/error';
import type { RunSnapshot } from '../../shared/types/run';
import { timelineSlots } from '../features/host';
import { roleShown, starterTemplates } from '../features/rooms';
import { groupChatMode, type DiscussionMode, type WorkflowDraft, type WorkflowMember } from '../features/workflows';
import type { createRendererSession } from '../subscriptions/rendererSession';

export type RoundtableApi = Window['roundtable'];
export type RendererSession = ReturnType<typeof createRendererSession>;
export type Page = 'discussion' | 'rooms' | 'usage';

export const pageTitles: Record<Exclude<Page, 'discussion'>, string> = { rooms: '项目', usage: '用量' };
export const liveStatuses = ['running', 'pausing', 'paused', 'cancelling'];
export const starterNames = starterTemplates.map(template => template.name).join('、');
export const flowTemplates: readonly DiscussionMode[] = ['two-model-dialogue', 'review-revision', 'deep-debate'];

// D103: whole tokens within the workflow schema's ceiling; Main still refuses anything above the member's model limit.
export function parseOutputLimit(text: string): number | undefined {
  const value = /^\d{1,5}$/u.test(text.trim()) ? Number(text.trim()) : NaN;
  return Number.isSafeInteger(value) && value >= 1 && value <= 65536 ? value : undefined;
}

/** Resolves a timeline slot/message reveal key across both group-chat slots and linear messages. */
export function resolveTimelineRevealKey(
  snapshot: RunSnapshot,
  target: { slotId?: string; messageId?: string; messageNumber?: number },
): string | undefined {
  const slots = timelineSlots(snapshot);
  if (slots) {
    if (target.slotId && slots.some(slot => slot.slotId === target.slotId)) return target.slotId;
    if (target.messageId) {
      const version = snapshot.versions?.find(item => item.messageId === target.messageId);
      if (version && slots.some(slot => slot.slotId === version.slotId)) return version.slotId;
    }
    if (target.messageNumber !== undefined) return slots.find(slot => slot.number === target.messageNumber)?.slotId;
    return undefined;
  }
  if (target.messageId && snapshot.messages.some(item => item.id === target.messageId)) return target.messageId;
  if (target.messageNumber !== undefined) return snapshot.messages[target.messageNumber - 1]?.id;
  return undefined;
}

export const codeOf = (error: unknown) => {
  const value = error && typeof error === 'object' ? error as { code?: unknown; detail?: { code?: unknown } } : undefined;
  const parsed = errorCodeSchema.safeParse(value?.detail?.code ?? value?.code);
  return parsed.success ? parsed.data : 'internal_error';
};

/** Why Main would not compile a discussion mode for the current members, in words (D116). */
export const workflowRefusal = (error: unknown) => {
  const code = codeOf(error);
  return code === 'invalid_input' ? '按现在的成员和限制排不出这个流程：检查每个阶段的成员和轮数，总回合数不能超过“最多回合”。'
    : code === 'service_unsupported' || code === 'model_unsupported' ? '有成员用的模型已不再支持，请给 TA 换一个模型。'
      : code === 'invalid_state' || code === 'unsupported' || code === 'forbidden' ? '流程里有成员现在不能发言（可能还没选模型），看看成员那一栏。'
        : code === 'not_found' ? '这个项目或讨论已经不存在。' : '没能核对讨论方式，请稍后再试。';
};

export const remembered = (key: string, fallback: boolean) => {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === 'true';
  } catch {
    return fallback;
  }
};

export const remember = (key: string, value: boolean) => {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* The choice still applies to this window. */
  }
};

export type StatusPillTone = 'live' | 'neutral' | 'ok' | 'warn' | 'danger';

/** Maps the authoritative Run snapshot into the topbar status pill tone. */
export function statusPillTone(snapshot: RunSnapshot): StatusPillTone {
  return ['running', 'pausing', 'cancelling'].includes(snapshot.status) ? 'live'
    : snapshot.status === 'completed' && snapshot.groupChat ? 'neutral'
      : snapshot.status === 'completed' ? 'ok'
        : snapshot.durationStop ? 'warn'
          : snapshot.status === 'error' ? 'danger'
            : snapshot.status === 'interrupted' ? 'warn'
              : 'neutral';
}

/** Formats the subtitle beneath the centered new-discussion hero title. */
export function formatHeroSub(
  roomMembers: ReadonlyArray<AgentConfiguration> | undefined,
  heroSpeakers: ReadonlyArray<AgentConfiguration>,
  room: RoomConfiguration | undefined,
  workflowLabel: string,
): string {
  if (!roomMembers) return '正在读取成员…';
  const heroNames = heroSpeakers.length === 0 ? '暂无参与成员'
    : heroSpeakers.length <= 4 ? heroSpeakers.map(member => member.displayName).join('、')
      : `${heroSpeakers.slice(0, 3).map(member => member.displayName).join('、')} 等 ${heroSpeakers.length} 位成员`;
  return [room?.kind === 'project' ? room.name : undefined, workflowLabel, heroNames].filter(Boolean).join(' · ');
}

/** Formats the hover tooltip for a roundtable member orb on the landing screen. */
export function formatHeroOrbTip(member: AgentConfiguration, providers: readonly ProviderSummary[]): string {
  const model = member.builtInDemo
    ? '内置演示'
    : member.modelId
      ? (providers.find(p => p.id === member.providerId)?.customModels.find(m => m.id === member.modelId)?.name ?? member.modelId)
      : '未选模型';
  const role = member.roleTemplateId.trim() ? roleShown(member) : '成员';
  return role ? `${role} · ${model}（点击查看阵容）` : `${model}（点击查看阵容）`;
}

/** Formats the room's active discussion mode summary for the project configuration page. */
export function formatModeDetail(
  draft: WorkflowDraft | undefined,
  modeMembers: readonly WorkflowMember[],
  chatting: boolean,
  enabledCount: number,
): string {
  if (draft) {
    const names = (ids: string[]) => ids.map(id => modeMembers.find(member => member.id === id)?.name ?? '已不在成员里').join('、');
    const limit = `最多 ${draft.turnLimit} 回合 · ${draft.durationMinutes} 分钟`;
    return `${draft.phases.map(phase => `${phase.title}：${names(phase.participants)}`).join(' → ')} · ${limit}`;
  }
  return chatting ? groupChatMode.description : `参与讨论的成员按顺序轮流发言，共 ${Math.max(3, enabledCount)} 回合。`;
}
