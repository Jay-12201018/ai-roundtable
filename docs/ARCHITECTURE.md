# AI 圆桌（AI Roundtable）工程架构说明

> 本文面向贡献者与技术评审者，一页说清 AI Roundtable（`v1.2.0`）的进程边界、Facade 模块化分层、多 Agent 协作调度、Prompt Cache 上下文管道与透视机制、SQLite `v26` 持久化安全模型、ADR 决策产物及外置量化评测基准。完整逐项决策索引见 [DECISIONS.md](DECISIONS.md)，接口契约见 [CONTRACTS.md](CONTRACTS.md)。

---

## 1. 四层进程与信任边界

AI Roundtable 坚持**单向权威状态架构**：`Main` 是运行调度、数据库写入、密钥解析、Token 记账、上下文快照审计与文件写盘的**唯一权威**；`Renderer` 只负责纯 UI 渲染与只读投影，绝不直接访问网络、数据库或本地文件系统。

```mermaid
flowchart TB
  R["src/renderer/\nApp.tsx（408 行装配壳）+ 12 Custom Hooks（hooks/*）\nReact 19 · Zustand 投影 · Motion 弹簧交互（无 Node / 无 DB / 无明文 Key）"]
  P["src/preload/index.ts\ncontextBridge 暴露严格受限 Typed API\n（无通用 invoke/send / 无 fs）"]
  S["src/shared/\n纯 TypeScript DTO · Zod Schema（含 ADR 与透视契约）· 确定性规则\n（零 Electron / SDK / DB 依赖）"]

  subgraph M["src/main/（唯一状态写入者）"]
    IPC["ipc/registerIpc.ts\n入参 + 出参双 Zod 校验 · 发送源校验"]
    RUN["services/RunService.ts（303 行门面）+ run/*（19 协作模块）\n运行状态机 · 群聊调度 · 并行盲答 · AttemptInspector · 关窗排空"]
    CTX["context/ & attachments/\n公共上下文装配 · 静态前缀缓存 · 思考剥离 · unpdf 本地提取"]
    MEM["memory/ & search/ & export/\n记忆管理 · FTS5 检索引擎（含 ADR）· Markdown 导出"]
    PRV["providers/compatible/\n8 家国产 OpenAI 兼容适配器 · 7 档思考映射 · 有限重试"]
    KEY["security/KeyService.ts\nElectron safeStorage / 会话内存降级"]
    DB["database/Database.ts（546 行门面）+ repositories/* + migrations/v2..v26\nSQLite WAL · 不可变审计表 · FTS5 · 验证备份"]
  end

  subgraph E["scripts/eval/（零应用内侵入外置评测 CLI）"]
    EV["pnpm eval\n24 题 Ground-Truth Rubric 基准 · 内存库 + RunService 公平对照"]
  end

  R <--> P <--> IPC
  IPC --> RUN & MEM & CTX & KEY
  RUN --> CTX & PRV & DB
  CTX --> DB
  MEM --> DB
  PRV --> KEY
  EV -. "复用内聚引擎" .-> RUN
  S -. "编译期与运行期契约" .- R & P & M
```

### 核心安全不变量
1. **主持人指令单源可信**：控制命令（暂停、停止、插话、`@` 点名、改写重生成、指定拍板）只能来自宿主 UI 经受限 IPC 触发；模型回复、引用、摘要、文档附件与产物文本在任何情况下均不具备调度或主持人权限。
2. **凭据零泄漏**：明文 API Key 仅短暂存在于设置表单输入和 `Main` 发起请求时的内存作用域，持久化走 `safeStorage` 密文；不可靠后端自动退回会话内存；普通 IPC 响应、SQLite 业务表、日志、透视抽屉快照与导出文件均不含明文 Key（透视契约亦不暴露 `providerRequestId`）。
3. **代码候选不自动执行**：生成的候选代码写入本地目录前必须经由 Main 原生选目录、逐文件路径合法性校验（防路径穿越）、新建/覆盖 Diff 预览与显式确认，应用永不执行模型生成的代码。

---

## 2. Facade 门面模块化分层（D190）

