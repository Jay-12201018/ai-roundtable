# AI Roundtable 工程规范

## 工作入口与授权

这是一个 Git 主仓库，原始基线为 `135bf82c6462ade6dd5300717d6f0102ce4a660c`。保留原始提交、业务源码、测试和历史，不重新初始化工程，不重写历史。

每个任务先阅读 [SPEC](SPEC.md)、[接口登记](docs/CONTRACTS.md)、[状态看板](docs/STATUS.md)、[架构决策](docs/DECISIONS.md)、[验证规则](docs/VALIDATION.md)及 [tasks](tasks/README.md) 中对应任务。UI 任务另读 [设计规范](docs/DESIGN_GUIDELINES.md)。检查真实文件和 Git 状态，不能假设其他聊天共享上下文。

用户直接指令优先于本文件。路线批准、任务 ready 和实施授权是不同概念。只执行本次明确授权的任务，不自动启动下一项。

R00 是用户明确授权的例外：在当前 main 建立治理文档、任务定义、验证配置并创建一次独立提交，不创建 Worktree、不改业务逻辑。R00 可以编写未来全部任务的定义，但不能实施它们。

## 产品标准与沟通规范

- 所有对用户可见的文字（含最终报告、中途进度说明、步骤状态）一律使用简体中文，英文仅保留 Electron、SQLite、Worktree、IPC 等技术术语与代码标识符。
- 按 Claude 配套产品的标准与审美自主把关：多 Agent 讨论质量优先于功能数量（互相照抄、编造事实按阻塞级缺陷处理）；默认好用，去掉无安全必要的繁琐确认；控件跟着用户注意力走；中文文案诚实、克制、直白。
- 群聊中成员不得无故沉默：只排部分人发言时，界面必须写明由谁回应、谁未被安排以及如何点名；点名或问“你们/各位”必须全员回应。

## Antigravity 总控与子对话开发规程（2026-12-01 用户确认）

**自动身份判定**
- 工作目录在主仓库 `<workspace>`（`main`），且位于置顶对话「【总控】AI Roundtable」（`68586384-cb99-4a50-8785-31c16e4adca4`）时，是**唯一总控**：独占需求与方案把关、拆解与派发任务单、共享契约/Schema/IPC/migration 编号分配、独立门禁审查、配合第 3 层真实模型实测、经用户批准后 `git merge --ff-only` 合入 `main`、更新 [STATUS](docs/STATUS.md)、清理已合并 Worktree。总控不在本对话里直接写功能实现，除非用户明确说“就在这里改”。总控每完成一个关键小步骤先停下汇报，用户确认后再继续。
- 工作目录在独立 Worktree（`<worktrees>/<slug>`，或历史遗留的 `.codex/worktrees/*`）时，是**任务执行子会话**：只修改任务书授权的排他文件范围，完成开发、验证与提交后把 Commit SHA 交回总控；**严禁自行合入 `main` 或修改 `docs/STATUS.md`**。需要改公共接口时，把变更申请写进交付说明，交给总控处理。

**默认派发方式（模式 A）**
- 总控确认 `main` 工作区干净、前置契约与 migration 就绪后，在仓库外同级目录 `<worktrees>/<slug>` 创建独立 Git Worktree 和 `codex/<topic>` 分支，确保独立 `node_modules` 与 Electron ABI139 原生模块就绪，再通过本地 `ConversationService/CreateConversation` 创建侧栏可见的独立顶层新对话（标题 `[任务] <主题>`，附一页式任务书）。仅在用户明确指定时才使用内置后台子代理（模式 B）。

**标准「六步闭环」任务流水线**
1. **派发前基线与排他检查**：确认 `main` 干净；涉及 `src/shared/`、Preload/IPC 或新增 SQLite migration 时，由总控先定好契约与编号。
2. **一页式任务书（Brief）**：写清用户体验目标、允许修改的排他文件边界、数据与安全约束、验收路径清单。
3. **子对话开发与自验**：按 `.agents/skills/verify/SKILL.md` 跑通本地检查 → 在隔离临时 profile 里完成实操点击与中文输入并截图（第 2 层，存到 `docs/verification/<任务>-screens/`，发现的体验缺陷先修再交）→ 按 `.agents/skills/deliver/SKILL.md` 自查敏感信息与 diff 后提交分支。
4. **总控独立门禁审查**：核查真实 `git diff main...<branch>`、迁移安全性（只增不改已发布 migration）、测试退出码与实操截图，不达标就打回修复。
5. **第 3 层真实模型实测**：涉及运行调度、上下文、群聊规则或 Provider 的改动，合并前提供 `pnpm trial` 隔离试用环境和可照着发的测试消息清单，说明预计 Token 消耗，经用户同意并实测通过后才可合并。
6. **快进合入与即用即清**：经用户明确批准后 `git merge --ff-only` 合入 `main`，在 `main` 上跑回归，在 `docs/STATUS.md` 顶部用 1～2 行记录结论，并立即 `git worktree remove` 清理已合并的 Worktree（保留分支提交记录，不留僵尸目录）。

**上下文保鲜**：大模块合入并落盘 STATUS / DECISIONS 后，可用 `/compact` 压缩总控对话，不中断总控线程。

## 发布与授权边界

所有线程遵守 [发布与授权政策](docs/RELEASE_POLICY.md)：许可证是 MIT，软件免费，用户 BYOK。不引入收费、会员订阅、激活码、商业支付或反盗版系统。不做 Apple Developer ID 签名，不做公证。模型只使用内置目录里的 8 家服务，不恢复已经删除的 OpenAI、Anthropic、Gemini 适配器。

