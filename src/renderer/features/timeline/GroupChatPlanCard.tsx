import { Fragment } from 'react';
import { Check, ChevronRight, Circle, Square, TriangleAlert, Workflow } from 'lucide-react';
import type { GroupChatIntent, GroupChatRoundState, GroupChatRoundStep } from '../../../shared/schemas/groupChat';
import type { RunSnapshot } from '../../../shared/types/run';
import { Tag, cx } from '../../components/ui';
import { memberOf } from './model';

/** D179: Chinese role labels for group-chat collaboration steps and message header tags. */
export const GROUP_CHAT_INTENT_LABELS: Record<GroupChatIntent, string> = {
  claim: '分工交付',
  report: '汇报结果',
  challenge: '质疑把关',
  propose_merge: '融合收敛',
  summarize: '阶段小结',
  reply: '补充观点',
};

/** D179: lightweight role tag for a group-chat agent message; ordinary `reply` turns stay clean with no extra tag. */
export function groupChatMessageTag(snapshot: RunSnapshot, turnId: string | undefined): { label: string; title: string; tone?: 'neutral' | 'accent' } | undefined {
  const round = snapshot.groupChat?.round;
  if (!round || !turnId || !round.steps?.length) return undefined;
  const step = round.steps.find(item => item.turnId === turnId);
  if (!step) return undefined;
  if (round.mode === 'decision' && step.intent === 'propose_merge') {
    return { label: '最终拍板', title: '主持人指定综合各方观点做出的最终拍板', tone: 'accent' };
  }
  if (step.intent === 'reply') return undefined;
  return { label: GROUP_CHAT_INTENT_LABELS[step.intent], title: '本轮群聊协作职责' };
}

/** D179: active (non-dropped) collaboration steps when the current round is a multi-step task. */
export function activeTaskSteps(snapshot: RunSnapshot): GroupChatRoundStep[] {
  const round = snapshot.groupChat?.round;
  if (!round || round.mode !== 'task' || !round.steps?.length) return [];
  const steps = [...round.steps].filter(step => step.state !== 'dropped').sort((a, b) => a.position - b.position);
  return steps.length >= 2 ? steps : [];
}

type StepStatusKind = 'queued' | 'running' | 'completed' | 'failed' | 'stopped';
type StepStatus = { kind: StepStatusKind; label: string };

function stepStatusOf(snapshot: RunSnapshot, step: GroupChatRoundStep): StepStatus {
  if (step.state === 'queued') return { kind: 'queued', label: '待开始' };
  const turn = step.turnId ? snapshot.turns.find(item => item.turnId === step.turnId) : undefined;
  if (turn) {
    if (turn.status === 'running' || turn.status === 'pending' || turn.status === 'queued') return { kind: 'running', label: '进行中' };
    if (turn.status === 'completed') return { kind: 'completed', label: '已完成' };
    if (turn.status === 'failed') return { kind: 'failed', label: '失败' };
    if (turn.status === 'aborted' || turn.status === 'cancelled' || turn.status === 'interrupted') return { kind: 'stopped', label: '已停止' };
  }
  return snapshot.groupChat?.round?.state === 'open' ? { kind: 'running', label: '进行中' } : { kind: 'completed', label: '已完成' };
}

type StageState = 'done' | 'active' | 'pending' | 'attention';
type StagePulse = { id: 'delivery' | 'challenge' | 'merge'; label: string; state: StageState; stateText: string };

