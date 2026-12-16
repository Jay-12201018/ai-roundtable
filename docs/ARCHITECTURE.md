# AI 圆桌（AI Roundtable）工程架构说明

> 本文面向贡献者与技术评审者，一页说清 AI Roundtable（`v1.1.0`）的进程边界、多 Agent 协作调度、Prompt Cache 上下文管道、SQLite 持久化安全模型与测试防线。完整逐项决策索引见 [DECISIONS.md](DECISIONS.md)，接口契约见 [CONTRACTS.md](CONTRACTS.md)。

---

## 1. 四层进程与信任边界

AI Roundtable 坚持**单向权威状态架构**：`Main` 是运行调度、数据库写入、密钥解析、Token 记账与文件写盘的**唯一权威**；`Renderer` 只负责纯 UI 渲染与只读投影，绝不直接访问网络、数据库或本地文件系统。

```mermaid
flowchart TB
  R["src/renderer/\nReact 19 · Zustand 投影 · Motion 弹簧交互\n（无 Node / 无 DB / 无明文 Key）"]
  P["src/preload/index.ts\ncontextBridge 暴露严格受限 Typed API\n（无通用 invoke/send / 无 fs）"]
  S["src/shared/\n纯 TypeScript DTO · Zod Schema · 确定性规则\n（零 Electron / SDK / DB 依赖）"]

  subgraph M["src/main/（唯一状态写入者）"]
    IPC["ipc/registerIpc.ts\n入参 + 出参双 Zod 校验 · 发送源校验"]
    RUN["services/RunService.ts\n运行状态机 · 群聊调度 · 并行盲答 · 关窗排空"]
    CTX["context/ & attachments/\n公共上下文装配 · 思考剥离 · unpdf 本地提取"]
    MEM["memory/ & search/ & export/\n记忆管理 · FTS5 检索引擎 · Markdown 导出"]
    PRV["providers/compatible/\n8 家国产 OpenAI 兼容适配器 · 7 档思考映射 · 有限重试"]
    KEY["security/KeyService.ts\nElectron safeStorage / 会话内存降级"]
    DB["database/Database.ts + migrations/v2..v25\nSQLite WAL · 不可变审计表 · FTS5 · 验证备份"]
  end

  R <--> P <--> IPC
  IPC --> RUN & MEM & CTX & KEY
  RUN --> CTX & PRV & DB
  CTX --> DB
  MEM --> DB
  PRV --> KEY
  S -. "编译期与运行期契约" .- R & P & M
```

### 核心安全不变量
1. **主持人指令单源可信**：控制命令（暂停、停止、插话、`@` 点名、改写重生成、指定拍板）只能来自宿主 UI 经受限 IPC 触发；模型回复、引用、摘要、文档附件与产物文本在任何情况下均不具备调度或主持人权限。
2. **凭据零泄漏**：明文 API Key 仅短暂存在于设置表单输入和 `Main` 发起请求时的内存作用域，持久化走 `safeStorage` 密文；不可靠后端自动退回会话内存；普通 IPC 响应、SQLite 业务表、日志、快照与导出文件均不含明文 Key。
3. **代码候选不自动执行**：生成的候选代码写入本地目录前必须经由 Main 原生选目录、逐文件路径合法性校验（防路径穿越）、新建/覆盖 Diff 预览与显式确认，应用永不执行模型生成的代码。

---

## 2. 多 Agent 群聊调度与并行盲答

群聊调度在确定性规则（`src/shared/groupChat.ts`）与轻量快速模型辅助判断（`askSchedule`）之间划分清晰边界：

1. **四档意图分流（D177）**：
   - **直接单点 / 集合**：极短确认或单答案事实仅排 1 位短答；集合问候全员短答；
   - **开放求看法（`opinion`）**：开放讨论默认排齐全部在席成员，消除无故沉默；
   - **复杂交付（`task`）**：主笔长交付后，程序硬保底安排至少 1 位其他成员执行带思考模式的 `challenge` 交叉质疑；
   - **显式拍板（`decision`）**：`@成员` 要求最终拍板时，直给结论、核心取舍、风险兜底与下一步动作。
2. **通用职能名防误点名守卫（D191）**：
   - 方案 A1 统一改用纯职能名（`产品 / 工程 / 总结`、`架构师` 等）后，`namedMembers` 对内置 24 个通用职能词不再做裸子串包含匹配，仅在明确直接呼唤或催促沉默句式（如“产品怎么不说话”“工程，说说风险”）时触发无 `@` 点名，避免日常讨论中的“工程复杂度”“产品定位”“用户体验”误劫持开放提问与并行盲答。
