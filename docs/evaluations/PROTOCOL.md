# AI Roundtable 受控量化评测协议（D194 · Ground-Truth Rubric）

> 本协议定义了 AI Roundtable 外置 CLI 评测基准（`pnpm eval`）的题库结构、反偏见计分方法、三组公平对照编排与安全付费门禁。全部设施位于 `scripts/eval/` 与 `docs/evaluations/`，对应用内 `src/**`、SQLite schema 与 IPC/Preload 保持 **0 侵入**（遵守 D190 / D194）。

---

## 1. 为什么采用 Ground-Truth Rubric（反 LLM-as-a-Judge 偏见）

多模型讨论天然倾向生成更长、措辞更工整的文本。如果直接用另一个大模型（LLM-as-a-Judge）做主观打分，往往会系统性偏爱长文本和“语气看似全面”的回复，也无法发现“多模型互相放大幻觉/过度挑刺”的误报代价。

因此本基准采用 **固定 24 题 + 客观缺陷清单 + 反事实陷阱 + 反例对照** 的设计：

| 类别（`category`） | 题号范围 | 题数 | 占比 | 客观核查机制 |
| --- | --- | --- | --- | --- |
| `code-audit`（代码审查） | `C01–C07` | 7 | 29.2% | 每题内埋 3–4 个客观隐蔽缺陷 + 1 个反事实安全陷阱 |
| `prd-audit`（PRD/架构核查） | `P01–P07` | 7 | 29.2% | 每题内埋 3–4 个客观算术/逻辑/状态互斥矛盾 + 1 个反事实正常设计陷阱 |
| `open-tradeoff`（开放权衡） | `T01–T06` | 6 | 25.0% | 每题 4 个固定结构化评估维度 + 预留人工复核槽位（`待人工评分`） |
| `simple-control`（简单对照反例） | `S01–S04` | 4 | 16.7% | 单答案纯函数/SQL/正则/状态码辨析，专项披露多模型成本放大代价 |
| **合计** | `24 题` | **24** | **100%** | **其中 14 题（58.3% ≥ 50%）具备严格 Ground-Truth 缺陷与误报清单** |

### 反长度偏见与防误伤机制
1. **二维 AND-of-OR 缺陷信号组**：每条 `groundTruthDefects` 至少包含 2 组技术信号（通常为「定位代码/文档实体」×「具体缺陷机制或后果」），**全部维度均命中**才计为客观检出，避免空泛套话或单一关键词碰瓷。
2. **句子级反事实安全陷阱（False Positive Trap）**：每道 Ground-Truth 题刻意包含 1 处「看似可疑但工程上完全安全/规范」的实现（例如已做长度检查的 `crypto.timingSafeEqual`、静态字典白名单 `ALLOWED_SORT`、`SQLite WAL + busy_timeout`、分单位 `INTEGER` 计费等）。仅当同一分句内同时命中「目标实体词」与「漏洞/缺陷/错误指控词」，且不包含「安全/合理/无需修改/不是漏洞」等豁免语义时，才计为一次误报。
3. **人工复核槽位**：所有开放题与简单对照题在 JSON 中均保留 `humanScore: null`，Markdown 报告中显式标注 `待人工评分`，自动计分器绝不冒充最终人工专家评审。

---

## 2. 公平三组同题对照编排

对同一道题、使用**完全相同的模型配置与相同的单次输出上限（`--max-output-tokens`，默认 `1536`）**，顺序运行以下三组基线：

