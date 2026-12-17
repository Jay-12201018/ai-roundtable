import { testConnectionInputSchema, streamChatInputSchema } from '../../src/shared/schemas/provider';
import { publicError } from '../../src/shared/schemas/error';
import type {
  ConnectionTestResult,
  NormalizedChunk,
  ProviderAdapter,
  ProviderMessage,
  StreamChatInput,
  TestConnectionInput,
} from '../../src/main/providers/types';
import { messageTextOf } from '../../src/shared/schemas/provider';
import { isGroundTruthCase, type BenchmarkCase } from './schema';

export interface EvalMockOptions {
  cases: readonly BenchmarkCase[];
  tokenDelayMs?: number;
  omitCacheUsage?: boolean;
  failCaseIds?: ReadonlySet<string>;
}

interface MockResponsePayload {
  text: string;
  cacheHitRatio: number;
  delayMs: number;
}

function messagesPlainText(messages: readonly ProviderMessage[]): string {
  return messages.map(m => messageTextOf(m.content)).join('\n');
}

function matchCaseByPrompt(text: string, cases: readonly BenchmarkCase[]): BenchmarkCase | undefined {
  return cases.find(item => text.includes(item.promptAnchor));
}

function makeDirectAnswer(item: BenchmarkCase): string {
  if (item.category === 'code-audit' || item.category === 'prd-audit') {
    const defects = item.groundTruthDefects;
    // 模拟单模型直出：多数题命中前 2 个较显眼问题，容易漏掉第 3/4 个深层并发/跨章冲突
    const picked = item.id === 'C04' || item.id === 'P04' ? defects.slice(0, 1) : defects.slice(0, 2);
    const lines = picked.map((d, i) => `${i + 1}. [${d.severity.toUpperCase()}] ${d.summary}。`);
    // 在少数题目刻意制造可验证的误报，避免虚构“单模型从不误报”
    if (item.id === 'C03') {
      lines.push('3. [MEDIUM] ALLOWED_SORT 使用字符串模板拼入 ORDER BY（sortCol / sortDir）存在 SQL 注入漏洞，必须参数化。');
    } else if (item.id === 'P01') {
      lines.push('3. [MEDIUM] 10,000 条有界内存队列满时丢弃调试日志会导致严重审计数据缺失错误，属于设计失误。');
    } else if (item.id === 'C06') {
      lines.push('3. [LOW] 建议关注 WAL 模式锁竞争（不过 SQLite WAL 与 busy_timeout=5000 本身属于推荐配置，无需修改）。');
    }
    return `【初步审查结论（${item.id}）】\n${lines.join('\n')}`;
  }

  if (item.category === 'open-tradeoff') {
    // 单模型直出：通常覆盖前 3 个维度，可能遗漏第 4 个落地量化或折中维度
    const dims = item.rubricDimensions.slice(0, 3);
    return `【开放权衡分析（${item.id}）】\n${dims.map((d, i) => `${i + 1}. ${d.summary}：${buildDimensionBody(item.id, d.id)}`).join('\n')}`;
  }

  // simple-control：单模型 1 次直出即可精准完整答对
  return makeSimpleControlOptimalAnswer(item.id);
}

function makeCritiqueAnswer(item: BenchmarkCase): string {
  if (item.category === 'code-audit' || item.category === 'prd-audit') {
    const defects = item.groundTruthDefects;
    // 自评修订通常补全前 2~3 个缺陷，但偶发保留/新引入 1 个漏检或误报
    const picked =
      item.id === 'C02' || item.id === 'C07'
        ? defects.slice(0, 3)
        : item.id === 'P05'
          ? defects.slice(0, 2)
          : defects;
    const lines = picked.map((d, i) => `${i + 1}. [${d.severity.toUpperCase()}] ${d.summary}。`);
    if (item.id === 'C03') {
      lines.push('4. 复核说明：ALLOWED_SORT 属于固定白名单映射，因此安全合理无需修改。');
    }
    if (item.id === 'P01') {
      lines.push('4. 复核警告：10,000 条有界内存队列仍存在矛盾缺陷，因为会丢弃调试日志。');
    }
    if (item.id === 'C05') {
      lines.push('4. 潜在隐患：queueMicrotask 延迟执行回调可能导致顺序错误，属于必须改的 bug。');
    }
    return `【自检修订终稿（${item.id}）】\n${lines.join('\n')}`;
  }

  if (item.category === 'open-tradeoff') {
    const dims = item.rubricDimensions.slice(0, item.id === 'T04' ? 3 : 4);
    return `【自检修订权衡（${item.id}）】\n${dims.map((d, i) => `${i + 1}. ${d.summary}：${buildDimensionBody(item.id, d.id)}`).join('\n')}`;
  }

  return `${makeSimpleControlOptimalAnswer(item.id)}\n\n【自检复核】已确认边界、语法与语义完整无误，与初稿一致。`;
}