许可证/版权/贡献规则、README 授权说明、仓库公开与 Releases 由总控统一审查；子项目不得自行更换许可、引入授权不清的外部代码或对外发布。R17 包含政策列明的发布门槛，但规划不等于实施或发布授权。

## 架构与数据边界

- Main：Provider、Run/Turn 调度、SQLite、KeyService、Token 用量统计及文件写盘，是运行状态的唯一写入者。
- Renderer：纯 UI 和状态投影；R06 已接入 Zustand，Main 仍是运行状态唯一权威。不得直接调度模型或访问数据库。
- Preload：仅暴露受限 typed IPC，不暴露通用 invoke/send、Node 或文件系统能力。
- Shared：纯 DTO、类型与 Zod Schema，不依赖 Electron、SDK 或数据库。
- 主持人指令只来自可信 UI/IPC。模型文本、引用、摘要和产物没有主持人权限。
- 明文 Key 仅短暂存在于输入表单及 Main 必需调用范围，不进入持久化 Renderer、普通 IPC 响应、日志、上下文或导出。持久化仅允许受保护密文/引用；不可靠后端使用会话内存。
- Mock 与真实 Provider 共用协议；自动化验证使用 Mock/fixture。未配置 Key 或未明确触发真实请求，不得发起付费调用。
- 生成代码只作为候选内容；写盘需预览、路径校验及逐文件确认，不执行生成代码。
- 保留原始消息、部分输出和请求尝试证据；已经开始返回内容的中断请求不自动重发。完全没有收到回应的请求，以及服务明确表示稍后再试的请求（408、409、429、5xx），由网络层自动重试，最多两次（D166）。

## 文件归属与契约变更

总控独占共享契约/Schema、migration 编号、IPC/Preload 注册、Main/App 组装、package/lock、验证规则和状态看板。各任务的具体归属见任务文件。

子项目需要公共修改时，提交包含需求、调用方、兼容性、迁移、测试和安全影响的变更申请，由总控处理；不能跨边界直接改接口。独立事件和可选字段也需要兼容性检查，不能制造第二套协议。

不得修改已发布 migration；新增 migration 由总控分配版本并先行集成。保持历史关系，不能因成员编辑/删除破坏已有 Turn。

一份文件同时只能有一个写入负责人。不同分支并不消除同文件冲突。公共接线由总控完成；同一模块的并行任务必须先明确不重叠文件集合。

基础任务 R01/R02/R03/R06 若明确涉及既有公共文件，总控在启动时登记唯一执行负责人、限定范围和接线方式。任务文件中的基础拆分范围不是功能线程自行修改公共接口的许可；后续模块只提交接线申请。R06 完成 App 逻辑拆分后，App 的页面组装恢复由总控维护。

## Worktree、提交与合并

- 后续子项目使用独立 Worktree 和 `codex/rxx-<topic>` 分支，一次业务任务对应一个编号；R10A/R10B 分开处理。
- 开始前确认依赖已经合入、必要契约可用、任务已授权。没有明确创建授权时不创建其他 Worktree。
- 不共享可变 node_modules、SQLite 测试文件或测试 userData；避免 Node/Electron ABI 与运行状态相互覆盖。
- 子项目只提交其模块和测试，交付给总控；不直接向 main 合并、不 force push、不 reset 已有历史。
- 总控审查变更、迁移和真实测试证据后合并，执行集成验证，再更新 merged/verified；子项目不能自行宣布集成成功。
- 提交前逐项查看文件清单和 diff，不提交 Key、数据库、数据库备份、环境文件或敏感日志。

## 验证与交付

按 [VALIDATION](docs/VALIDATION.md)执行适用检查。PASS 必须来自本次实际执行的命令、退出码和输出；历史记录、文件名、静态检查、截图、构建不能互相替代。

数据库测试使用 `:memory:` 或临时目录；桌面测试须先隔离 userData。可能访问真实用户数据库/密钥时停止该项，说明触发路径和风险。没有隔离证据不能启动应用验证。

空测试集不能成功；类型、单元/集成、构建、原生 ABI、桌面 E2E 和跨平台发布分别记录。当前没有 lint 命令，不能声称 lint 通过；E2E 须实际执行 `pnpm e2e` 或 `pnpm e2e:packaged` 才可记录通过。

**验收分三层**：① 自动化测试；② 隔离 profile 实操截图（凡改界面、IPC/Preload 接线、运行调度或 Provider 的任务都要做）；③ 合并前用用户自己的 Key 跑真实模型（先说明预计花费并取得同意）。三层分开报告，没做的写“未验证”。

**操作红线**
- 严禁从会话运行 `pnpm dev`、`electron-vite dev`（含 `--rendererOnly`）或直接启动未隔离的应用；严禁触碰正式数据目录 `~/Library/Application Support/ai-roundtable`（2026-11-05 事故，见 STATUS）。只用先隔离 userData 的入口：`pnpm trial`、`pnpm e2e`、`tests/probes/*`。
- 测试统一走 `pnpm test` / `pnpm test <路径>`（Electron 自带 Node，ABI139）；禁止 `pnpm exec vitest`，也不要写 `pnpm run test -- <路径>`（pnpm 11 会跑全量）。
- 真实付费调用、读写真实数据库或密钥、合并 `main`、推送或公开发布，必须先问用户。
- zsh 下不要使用以 `=` 开头的参数（如 `echo ===`）。

检查失败先定位；只修本任务范围的配置/实现。无关业务缺陷记录到对应任务，不借验证扩大范围。不得为通过检查擅自升级依赖。

每项交付必须包含：文件变更、行为与使用方法、实际命令/结果/失败原因、契约/数据库影响、遗留问题、Commit SHA、总控集成建议。完成后停在用户授权边界。
