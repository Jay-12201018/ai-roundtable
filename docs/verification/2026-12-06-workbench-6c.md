# 2026-12-06 前沿工作台升级 · 任务 6C（讨论标题自动提炼与 ⌘K 检索）验收记录

- **基线与提交**：契约冻结 `bca64cb`（`migration 20`、`run.rename`、`run_title_updated`、D180–D181）→ 功能分支 `codex/workbench-6c`（`d6d2620`）→ `--ff-only` 合入 `main`。
- **交付范围**：
  - `src/main/services/distillTitle.ts` & `src/main/services/RunService.ts`：群聊首轮优先零额外 Token 复用 `reading.topic`，其余场景本地清洗去赘词兜底，始终 `onlyIfUnset: true` 不覆盖用户手工重命名，完整保留原始 `workflow_runs.task`。
  - `src/renderer/features/shell/Topbar.tsx`、`Sidebar.tsx`、`RoomPage.tsx`、`rendererStore.ts`、`App.tsx`：全应用讨论列表与顶栏优先展示精炼标题，顶栏支持原地重命名（防中文输入法误提交、60 字校验、归档只读）。
  - `src/renderer/features/shell/CommandPalette.tsx` & `shell.css`：`⌘K` / `Ctrl+K` 全局模糊检索与命令面板（覆盖标题与原始目标、项目及 9 项高频命令），以及 `⌘N`、`⌘\`、`⌘.` 快捷键。
- **第 1 层（自动化）**：
  - 分支全量：`pnpm run typecheck`、`pnpm test`（148 文件 / 2344 项）、`pnpm run build`、`pnpm e2e`（61 项，含 `tests/e2e/workbench-title-palette.spec.ts`）、`git diff --check` 全部退出码 `0`。
  - 合入 `main` 主线回归：`typecheck`、`pnpm test`（148 文件 / 2344 项）、`build` 全部退出码 `0`。
- **第 2 层（隔离实操截图）**：`docs/verification/workbench-6c-screens/01-light-distilled-title.png` ～ `06-dark-renamed-workbench.png` 共 6 张浅/深色双主题截图，经总控逐张肉眼审阅通过。
- **第 3 层（真实模型实测）**：尚未执行，计划待任务 6D 完成后统一在隔离 `pnpm trial` 中与可折叠思考过程流一并实测验证。
