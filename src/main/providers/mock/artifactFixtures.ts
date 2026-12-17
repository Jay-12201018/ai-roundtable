import type { ArtifactKind } from '../../../shared/schemas/artifact';

/**
 * R14: the toy model's artifact output (agentRole `artifact:<kind>`): a fixed, schema-valid document citing message 1,
 * with unknown owners and dates left null. It shows the flow only; it is never a real model's work.
 */
const documents: Record<ArtifactKind, unknown> = {
  prd: { title: 'Mock 需求文档', background: null, goals: ['演示需求文档的结构'],
    requirements: [{ id: 'R1', title: '整理讨论结论', description: 'Mock：把讨论中的方案整理成可以验收的需求。', priority: 'must', acceptanceCriteria: ['每条需求都有验收标准'], sources: [1] }],
    nonGoals: [], openQuestions: ['验证标准的具体数值'] },
  minutes: { title: 'Mock 会议纪要', summary: 'Mock：起草、审查和综合依次发言。', participants: [],
    conclusions: [{ text: 'Mock：形成了初步方案。', sources: [1] }], decisions: [], openIssues: [{ text: '验证标准的具体数值', sources: null }] },
  actions: { title: 'Mock 行动清单', items: [{ id: 'A1', task: 'Mock：补充验证标准', owner: null, due: null, status: 'todo', sources: [1] }] },
  code: { title: 'Mock 代码候选', summary: 'Mock：一个演示用的函数。',
    files: [{ path: 'src/mock/hello.ts', language: 'typescript', description: null, content: "export function hello(name: string): string {\n  return `你好，${name}`;\n}\n" }], notes: [] },
  adr: {
    title: 'Mock 架构决策记录',
    status: 'accepted',
    context: 'Mock：围绕多视角讨论中的核心方案权衡与最终拍板依据进行记录。',
    options: [
      { id: 'O1', name: '渐进式落地方案', summary: 'Mock：先验证关键路径再逐步扩展。', pros: ['风险可控'], cons: ['前期收益较缓'], supporters: ['产品'], sources: [1] },
      { id: 'O2', name: '一次性全量重构', summary: 'Mock：直接切换至目标架构。', pros: ['一步到位'], cons: ['回归面较大'], supporters: ['工程'], sources: [1] },
    ],
    decision: { chosenOptionId: 'O1', statement: 'Mock：采纳渐进式落地方案并设定验收门槛。', rationale: 'Mock：兼顾交付稳定性与可回滚能力。', decidedBy: null, sources: [1] },
    consequences: { positive: ['降低上线回滚风险'], negative: ['需要短期维护过渡接口'], revisitConditions: ['首期验证指标未达标时重新评估 O2'] },
  },
};

export function mockArtifactText(role: string): string | undefined {
  const kind = /^artifact:(prd|minutes|actions|code|adr)$/u.exec(role)?.[1] as ArtifactKind | undefined;
  return kind ? JSON.stringify(documents[kind], null, 2) : undefined;
}