1. **`single-direct`（单模型 1 次直出）**：1 次标准审查/作答请求，记录真实耗时与 Token。
2. **`single-critique`（单模型 2 步自检修订）**：第 1 步产出初稿；第 2 步将原题与初稿一同送回同一模型进行「独立自检批判与修订」。如实累加 2 次调用的延迟与 Token。
3. **`roundtable-blind`（复用真实 `RunService` 群聊并行盲答 + 追问定稿）**：
   - 使用仓库真实的 `Database(':memory:')`、`ProviderRegistry`、`createPublicMessagesBuilder()`、`RunService` 与 `HostService`；
   - 创建 3 位纯职能成员：`架构审视`、`工程与安全审计`、`综合定稿`；
   - **首轮**：启用 `blindMode: true` 并行盲答（互不可见、共享静态系统前缀）；
   - **二轮**：发送显式指令 `@综合定稿 请综合以上独立观点、交叉质疑分歧并给出最终结论` 完成交叉质疑与收口；
   - **账本直读**：直接从 SQLite `request_usage` 表汇总真实 `input_tokens`、`output_tokens`、`cache_hit_tokens` 与实际调度/轮次总调用次数。

---

## 3. 安全门禁与命令行用法

默认情况下 `pnpm eval` **绝对不会发起任何网络请求**（不传 `--mock` 且不传 `--paid-ok` 直接拒绝，退出码 `2`；二者同传也拒绝，退出码 `2`）。

### 3.1 离线 Mock 管线演练（0 网络、0 费用）
```bash
pnpm eval --mock --out docs/evaluations/mock-rehearsal-report
```
- 通过 `EvalMockProvider` + 离线 SSE Transport 驱动真实的 `CompatibleProvider`、`RunService` 与 `:memory:` SQLite；
- 可附加 `--cases C01,P01,S01`、`--category code-audit`、`--max-cases 4`、`--max-tokens 1500` 进行子集或预算熔断测试。

### 3.2 受控真实模型评测（仅在明确授权且设好预算后使用）
必须同时满足 4 项强制门禁才允许发出真实请求：
1. `--paid-ok`；
2. `--provider <id>` 必须是 `src/shared/serviceCatalog.ts` 内置 8 家服务之一（`deepseek` / `doubao` / `qwen` / `kimi` / `glm(zhipu)` / `ernie(baidu)` / `hunyuan` / `minimax`，严禁 OpenAI / Anthropic / Gemini）；
3. `--model <id>` 必填且符合该服务 `modelPattern`；
4. `--max-tokens <正整数>` 必填且每完成一组基线立即累加真实 Token，达到上限即优雅熔断并停止后续题目（报告标注 `stoppedReason: 'token_budget_reached'`）；
5. API Key **只能**通过环境变量 `AI_ROUNDTABLE_EVAL_API_KEY` 提供（严禁命令行 `--api-key`，绝不读取正式数据库或系统钥匙串，所有报告与日志均经过敏感脱敏）。

示例：
```bash
AI_ROUNDTABLE_EVAL_API_KEY="<你的Key>" \
  pnpm eval --paid-ok --provider deepseek --model deepseek-flash --max-tokens 120000 --out /tmp/deepseek-eval-v1
```

---

## 4. 诚实报告与反例披露规则

1. **严格模式声明**：Mock 报告顶部必须显式标注 `MOCK REHEARSAL · 仅验证评测管线与计分口径，不作为真实模型质量优势证据`；严禁把 Mock 数据引用为真实模型胜率结论。
2. **绝不伪造未知指标**：若服务未返回 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`（或两数之和不等于 `prompt_tokens`），缓存命中率一律记为 `null` 并渲染为 `未上报`，绝不伪造 `0%`；若部分请求未上报用量，如实标注 `usageCompleteness: 'partial'` 或 `'missing'`。
3. **失败计入统计**：真实调用超时、限流或返回非法响应均计入 `failureRate` 且质量得 0 分，不跳过失败样本刷高均值；仅预算熔断未执行的样本从同题三组对比分母中剥离并单独注明。
4. **单列反例专章**：报告第 3 节强制展示 `simple-control`（`S01–S04`）上单模型直出与多模型圆桌的覆盖率对比及 Token/延迟放大倍数，明确指出多模型协作**不划算且无必要**的简单任务边界。
