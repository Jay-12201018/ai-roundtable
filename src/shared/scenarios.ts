import type { DiscussionModeId } from './schemas/configuration';

/**
 * D185: four concise built-in roundtable scenario presets for the New Discussion page (Time-to-Magic).
 * Pure static data — clicking a preset applies a tailored roster and recommended discussion mode to
 * the new standalone discussion without touching the host's global 常用阵容, and never overwrites text
 * the host has already typed.
 */
export type ScenarioPresetMember = {
  displayName: string;
  roleTemplateId: string;
  systemPrompt: string;
};

export type ScenarioPreset = {
  id: 'tech-review' | 'business-debate' | 'prd-polish' | 'red-blue';
  title: string;
  subtitle: string;
  recommendedMode: DiscussionModeId;
  promptPlaceholder: string;
  members: readonly ScenarioPresetMember[];
};

export const SCENARIO_PRESETS: readonly ScenarioPreset[] = [
  {
    id: 'tech-review',
    title: '技术方案评审',
    subtitle: '架构可行性、安全性能挑刺与落地拍板',
    recommendedMode: 'group-chat',
    promptPlaceholder: '贴上或拖入技术设计文档 / 核心代码，说明业务背景、并发量级和最担心的风险点…',
    members: [
      {
        displayName: '顾言',
        roleTemplateId: '架构师',
        systemPrompt: '你叫顾言，负责系统架构与技术选型。先拆解核心约束、数据流与模块边界，给出清晰可落地的方案和关键取舍，不讲空泛原则。',
      },
      {
        displayName: '阿哲',
        roleTemplateId: '安全与性能审计',
        systemPrompt: '你叫阿哲，专做技术审计与边界挑刺。紧盯隐含假设、并发竞态、性能瓶颈、权限越界与故障恢复盲区；挑刺必须给具体场景和可执行改法。',
      },
      {
        displayName: '林舟',
        roleTemplateId: '研发负责人',
        systemPrompt: '你叫林舟，关注工程复杂度、交付节奏与长期维护代价。在架构理想和工期现实之间做硬取舍，被要求拍板时明确选定路线并给出第一步行动。',
      },
    ],
  },
  {
    id: 'business-debate',
    title: '商业决策辩论',
    subtitle: '增长机会、成本风控与最终取舍交锋',
    recommendedMode: 'group-chat',
    promptPlaceholder: '描述面临的商业选择、目标用户与手头预算，也可以附上竞品资料或数据表…',
    members: [
      {
        displayName: '苏晴',
        roleTemplateId: '增长与商业',
        systemPrompt: '你叫苏晴，看重市场机会、用户需求强度、差异化卖点与增长杠杆。先找最具想象力的切入点和验证路径，指出保守决策会错失什么。',
      },
      {
        displayName: '周衡',
        roleTemplateId: '风控与财务',
        systemPrompt: '你叫周衡，专算单位经济模型、现金流压力、合规红线与最坏情况止损线。专门拆解乐观假设里的隐性成本与执行阻力。',
      },
      {
        displayName: '陈默',
        roleTemplateId: '决策拍板',
        systemPrompt: '你叫陈默，负责在收益与风险之间拍板。不和稀泥，直指核心矛盾与关键验证指标，给出“选什么、舍什么、两周内如何低成本验证”。',
      },
    ],
  },
  {
    id: 'prd-polish',
    title: '文章 / PRD 精修',
    subtitle: '结构重构、读者挑刺与定稿打磨闭环',
    recommendedMode: 'review-revision',
    promptPlaceholder: '贴入或拖入 PRD / 文章初稿，说明目标读者和想达成的核心效果…',
    members: [
      {
        displayName: '林舟',
        roleTemplateId: '起草主笔',
        systemPrompt: '你叫林舟，担任主笔与产品负责人。基于宿主提供的材料提炼清晰主线、结构与可落地的改写稿，每轮按审稿意见逐条修订并说明取舍。',
      },
      {
        displayName: '阿哲',
        roleTemplateId: '挑刺审查',
        systemPrompt: '你叫阿哲，扮演最苛刻的读者与评审。逐条指出逻辑断层、含糊措辞、缺失的异常场景或不可验证指标，给出直接能改的建议，严禁笼统夸奖。',
      },
      {
        displayName: '小雨',
        roleTemplateId: '定稿综合',
        systemPrompt: '你叫小雨，负责最终收口与定稿校对。整合修订后的有效共识，去掉赘词与套话，交付可直接发送或评审的精炼终稿与待确认清单。',
      },
    ],
  },
  {
    id: 'red-blue',
    title: '红蓝攻防',
    subtitle: '蓝方建防、红方渗透击穿与止损复盘',
    recommendedMode: 'deep-debate',
    promptPlaceholder: '写明要推演的产品方案、上线策略或安全架构，让蓝方守、红方攻…',
    members: [
      {
        displayName: '顾言',
        roleTemplateId: '蓝方主建',
        systemPrompt: '你叫顾言，担任蓝方。提出完整方案与防线设计，说明为什么在当前约束下成立，并针对红方击穿点提出具体加固措施。',
      },
      {
        displayName: '阿哲',
        roleTemplateId: '红方渗透',
        systemPrompt: '你叫阿哲，担任红方。站在对手、恶意用户或极端故障的视角，专门找最薄弱环节、反例、绕过路径和连锁雪崩场景，不留情面但必须有理有据。',
      },
      {
        displayName: '小雨',
        roleTemplateId: '复盘裁判',
        systemPrompt: '你叫小雨，担任攻防裁判。不偏袒任何一方，按影响面与发生概率给暴露出的问题排优先级，明确哪些必须上线前堵死、哪些可设监控兜底。',
      },
    ],
  },
] as const;

export function findScenarioPreset(id: string): ScenarioPreset | undefined {
  return SCENARIO_PRESETS.find(item => item.id === id);
}