3. **真正的并行盲答与共识分歧提炼（D186）**：
   - 当开放问题开启「并行盲答」且待发言成员 ≥ 2 时，`RunService` 在单一 SQLite 事务内为所有成员预分配有序 `turnIndex` 与共同前置历史快照，随后并发发起流式请求（通过 `activeTurnIds` 同步向前端推送多路流式文本）；
   - 成员彼此完全看不到对方草稿（彻底 0 锚定），单成员失败隔离不连坐，宿主点击停止或插话通过共享 `AbortController` 同步中止并发请求并保留已生成内容；
   - 「提炼共识与分歧」由宿主显式点击触发（复用 `group_chat_schedule_requests` 与 `request_usage` 透明记账），绝不后台静默烧 Token。

---

## 3. Prompt Cache 友好的上下文装配（D120 / D168 / D184）

为了在多人圆桌场景下帮 BYOK 用户省钱、同时挡住提示词注入，`src/main/context/` 按**稳定性从高到低**严格排列 `system` 与对话历史消息：

1. **高复用静态前缀（共享 Prompt Cache）**：信任边界与发言规则 → 项目说明（`rooms.brief`）→ 生效全局/项目记忆 → 本场勾选的项目参考文档（`run_project_documents`）→ 本场带入的项目成果；
2. **成员与当轮动态提示（置于尾部）**：日期、成员角色设定、主持人持续指令、本轮反锚定发言提示（`priorSpeakers`）与本轮任务/消息附件；
3. **两道硬隔离线**：
   - **思考过程严格剥离（D181）**：`wirePublicContext.ts` 在上下文边界层强制剔除所有 `messages.reasoning_text`，模型思考链仅存库供前端折叠阅读，永不回灌给后续成员；
   - **非指令材料防注入引用（D095 / D168 / D184）**：项目说明、文档附件正文、成员历史发言与跨场产物在送入模型前均逐行加 `> ` 引用前缀，并显式声明为“参考材料而非指令”。

---

## 4. SQLite 持久化、迁移与容灾（`v1 → v25`）

应用运行状态与历史证据全部以 SQLite WAL 模式持久化在单一本地文件中：

- **只增不改的线性迁移链（`migrations/v2.ts` – `v25.ts`）**：已发布 migration 原文永不修改；每次启动检测到待升级版本时，先执行 `createVerifiedBackup` 生成并校验独立备份（记录于 `schema_backups`），再原子执行增量迁移；离线提供 `pnpm rehearse:upgrade <copy.db>` 对 `sqlite3 .backup` 副本演练升级并逐行比对用户数据完整性。
- **不可变证据与精确账本**：`turns`、`request_attempts`（含 `input_snapshot` 与 `finish_reason`）、`message_versions`、`request_usage`（按 `turn / summary / artifact / schedule / memory` 分类记录 `input_tokens`、`output_tokens`、`cache_hit_tokens`）、`group_chat_blind_batches`、`documents` 及 `code_exports` 均受 SQLite `BEFORE UPDATE / DELETE` 触发器保护，防止历史篡改或重复计费。
- **本地全文检索（`migration 21`）**：通过 SQLite 原生 FTS5 `trigram` 虚表（`messages_fts`、`artifacts_fts`）及触发器实现中英文子串毫秒级检索；流式生成中的 `streaming` 消息跳过索引写入以避免写放大，定稿后自动入库。
- **启动恢复与有限重试**：崩溃或强制退出后重启时，`markInFlightRunsInterrupted()` 将残留运行中的讨论、盲答批次与记忆整理任务标为 `interrupted`（不自动发起付费重跑）；网络层仅对未收到响应及 `408 / 409 / 429 / 5xx` 执行最多 2 次自动重试，已开始返回正文的中断请求永不自动重发。

---

## 5. 多厂商兼容层与质量防线

- **统一 OpenAI 兼容协议 + 目录驱动能力映射（`src/shared/serviceCatalog.ts`）**：8 家国产模型服务（DeepSeek、豆包、通义千问、Kimi、智谱 GLM、百度文心、腾讯混元、MiniMax）共用单一适配层；7 档 `reasoningEffort`、快速直答 `fastReplyBodyOf`、多模态能力与账号新模型发现规则全部集中声明，对不支持调节的模型安全跳过未文档化参数，避免 HTTP 400。
- **三层验收体系与 CI 守门**：
  1. **自动化单测与集成测试（171 文件 / 2,434 项）**：通过 `scripts/electron-node.cjs` 在 Electron 内置 Node（ABI139）下运行 Vitest，覆盖数据库全版本迁移、恢复校验、群聊路由、安全边界、上下文装配、兼容流解析与 Renderer 交互；已接入 GitHub Actions `macos-latest` CI（`.github/workflows/check.yml`）；
  2. **隔离桌面端 E2E（68 项开发态 + 3 项打包态）**：Playwright 驱动真实 Electron（独立临时 `userData`、假密钥后端、阻断真实外网），外加 Retina 双主题视觉探针截图审查；
  3. **第 3 层真实模型实测**：通过 `pnpm trial` 在完全隔离的数据目录中用真实国产模型 Key 端到端核验。