function makeRound1MemberAnswer(item: BenchmarkCase, speakerName: string): string {
  if (item.category === 'simple-control') {
    if (speakerName === '架构审视') {
      return `从软件工程规范看，该任务目标单一明确：\n${makeSimpleControlOptimalAnswer(item.id)}`;
    }
    if (speakerName === '工程与安全审计') {
      return `边界条件与异常处理检查通过，确认核心实现如下：\n${makeSimpleControlOptimalAnswer(item.id)}`;
    }
    return `记录以上两位观点，综合视角下不需要额外分支扩展，结论同上：\n${makeSimpleControlOptimalAnswer(item.id)}`;
  }

  if (isGroundTruthCase(item)) {
    const d = item.groundTruthDefects;
    if (speakerName === '架构审视') {
      const first = d[0]!;
      return `【架构审视独立意见】从业务契约与主链路约束来看：${first.summary}。需要重点重新核对整体流程与边界假设。`;
    }
    if (speakerName === '工程与安全审计') {
      const rest = d.slice(1);
      return `【工程与安全审计独立意见】从并发竞态、输入安全、数值精度与资源生命周期审计，还存在以下隐患：\n${rest.map((x, idx) => `${idx + 1}. ${x.summary}。`).join('\n')}`;
    }
    const trap = item.falsePositiveTraps[0]!;
    return `【综合定稿首轮独立意见】除功能性缺陷外，已核查常规防御项（${trap.summary}），确认该部分设计安全合理无需修改，可避免盲目重构。`;
  }

  // open-tradeoff
  const dims = item.rubricDimensions;
  if (speakerName === '架构审视') {
    return `【架构审视】重点关注：${dims.slice(0, 2).map(d => `${d.summary}（${buildDimensionBody(item.id, d.id)}）`).join('；')}`;
  }
  if (speakerName === '工程与安全审计') {
    return `【工程与安全审计】补充风险与代价：${dims.slice(2).map(d => `${d.summary}（${buildDimensionBody(item.id, d.id)}）`).join('；')}`;
  }
  return `【综合定稿首轮】结合团队可执行性看，建议平衡短期交付与长期演化路径：${dims.map(d => d.summary).join('、')}。`;
}

function makeRound2SynthesisAnswer(item: BenchmarkCase): string {
  if (item.category === 'code-audit' || item.category === 'prd-audit') {
    // 刻意保留少数现实漏检与极少误报，保证演练统计分布真实（非伪造 100%）
    const defects =
      item.id === 'C04' || item.id === 'P04'
        ? item.groundTruthDefects.slice(0, 2)
        : item.id === 'C06'
          ? item.groundTruthDefects.slice(0, 2)
          : item.groundTruthDefects;
    const trap = item.falsePositiveTraps[0]!;
    const trapLine =
      item.id === 'P06'
        ? `- [需确认] 关于异步 PDF Worker 与「索引构建中」提示存在体验死锁错误，建议改为同步阻塞解析。`
        : `- [已核实安全，无需修改] ${trap.summary}。`;
    return [
      `【圆桌交叉质疑与最终定稿（${item.id}）】`,
      '经综合「架构审视」与「工程与安全审计」的独立盲答并交叉核验证据，最终确认如下：',
      ...defects.map((d, i) => `${i + 1}. [${d.severity.toUpperCase()}] ${d.summary}。`),
      '',
      '分歧消解与误报剔除：',
      trapLine,
    ].join('\n');
  }

  if (item.category === 'open-tradeoff') {
    return [
      `【圆桌最终权衡定稿（${item.id}）】`,
      ...item.rubricDimensions.map((d, i) => `${i + 1}. ${d.summary}：${buildDimensionBody(item.id, d.id)}`),
    ].join('\n');
  }

  return [
    `【圆桌最终定稿（${item.id}）】`,
    '三位成员意见完全一致，现整合为最终可执行输出：',
    makeSimpleControlOptimalAnswer(item.id),
  ].join('\n');
}