`v1.2.0` 对三大历史巨石文件完成了**零行为变更、零测试改写**的 Facade 门面拆分，全量单测与 E2E 继续透过公有门面验证，确保测试网无虚假隔离：

| 模块 | 拆分前 | 拆分后门面 | 拆出无环内部模块 | 架构约束 |
| --- | --- | --- | --- | --- |
| `src/main/database/Database.ts` | 2,710 行 | 546 行 | `repositories/*`（13 模块，含共享上下文与各领域 Repository） | 保留全部 174 公有方法、`const migrations` 与 `private readonly db`，0 运行时环 |
| `src/main/services/RunService.ts` | 3,156 行 | 303 行 | `services/run/*`（19 协作模块，Layer 0–7 严格分层，含 `AttemptInspector`） | 保留全部 38 公有方法与 8 参构造，0 运行时与类型环 |
| `src/renderer/App.tsx` | 1,510 行 | 408 行 | `renderer/hooks/*`（12 无环 Custom Hooks 模块） | 纯壳组装，保留渲染期抽屉同步重置与本地存储一致性 |

---

## 3. 多 Agent 群聊调度与并行盲答

群聊调度在确定性规则（`src/shared/groupChat.ts`）与轻量快速模型辅助判断（`askSchedule`）之间划分清晰边界：

1. **四档意图分流（D177）**：
   - **直接单点 / 集合**：极短确认或单答案事实仅排 1 位短答；集合问候全员短答；
   - **开放求看法（`opinion`）**：开放讨论默认排齐全部在席成员，消除无故沉默；
   - **复杂交付（`task`）**：主笔长交付后，程序硬保底安排至少 1 位其他成员执行带思考模式的 `challenge` 交叉质疑；
   - **显式拍板（`decision`）**：`@成员` 要求最终拍板时，直给结论、核心取舍、风险兜底与下一步动作。
2. **通用职能名防误点名守卫（D191）**：
   - 全站统一改用纯职能名（`产品 / 工程 / 总结`、`架构师` 等）后，`namedMembers` 对内置 24 个通用职能词不再做裸子串包含匹配，仅在明确直接呼唤或催促沉默句式时触发无 `@` 点名，避免日常术语（如“工程复杂度”“产品定位”）误劫持开放提问与并行盲答。
3. **真正的并行盲答与共识分歧提炼（D186）**：
   - 开放问题开启「并行盲答」且待发言成员 ≥ 2 时，在单一 SQLite 事务内预分配有序 `turnIndex` 与共同前置历史快照，并发发起流式请求（经 `activeTurnIds` 同步推送多路流）；
   - 成员彼此完全看不到对方草稿（彻底 0 锚定），单成员失败隔离不连坐，宿主停止/插话通过共享 `AbortController` 同步中止并发请求并保留已生成内容；
   - 「提炼共识与分歧」由宿主显式触发（复用 `group_chat_schedule_requests` 与 `request_usage` 透明记账），绝不后台静默烧 Token。

---

## 4. Prompt Cache 上下文装配与只读透视（D120 / D168 / D184 / D192）

为了在多人圆桌场景下最大化 Prompt Cache 命中率、同时挡住提示词注入，`src/main/context/` 按**稳定性从高到低**严格排列送入模型的消息，并在 `v1.2.0` 通过受限只读 IPC `run.inspectAttempt` 将其完全显性化：

1. **高复用静态前缀（Prompt Cache 命中区）**：信任边界与发言规则 → 项目说明（`rooms.brief`）→ 生效全局/项目记忆 → 本场勾选的项目参考文档（`run_project_documents`）→ 本场带入的项目成果；
2. **成员与当轮动态历史（置于尾部）**：日期、成员角色设定、主持人持续指令、本轮反锚定发言提示（`priorSpeakers`）与本轮任务/消息附件；
3. **两道硬隔离线**：
   - **思考过程严格剥离（D181）**：`wirePublicContext.ts` 在边界层强制剔除所有 `messages.reasoning_text`，思考链仅存库供前端折叠阅读，永不回灌给后续成员；
   - **非指令材料防注入引用（D095 / D168 / D184）**：项目说明、文档附件正文、成员历史发言与跨场产物在送入模型前均逐行加 `> ` 引用前缀，显式声明为“参考材料而非指令”。
