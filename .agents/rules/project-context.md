---
trigger: always_on
---

# AI 圆桌 项目上下文（Antigravity 接手）

项目从 Codex → Claude Code → Antigravity 接力开发。**规范的唯一权威来源是根目录 `AGENTS.md`**（含总控/子对话规程、六步闭环、操作红线）；现状以 `docs/STATUS.md` 顶部「现行决定」为准；历史记忆索引在 `.agents/memories/MEMORY.md`，与 STATUS 冲突时以 STATUS 为准。本文只做导航，不重复 AGENTS.md 的内容。

## 基本事实
- 仓库路径：`<workspace>`；远程 `Jay-12201018/ai-roundtable`（尚未推送公开）。
- Electron + React + TypeScript + SQLite；只接内置目录的 8 家国产模型（`src/shared/serviceCatalog.ts`），共用一个 OpenAI 兼容适配器；MIT；用户自备 Key。

## 总控与子对话（2026-12-01 用户确认，详见 AGENTS.md）
- 总控固定为置顶对话「【总控】AI Roundtable」（`68586384-cb99-4a50-8785-31c16e4adca4`），常驻 `main`，只做拆解、派发、审查、集成、合并与 STATUS，不直接写功能实现。
- 工作目录在独立 Worktree 的对话，就是任务执行子会话：只改任务书授权的文件，提交后把 Commit SHA 交回总控，**不合 main、不改 STATUS**。
- 新任务默认按**模式 A**派发：仓库外同级目录 `<worktrees>/<slug>` 建 Worktree 和 `codex/<topic>` 分支，再用 `ConversationService/CreateConversation` 开侧栏可见的新对话（标题 `[任务] <主题>`，附一页式任务书）。走「六步闭环」，合并后立即清理 Worktree。

## 必须遵守（摘要）
1. 对用户的所有文字（含进度说明）用简体中文，英文只保留技术术语。
2. 按 Claude 级产品标准把关；群聊里成员不能无故沉默。
3. 验收三层：自动化测试（`pnpm test`，不要用 `pnpm exec vitest`）→ 隔离 profile 实操截图 → 合并前用用户 Key 跑真实模型；没做的写“未验证”。
4. **严禁** `pnpm dev`、`electron-vite dev`（含 `--rendererOnly`）或启动未隔离的应用；不碰 `~/Library/Application Support/ai-roundtable`。只用 `pnpm trial`、`pnpm e2e`、`tests/probes/*`。
5. 付费真实调用、读写真实数据库、合并 `main`、推送或公开发布，必须先问用户。
6. zsh 里不要用以 `=` 开头的参数（如 `echo ===`）。

## 当前待办（见 STATUS）
自用安装（先问用户）；④ 项目记忆与项目成果（第二期）：分支链 `codex/projects-phase2*`（最新 `codex/projects-phase2-memory-organizer`），尚未合入 main；⑤ 群聊第二期；公开发布。