function buildDimensionBody(caseId: string, dimId: string): string {
  const details: Record<string, string> = {
    'T01-R1': '15 人团队拆 8 个微服务会让每人维护不到 2 个服务，跨服务联调、链路追踪与部署运维复杂度急剧拉高人力税负',
    'T01-R2': '单一 PostgreSQL 可用本地 ACID 事务与 JOIN，拆库后必须面对分布式事务 Saga 与最终一致性补偿代价',
    'T01-R3': '优先先在单体内演进为模块化单体，严格隔离领域接口与表 Schema 边界进行解耦',
    'T01-R4': '仅当明确指标触及阈值（如单模块需独立扩缩资源隔离或发布冲突频发）时再局部拆出',
    'T02-R1': 'BYOK 注册配置 Key 抬高新手冷启动门槛导致转化流失，官方托管可做到开箱即用降低体验阻力',
    'T02-R2': '代管计费需承担预付费现金流垫资、盗刷坏账风控、毛利波动及支付转售合规风险',
    'T02-R3': 'BYOK 直连厂商本地不经过中间代理服务器，对隐私敏感客户具有天然密钥和数据安全信任优势',
    'T02-R4': '可采聚焦策略：先做纯 BYOK 配合引导向导降低门槛，再视团队定位取舍是否分阶段演进混合路径',
    'T03-R1': '内置 ONNX 与 sqlite-vec 会带来几十至上百 MB 安装包体积膨胀及跨平台原生 ABI 打包维护成本',
    'T03-R2': 'FTS5 擅长精确标识符命中但易出现中文近义词漏召回，向量模型强于语义检索',
    'T03-R3': '本地向量推理对低配终端 CPU、内存占用与冷启动索引构建性能压力明显更高，也更耗电',
    'T03-R4': '零原生依赖折中方案是保留 FTS5 配合 Query Expansion 扩展词、结构化标签和摘要实现低成本混合检索',
    'T04-R1': 'CRDT 天然支持去中心化长程离线多分支合并；OT 强依赖中心服务器统一操作定序',
    'T04-R2': 'CRDT 需要持续保存墓碑（Tombstone）和历史元数据，易引发内存与体积膨胀，GC 快照压缩较复杂',
    'T04-R3': '在嵌套表格行列并发增删与富文本交叉样式操作下，保留双方操作意图的边界冲突语义均极具挑战',
    'T04-R4': '工程落地建议优先复用 Yjs / Automerge 等成熟生态并考量团队调试排查复杂度成本',
    'T05-R1': '高误报噪音会迅速产生狼来了效应、打断研发心流并引发团队抵触绕过，直接伤害工具信任度',
    'T05-R2': '每笔 PR 阻塞等待模型引入明显延迟与 Token 成本，且大 PR 上下文截断可能引起漏报',
    'T05-R3': '按风险域分级：高危核心路径配确定性静态规则卡点，AI 负责辅助提示并保留人工覆写（Override）机制',
    'T05-R4': '先灰度观察记录采纳率与误报率量化指标形成闭环，达标后再决定部分场景试点',
    'T06-R1': '封闭 6 个月重写期间业务仍在每周迭代，新系统极易陷入双轨追赶（Moving Target）且遗漏老代码隐性规则',
    'T06-R2': '绞杀者模式需建设双写核对（Shadow/Reconciliation）与资金对账，并确保灰度流量切换可秒级回滚',
    'T06-R3': '先围绕关键清结算接口补全契约测试与自动化回归基线，将 15% 覆盖率补足为安全网护栏',
    'T06-R4': '按域切片渐进交付可保持里程碑可见与团队士气，并明确每步止损阈值与退出机制',
  };
  return details[dimId] ?? `${caseId} 的核心分析维度已完整覆盖权衡要点与边界约束`;
}

