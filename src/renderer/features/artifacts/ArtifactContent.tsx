import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { actionStatusLabels, adrStatusLabels, priorityLabels, type ActionsContent, type AdrContent, type CodeContent, type MinutesContent, type PrdContent, type TypedArtifactContent } from '../../../shared/schemas/artifact';
import { Markdown } from '../timeline';

/**
 * R14: the structured, read-only view of a valid document. Everything a model wrote is untrusted text: long fields go
 * through the sanitized Markdown renderer, short ones are plain React text, and code is shown, never run or saved.
 */
type Reveal = (number: number) => void;

function Unknown({ what }: { what: string }) {
  return <span className="art-unknown" title={`讨论里没有明确${what}，模型按要求留作未知`}>未知</span>;
}
function Sources({ numbers, onReveal }: { numbers: number[] | null; onReveal?: Reveal }) {
  if (!numbers) return <span className="art-sources"><span className="muted">来源</span><Unknown what="出处" /></span>;
  return <span className="art-sources"><span className="muted">来源</span>
    {numbers.map(number => onReveal
      ? <button key={number} type="button" className="art-source" title={`回到时间线里的第 ${number} 条发言`} onClick={() => onReveal(number)}>第 {number} 条</button>
      : <span key={number} className="art-source">第 {number} 条</span>)}</span>;
}
function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return <section className="art-sec"><h3>{title}{count !== undefined && <span className="muted"> {count}</span>}</h3>{children}</section>;
}
const Bullets = ({ items, empty = '无' }: { items: string[]; empty?: string }) =>
  items.length ? <ul className="art-list">{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="muted small">{empty}</p>;

function Prd({ data, onReveal }: { data: PrdContent; onReveal?: Reveal }) {
  return <>
    <Section title="背景">{data.background ? <Markdown text={data.background} /> : <p><Unknown what="背景" /></p>}</Section>
    <Section title="目标"><Bullets items={data.goals} /></Section>
    <Section title="需求" count={data.requirements.length}>
      {data.requirements.map(item => <article key={item.id} className="art-card">
        <header><span className="art-id">{item.id}</span><b>{item.title}</b><span className={`tag${item.priority === 'must' ? ' is-accent' : ''}`}>{priorityLabels[item.priority]}</span></header>
        <Markdown text={item.description} />
        <p className="art-label">验收标准</p>
        <ul className="art-checks">{item.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
        <Sources numbers={item.sources} onReveal={onReveal} />
      </article>)}
    </Section>
    <Section title="不做的事"><Bullets items={data.nonGoals} /></Section>
    <Section title="待解决的问题"><Bullets items={data.openQuestions} /></Section>
  </>;
}

function Minutes({ data, onReveal }: { data: MinutesContent; onReveal?: Reveal }) {
  return <>
    <Section title="概要"><Markdown text={data.summary} /></Section>
    <Section title="参与者">{data.participants.length ? <p>{data.participants.join('、')}</p> : <p className="muted small">未记录</p>}</Section>
    <Section title="结论" count={data.conclusions.length}>
      <ul className="art-points">{data.conclusions.map((item, index) => <li key={index}><span>{item.text}</span><Sources numbers={item.sources} onReveal={onReveal} /></li>)}</ul></Section>
    <Section title="决策" count={data.decisions.length}>
      {data.decisions.length ? data.decisions.map((item, index) => <article key={index} className="art-card">
        <p className="art-strong">{item.text}</p>
        <dl className="art-facts"><dt>理由</dt><dd>{item.rationale ?? <Unknown what="理由" />}</dd><dt>决定人</dt><dd>{item.decidedBy ?? <Unknown what="是谁决定的" />}</dd></dl>
        <Sources numbers={item.sources} onReveal={onReveal} />
      </article>) : <p className="muted small">讨论里没有明确做出的决定。</p>}</Section>
    <Section title="遗留问题" count={data.openIssues.length}>
      {data.openIssues.length ? <ul className="art-points">{data.openIssues.map((item, index) => <li key={index}><span>{item.text}</span><Sources numbers={item.sources} onReveal={onReveal} /></li>)}</ul>
        : <p className="muted small">无</p>}</Section>
  </>;
}

function Actions({ data, onReveal }: { data: ActionsContent; onReveal?: Reveal }) {
  const unknownOwners = data.items.filter(item => item.owner === null).length;
  return <Section title="事项" count={data.items.length}>
    {unknownOwners > 0 && <p className="small muted">{unknownOwners} 项没有明确负责人，标为“未知”；需要的话请自己指派。</p>}
    <ol className="art-actions">{data.items.map(item => <li key={item.id} className="art-card">
      <header><span className="art-id">{item.id}</span><b>{item.task}</b><span className={`tag art-status is-${item.status}`}>{actionStatusLabels[item.status]}</span></header>
      <dl className="art-facts"><dt>负责人</dt><dd>{item.owner ?? <Unknown what="负责人" />}</dd><dt>截止时间</dt><dd>{item.due ?? <Unknown what="截止时间" />}</dd></dl>
      <Sources numbers={item.sources} onReveal={onReveal} />
    </li>)}</ol>
  </Section>;
}

/** A fence longer than any backtick run in the code, so model code can never close it and escape into Markdown. */
const fenced = (language: string | null, content: string) => {
  const marker = '`'.repeat(Math.max(3, ...[...content.matchAll(/`+/gu)].map(match => match[0].length + 1)));
  return `${marker}${language ?? ''}\n${content}\n${marker}`;
};
function Code({ data }: { data: CodeContent }) {
  return <>
    <p className="art-safe"><ShieldCheck aria-hidden size={16} />这些代码不会被执行。可以写入你选的文件夹，写之前会逐个文件列出差异，由你勾选。</p>
    <Section title="说明"><Markdown text={data.summary} /></Section>
    <Section title="文件" count={data.files.length}>
      {data.files.map(file => <article key={file.path} className="art-file">
        <header><code className="art-path">{file.path}</code><span className="muted small">{file.language ?? '语言未知'} · {file.content.split('\n').length} 行</span></header>
        {file.description && <p className="small">{file.description}</p>}
        <Markdown text={fenced(file.language, file.content)} />
      </article>)}
    </Section>
    {data.notes.length > 0 && <Section title="备注"><Bullets items={data.notes} /></Section>}
  </>;
}

function Adr({ data, onReveal }: { data: AdrContent; onReveal?: Reveal }) {
  const chosenOption = data.decision.chosenOptionId
    ? data.options.find(option => option.id === data.decision.chosenOptionId)
    : undefined;
  return <>
    <div className="adr-status-bar">
      <span className={`adr-status is-${data.status}`}>
        <span className="adr-status-dot" aria-hidden />
        {adrStatusLabels[data.status]}
      </span>
      <span className="muted small">共 {data.options.length} 个候选方案</span>
    </div>

    <Section title="决策背景">
      <Markdown text={data.context} />
    </Section>

    <Section title="最终决策">
      <article className="art-card adr-decision-card">
        <header className="adr-decision-head">
          {data.decision.chosenOptionId ? (
            <span className="adr-chosen-banner">
              采纳方案 <span className="art-id">{data.decision.chosenOptionId}</span>
              {chosenOption ? ` · ${chosenOption.name}` : ''}
            </span>
          ) : (
            <span className="adr-chosen-banner is-unselected">
              采纳方案 <Unknown what="采纳方案" />
            </span>
          )}
        </header>
        <div className="adr-decision-statement">
          <Markdown text={data.decision.statement} />
        </div>
        <div className="adr-decision-rationale">
          <p className="art-label">拍板理由</p>
          <Markdown text={data.decision.rationale} />
        </div>
        <dl className="art-facts">
          <dt>决定人</dt>
          <dd>{data.decision.decidedBy ?? <Unknown what="决定人" />}</dd>
        </dl>
        <Sources numbers={data.decision.sources} onReveal={onReveal} />
      </article>
    </Section>

    <Section title="候选方案" count={data.options.length}>
      {data.options.map(option => {
        const isChosen = data.decision.chosenOptionId === option.id;
        return (
          <article key={option.id} className={`art-card adr-option${isChosen ? ' is-chosen' : ''}`}>
            <header>
              <span className="art-id">{option.id}</span>
              <b>{option.name}</b>
              {isChosen && <span className="tag adr-chosen-tag">已采纳</span>}
            </header>
            <Markdown text={option.summary} />
            <div className="adr-supporters">
              <span className="art-label">支持方</span>
              {option.supporters.length > 0 ? (
                <div className="adr-supporter-list">
                  {option.supporters.map((supporter, index) => (
                    <span key={`${supporter}-${index}`} className="tag">{supporter}</span>
                  ))}
                </div>
              ) : (
                <span className="muted small">未记录</span>
              )}
            </div>
            <div className="adr-pros-cons">
              <div className="adr-side is-pros">
                <p className="art-label">优点</p>
                <Bullets items={option.pros} />
              </div>
              <div className="adr-side is-cons">
                <p className="art-label">缺点与风险</p>
                <Bullets items={option.cons} />
              </div>
            </div>
            <Sources numbers={option.sources} onReveal={onReveal} />
          </article>
        );
      })}
    </Section>

    <Section title="影响与后果">
      <div className="adr-consequences">
        <div className="adr-consequence is-positive">
          <p className="art-label">正向影响</p>
          <Bullets items={data.consequences.positive} />
        </div>
        <div className="adr-consequence is-negative">
          <p className="art-label">代价与风险</p>
          <Bullets items={data.consequences.negative} />
        </div>
        <div className="adr-consequence is-revisit">
          <p className="art-label">复核与回滚条件</p>
          <Bullets items={data.consequences.revisitConditions} />
        </div>
      </div>
    </Section>
  </>;
}

export function ArtifactContentView({ content, onReveal }: { content: TypedArtifactContent; onReveal?: Reveal }) {
  return <div className="art-doc">
    <h2 className="art-title">{content.data.title}</h2>
    {content.kind === 'prd' ? <Prd data={content.data} onReveal={onReveal} />
      : content.kind === 'minutes' ? <Minutes data={content.data} onReveal={onReveal} />
        : content.kind === 'actions' ? <Actions data={content.data} onReveal={onReveal} />
          : content.kind === 'adr' ? <Adr data={content.data} onReveal={onReveal} /> : <Code data={content.data} />}
  </div>;
}
