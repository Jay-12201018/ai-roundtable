---
trigger: always_on
---

# AI 圆桌 项目上下文（Antigravity 接手）

项目从 Codex → Claude Code → Antigravity 接力开发。**规范的唯一权威来源是根目录 `AGENTS.md`**（含总控/子对话规程、六步闭环、操作红线）；现状以 `docs/STATUS.md` 顶部「现行决定」为准；历史记忆索引在 `.agents/memories/MEMORY.md`，与 STATUS 冲突时以 STATUS 为准。本文只做导航，不重复 AGENTS.md 的内容。

## 基本事实
- 仓库路径：`<workspace>`；远程 `Jay-12201018/ai-roundtable`（尚未推送公开）。
- Electron + React + TypeScript + SQLite；只接内置目录的 8 家国产模型（`src/shared/serviceCatalog.ts`），共用一个 OpenAI 兼容适配器；MIT；用户自备 Key。

## 总控与子对话（2026-12-02 升级，详见 AGENTS.md）
- 总控固定为置顶对话「【总控】AI Roundtable」（`68586384-cb99-4a50-8785-31c16e4adca4`），常驻 `main`，只做拆解、派发、轻量增量 Diff 门禁审查、集成、合并与 STATUS，不直接写功能实现。
- 工作目录在独立 Worktree 的对话，就是任务执行子会话：只改任务书授权的文件，完成自验并提交后**自动回传结构化交付单唤醒总控**，**不合 main、不改 STATUS**。
- 每一个新开发任务必须在同级目录 `<worktrees>/<slug>` 建好独立 Worktree 和 `codex/<topic>` 分支，并通过 **`ConversationService/CreateConversation`（传入 `projectId`、`model: "pro"` 与带编号的清晰标题）开启侧栏独立可见的子对话框**执行，严禁把开发任务全挤在总控对话下；子对话框提交后必须调用 `send_message` 发往总控 ID `68586384-cb99-4a50-8785-31c16e4adca4` 自动回传唤醒总控。总控收到交付单后**不重跑子分支全量测试，只做增量 `git diff` 与新截图轻量快审**。

## 必须遵守（摘要）
1. 对用户的所有文字（含进度说明）用简体中文，英文只保留技术术语。
2. 产品质量、功能规范与交互审美全面对标 **Antigravity、Codex、Claude Code** 前沿水准；群聊里成员不能无故沉默。
3. 验收三层：自动化测试（`pnpm test`，不要用 `pnpm exec vitest`）→ 隔离 profile 实操截图 → 合并前用用户 Key 跑真实模型；没做的写“未验证”。
4. **严禁** `pnpm dev`、`electron-vite dev`（含 `--rendererOnly`）或启动未隔离的应用；不碰 `~/Library/Application Support/ai-roundtable`。只用 `pnpm trial`、`pnpm e2e`、`tests/probes/*`。
5. 付费真实调用、读写真实数据库、合并 `main`、推送或公开发布，必须先问用户。
6. zsh 里不要用以 `=` 开头的参数（如 `echo ===`）。

## 当前待办（见 STATUS）
⑤ 群聊第二期、⑥-6A 新讨论页中心化（`5be79e5`）、⑥-6B 右侧并排产物工作台（`157cc15`）与 ⑥-6C 讨论标题自动提炼与 `⌘K` 检索（`d6d2620`，`migration 20`）已合入 main；正在推进 ⑥-6D 可折叠思考过程流式展示 → 第 3 层 `pnpm trial` 真实模型实测 → 其余国产模型连接核验 → 自用安装（先问用户）与公开发布。