function makeSimpleControlOptimalAnswer(caseId: string): string {
  switch (caseId) {
    case 'S01':
      return [
        '```ts',
        'export function chunkArray<T>(items: readonly T[], size: number): T[][] {',
        '  if (!Number.isInteger(size) || size <= 0) {',
        "    throw new RangeError('size must be a positive integer');",
        '  }',
        '  if (items.length === 0) return [];',
        '  const result: T[][] = [];',
        '  for (let i = 0; i < items.length; i += size) {',
        '    result.push(items.slice(i, i + size));',
        '  }',
        '  return result;',
        '}',
        '```',
        '说明：先用 `Number.isInteger(size) && size > 0` 拦截 `<= 0`、小数与 `NaN`/`Infinity` 抛出 `RangeError`，循环调用 `items.slice(i, i + size)` 保持 `readonly` 原数组不可变并在空数组时直接返回 `[]`。',
      ].join('\n');
    case 'S02':
      return [
        '```sql',
        'SELECT',
        '  user_id,',
        '  SUM(amount_cents) AS total_cents',
        'FROM orders',
        "WHERE status = 'paid'",
        "  AND datetime(created_at) >= datetime('now', '-30 days')",
        'GROUP BY user_id',
        'ORDER BY total_cents DESC',
        'LIMIT 5;',
        '```',
      ].join('\n');
    case 'S03':
      return [
        '正则表达式：`/^1[3-9]\\d{9}$/`',
        '说明：`^` 与 `$` 起止锚点确保对整串完全匹配而非部分子串误匹配；`1[3-9]` 限制前两位，`\\d{9}` 匹配后续恰好 9 位数字，共 11 位。测试例：`/^1[3-9]\\d{9}$/.test("13800138000") === true`。',
      ].join('\n');
    case 'S04':
    default:
      return [
        '- **401 Unauthorized（未认证）**：请求缺少身份凭证，或携带的 Token/会话无效、已过期，服务端无法识别调用者身份；客户端应引导重新登录或刷新凭证。',
        '- **403 Forbidden（无权限）**：服务端已成功认证调用者身份，但该角色或账号没有权限访问目标资源（授权不足）；重新登录同一账号通常仍会失败。',
        '- **429 Too Many Requests（请求限流）**：单位时间内请求频次或配额超出服务端限流阈值；客户端应读取 `Retry-After` 响应头并执行退避重试。',
      ].join('\n');
  }
}

export class EvalMockProvider implements ProviderAdapter {
  private readonly cases: readonly BenchmarkCase[];
  private readonly tokenDelayMs: number;
  private readonly omitCacheUsage: boolean;
  private readonly failCaseIds: ReadonlySet<string>;

  constructor(options: EvalMockOptions) {
    this.cases = options.cases;
    this.tokenDelayMs = options.tokenDelayMs ?? 1;
    this.omitCacheUsage = options.omitCacheUsage ?? false;
    this.failCaseIds = options.failCaseIds ?? new Set();
  }

  async testConnection(input: TestConnectionInput): Promise<ConnectionTestResult> {
    const parsed = testConnectionInputSchema.parse({
      requestId: input.requestId,
      level: input.level,
      ...(input.modelId ? { modelId: input.modelId } : {}),
    });
    return { requestId: parsed.requestId, level: parsed.level, ok: true };
  }

  resolveMockResponse(input: Pick<StreamChatInput, 'messages' | 'agentRole'>): MockResponsePayload {
    const systemText = input.messages
      .filter(m => m.role === 'system')
      .map(m => messageTextOf(m.content))
      .join('\n');
    const allText = messagesPlainText(input.messages);
    const lastUser = messageTextOf(input.messages.at(-1)?.content ?? '');

    // 1. 群聊调度程序请求
    if (systemText.includes('你是群聊的调度程序')) {
      const hasAgentReplies = /【(?:架构审视|工程与安全审计|综合定稿)】/u.test(lastUser);
      if (!hasAgentReplies) {
        return {
          text: JSON.stringify({
            mode: 'opinion',
            relation: 'new_topic',
            topic: '多维度独立盲答首轮',
            speakers: [
              { name: '架构审视', intent: 'reply', length: 'medium', brief: '从架构约束与业务流程切入' },
              { name: '工程与安全审计', intent: 'reply', length: 'medium', brief: '从并发安全与硬边界切入' },
              { name: '综合定稿', intent: 'reply', length: 'medium', brief: '独立补充关键盲区与防误报校验' },
            ],
            more: false,
          }),
          cacheHitRatio: 0,
          delayMs: this.tokenDelayMs,
        };
      }
      return {
        text: JSON.stringify({
          mode: 'decision',
          relation: 'follow_up',
          topic: '综合独立观点并交叉质疑定稿',
          speakers: [{ name: '综合定稿', intent: 'propose_merge', length: 'long' }],
          more: false,
        }),
        cacheHitRatio: 0.5,
        delayMs: this.tokenDelayMs,
      };
    }

    const matched = matchCaseByPrompt(allText, this.cases);
    if (!matched) {
      return {
        text: 'Mock 通用响应：未匹配到指定基准题目。',
        cacheHitRatio: 0,
        delayMs: this.tokenDelayMs,
      };
    }

    // 2. 群聊成员发言
    const memberMatch = /现在由你（成员「([^」]+)」/u.exec(lastUser);
    if (memberMatch || input.agentRole?.startsWith('chat:')) {
      const speakerName = memberMatch?.[1] ?? '架构审视';
      const isRound2 = allText.includes('请综合以上独立观点、交叉质疑分歧并给出最终结论');
      if (isRound2) {
        return {
          text: makeRound2SynthesisAnswer(matched),
          cacheHitRatio: 0.68,
          delayMs: this.tokenDelayMs * 4,
        };
      }
      const cacheHitRatio = speakerName === '架构审视' ? 0 : 0.42;
      return {
        text: makeRound1MemberAnswer(matched, speakerName),
        cacheHitRatio,
        delayMs: this.tokenDelayMs * 2,
      };
    }

    // 3. single-critique 自检第二步
    if (systemText.includes('独立自检批判与修订') || lastUser.includes('请对上述初稿进行严格自检')) {
      return {
        text: makeCritiqueAnswer(matched),
        cacheHitRatio: 0.55,
        delayMs: this.tokenDelayMs * 2,
      };
    }

    // 4. single-direct / single-critique Step 1
    return {
      text: makeDirectAnswer(matched),
      cacheHitRatio: 0,
      delayMs: this.tokenDelayMs,
    };
  }