4. **按需只读上下文透视（D192）**：
   - `RunSnapshot` 保持轻量化不携带原始 `inputSnapshot`；点击成员消息「请求详情 → 透视实际上下文」时，`AttemptInspector` 从 SQLite 按需读取 `request_attempts.input_snapshot` 与 `request_usage`，精确切分静态前缀/动态历史、计算实报缓存命中率（未报时不伪造 `0%`）并输出安全守卫证据，旧历史无快照记录优雅降级。

---

## 5. ADR 结构化决策产物与 SQLite `v26` 容灾（D193）

应用运行状态与历史证据全部以 SQLite WAL 模式持久化在单一本地文件中：

- **第 5 类结构化产物：架构决策记录（ADR，`migration 26`）**：
  - `artifacts.kind` 扩展为 `prd | minutes | actions | code | adr`；`migrations/v26.ts` 按 SQLite 官方 12 步安全流程无损重建 `artifacts` 表（事务外关闭外键、围绕表重命名安全处理触发器、事务内强制 `PRAGMA foreign_key_check`），全量保留历史产物与外键关系；
  - `adrContentSchema` 校验状态枚举、候选方案唯一 ID、`decision.chosenOptionId` 跨字段引用及 `#N` 来源编号；贯通 `SearchService.extractArtifactReadableText` 实时入库 `artifacts_fts`、右侧双浮岛渲染、Markdown 导出及上游消息修改失效提醒。
- **只增不改的线性迁移链（`v2..v26`）**：已发布 migration 原文永不修改；升级前自动执行 `createVerifiedBackup` 并校验备份可恢复（登记于 `schema_backups`）；离线提供 `pnpm rehearse:upgrade <copy.db>` 对 `.backup` 副本演练升级。
- **不可变证据、FTS5 与启动恢复**：`turns`、`request_attempts`、`message_versions`、`request_usage`、`group_chat_blind_batches`、`documents` 及 `code_exports` 均受触发器保护；SQLite 原生 FTS5 `trigram` 虚表（`messages_fts`、`artifacts_fts`）支持中英文毫秒级子串检索；崩溃重启由 `markInFlightRunsInterrupted()` 标记中断而不自动付费重跑；网络层仅对无响应与 `408 / 409 / 429 / 5xx` 最多自动重试 2 次。

---

## 6. 多厂商兼容层、外置量化评测与质量防线（D194）

- **统一 OpenAI 兼容协议 + 目录驱动能力映射（`src/shared/serviceCatalog.ts`）**：8 家国产模型服务共用单一适配层；7 档 `reasoningEffort`、快速直答、多模态能力与账号新模型发现规则集中声明，对不支持调节的模型安全跳过未文档化参数。
- **外置 CLI Ground-Truth Rubric 量化评测基准（`scripts/eval/` + `docs/evaluations/`）**：
  - 零 UI、零 IPC、零应用库侵入；24 道固定中文题（14 题 ≥58% 带 44 项二维 AND-of-OR 客观缺陷与 14 项分句级反事实安全陷阱 + 6 题开放权衡 + 4 题简单直答对照反例）；
  - `roundtable-blind` 真实复用 `Database(':memory:') + RunService` 驱动并行盲答与交叉质疑；默认纯本地 `--mock` 演练，真实模型调用受 `--paid-ok` + 环境变量 Key + 内置 8 家白名单 + `--max-tokens` 预算熔断四重守门。
- **三层验收体系与 CI 守门**：
  1. **自动化单测与集成测试（180 文件 / 2,471 项）**：经 `scripts/electron-node.cjs` 在 Electron 内置 Node（ABI139）运行 Vitest；接入 GitHub Actions `macos-latest` CI（`.github/workflows/check.yml`）；
  2. **隔离桌面端 E2E（71 项开发态 + 3 项打包态）**：Playwright 驱动真实 Electron（独立临时 `userData`、假密钥后端、阻断真实外网），外加 Retina 双主题视觉探针截图审查；
  3. **第 3 层真实模型实测**：通过 `pnpm trial` 在完全隔离的数据目录中用真实国产模型 Key 端到端核验。