function buildTaskStages(items: Array<{ step: GroupChatRoundStep; status: StepStatus }>, roundState: GroupChatRoundState): StagePulse[] {
  const specs: Array<{ id: StagePulse['id']; label: string; match: (intent: GroupChatIntent) => boolean; emptyText: string }> = [
    { id: 'delivery', label: '分工交付', match: intent => intent === 'claim' || intent === 'report', emptyText: '待开始' },
    { id: 'challenge', label: '交叉把关', match: intent => intent === 'challenge', emptyText: '待把关' },
    { id: 'merge', label: '融合收口', match: intent => intent === 'propose_merge' || intent === 'summarize', emptyText: '待收敛' },
  ];
  const hasDelivery = items.some(item => specs[0]!.match(item.step.intent));
  const stages: StagePulse[] = [];
  for (const spec of specs) {
    const matched = items.filter(item => spec.match(item.step.intent));
    const include = matched.length > 0
      || (spec.id === 'challenge' && roundState === 'open' && hasDelivery)
      || (spec.id === 'merge' && roundState === 'open');
    if (!include) continue;
    if (!matched.length) {
      stages.push({ id: spec.id, label: spec.label, state: 'pending', stateText: spec.emptyText });
      continue;
    }
    if (matched.some(item => item.status.kind === 'running') || (matched.some(item => item.status.kind === 'completed') && matched.some(item => item.status.kind === 'queued'))) {
      stages.push({ id: spec.id, label: spec.label, state: 'active', stateText: '进行中' });
    } else if (matched.every(item => item.status.kind === 'completed')) {
      stages.push({ id: spec.id, label: spec.label, state: 'done', stateText: '已完成' });
    } else if (matched.some(item => item.status.kind === 'failed')) {
      stages.push({ id: spec.id, label: spec.label, state: 'attention', stateText: '失败' });
    } else if (matched.some(item => item.status.kind === 'stopped') && !matched.some(item => item.status.kind === 'queued')) {
      stages.push({ id: spec.id, label: spec.label, state: 'attention', stateText: '已停止' });
    } else {
      stages.push({ id: spec.id, label: spec.label, state: 'pending', stateText: '待开始' });
    }
  }
  return stages;
}

function StepStatusIcon({ kind }: { kind: StepStatusKind }) {
  switch (kind) {
    case 'completed': return <Check aria-hidden size={12} strokeWidth={2.4} />;
    case 'running': return <span className="task-step-dot" aria-hidden />;
    case 'failed': return <TriangleAlert aria-hidden size={12} strokeWidth={2.1} />;
    case 'stopped': return <Square aria-hidden size={10} strokeWidth={2.2} />;
    case 'queued': return <Circle aria-hidden size={11} strokeWidth={2} />;
  }
}

/** D179: restrained collaboration-plan pulse card rendered only for multi-step group-chat tasks (`mode === 'task'`). */
export function GroupChatPlanCard({ snapshot }: { snapshot: RunSnapshot }) {
  const round = snapshot.groupChat?.round;
  const steps = activeTaskSteps(snapshot);
  if (!round || !steps.length) return null;
  const rows = steps.map(step => ({
    step,
    status: stepStatusOf(snapshot, step),
    memberName: memberOf(snapshot, step.agentId)?.displayName ?? '成员',
  }));
  const stages = buildTaskStages(rows, round.state);
  return <section className="task-plan-card" aria-label="本轮协作分工">
    <div className="task-plan-head">
      <div className="task-plan-title">
        <Workflow aria-hidden size={15} />
        <b>协作分工</b>
        {round.topic && <span className="task-plan-topic">· {round.topic}</span>}
      </div>
      {stages.length > 0 && <ol className="task-plan-stages" aria-label="协作阶段进度">
        {stages.map((stage, index) => <Fragment key={stage.id}>
          {index > 0 && <li className="task-stage-sep" aria-hidden><ChevronRight size={12} /></li>}
          <li className={cx('task-stage', `is-${stage.state}`)} aria-current={stage.state === 'active' ? 'step' : undefined}>
            {stage.state === 'done' && <Check aria-hidden size={12} strokeWidth={2.4} />}
            {stage.state === 'active' && <span className="task-stage-dot" aria-hidden />}
            {stage.state === 'attention' && <TriangleAlert aria-hidden size={12} strokeWidth={2.1} />}
            <span className="task-stage-name">{stage.label}</span>
            {stage.state === 'active' || stage.state === 'attention'
              ? <span className="task-stage-state">{stage.stateText}</span>
              : <span className="sr-only">（{stage.stateText}）</span>}
          </li>
        </Fragment>)}
      </ol>}
    </div>
    <ol className="task-plan-steps" aria-label="成员分工清单">
      {rows.map(({ step, status, memberName }) => <li key={`${step.position}:${step.agentId}`} className={cx('task-step', `is-${status.kind}`)}>
        <span className={cx('task-step-status', `is-${status.kind}`)}>
          <StepStatusIcon kind={status.kind} />
          <span>{status.label}</span>
        </span>
        <span className="task-step-member">{memberName}</span>
        <Tag title="本轮群聊协作职责">{GROUP_CHAT_INTENT_LABELS[step.intent]}</Tag>
        {step.assignment && <span className="task-step-brief">{step.assignment}</span>}
      </li>)}
    </ol>
  </section>;
}