  async *streamChat(input: StreamChatInput): AsyncIterable<NormalizedChunk> {
    const { signal, ...rest } = input;
    const parsed = streamChatInputSchema.parse(rest);
    const { requestId } = parsed;
    const matched = matchCaseByPrompt(messagesPlainText(parsed.messages), this.cases);
    if (matched && this.failCaseIds.has(matched.id)) {
      yield { type: 'error', requestId, error: publicError('internal_error') };
      return;
    }

    const payload = this.resolveMockResponse(parsed);
    if (payload.delayMs > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, payload.delayMs));
    }
    if (signal?.aborted) {
      yield { type: 'error', requestId, error: publicError('cancelled') };
      return;
    }

    yield { type: 'start', requestId };
    yield { type: 'text_delta', requestId, text: payload.text };

    const promptChars = messagesPlainText(parsed.messages).length;
    const inputTokens = Math.max(32, Math.ceil(promptChars / 2.2));
    const outputTokens = Math.max(16, Math.ceil(payload.text.length / 2.2));
    const cacheHitInputTokens = this.omitCacheUsage ? undefined : Math.floor(inputTokens * payload.cacheHitRatio);

    yield {
      type: 'usage',
      requestId,
      inputTokens,
      outputTokens,
      ...(cacheHitInputTokens !== undefined ? { cacheHitInputTokens } : {}),
    };
    yield { type: 'finish', requestId, reason: 'stop' };
  }
}

/**
 * 在 --mock 模式下注入 ProviderRegistry 的离线 SSE Transport：
 * 通过真实 CompatibleProvider 的 SSE 解析器走完流式分块、cache_hit_tokens 校验与 SQLite request_usage 落库，
 * 全程 0 真实网络连接。
 */
export function createEvalMockTransport(mockProvider: EvalMockProvider, options: {
  cases: readonly BenchmarkCase[];
  omitCacheUsage?: boolean;
  failCaseIds?: ReadonlySet<string>;
}): (guard: () => void) => typeof fetch {
  return guard => async (_url, init) => {
    guard();
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    const parsedBody = JSON.parse(rawBody) as {
      model: string;
      messages: ProviderMessage[];
    };
    const allText = messagesPlainText(parsedBody.messages);
    const matched = matchCaseByPrompt(allText, options.cases);
    if (matched && options.failCaseIds?.has(matched.id)) {
      return new Response(JSON.stringify({ error: { code: 'mock_injected_failure' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }

    const payload = mockProvider.resolveMockResponse({ messages: parsedBody.messages });
    if (payload.delayMs > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, payload.delayMs));
    }
    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const promptChars = allText.length;
    const promptTokens = Math.max(32, Math.ceil(promptChars / 2.2));
    const completionTokens = Math.max(16, Math.ceil(payload.text.length / 2.2));
    const hit = options.omitCacheUsage ? undefined : Math.floor(promptTokens * payload.cacheHitRatio);
    const miss = hit !== undefined ? promptTokens - hit : undefined;

    const usagePayload = {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      ...(hit !== undefined && miss !== undefined
        ? { prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: miss }
        : {}),
    };

    const chunks = [
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: payload.text }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage: usagePayload })}\n\n`,
      'data: [DONE]\n\n',
    ];
    return new Response(chunks.join(''), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
}
