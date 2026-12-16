---
trigger: always_on
---

# AI 圆桌 项目上下文（Antigravity 接手）

项目从 Codex → Claude Code → Antigravity 接力开发。**规范的唯一权威来源是根目录 `AGENTS.md`**（含总控/子对话规程、六步闭环、操作红线）；现状以 `docs/STATUS.md` 顶部「现行决定」为准；历史记忆索引在 `.agents/memories/MEMORY.md`，与 STATUS 冲突时以 STATUS 为准。本文只做导航，不重复 AGENTS.md 的内容。

## 基本事实
- 仓库路径：`<workspace>`；远程 `Jay-12201018/ai-roundtable`（已公开发布 `v1.0.0`、`v1.1.0`）。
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
`v1.1.0`（含 7A～7E 五大功能升级、7F/7G 纯白流光浮岛界面、7H 方案 A1 纯职能角色名与 `migration 25`、远端 GitHub Actions CI、`README.md` + `docs/ARCHITECTURE.md` + `CHANGELOG.md`、正式库副本 `v20 → v25` 演练与 macOS arm64 打包态 E2E 3/3）已于 2026-12-16 正式公开发布（Tag `v1.1.0` @ `f88fda9`）→ **下一里程碑（待用户授权启动，见 D190）**：`v1.2` 阶段 1（`Database.ts` / `RunService.ts` / `App.tsx` Facade 门面无行为重构，保留原门面测试）→ 阶段 2（外置 CLI Ground-Truth Rubric Eval + ADR 第 5 类产物 + 实际发送上下文与 Prompt Cache 命中只读透视抽屉）。
