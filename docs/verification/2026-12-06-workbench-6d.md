# 2026-12-06 前沿工作台升级 · 任务 6D（可折叠思考过程流式展示）验收记录

- **基线与提交**：基于 `7582b85`（已含 `migration 20` 契约 `bca64cb` 与 6A–6C）→ 功能分支 `codex/workbench-6d`（`52237ef`）→ 经第 3 层实测与用户批准 `--ff-only` 合入 `main`。
- **交付范围**：
  - `src/main/providers/compatible/CompatibleProvider.ts`：接收 `delta.reasoning_content`、`delta.reasoning` 及前导 `<think>...</think>` 流（含跨分片标签边界与未闭合安全收尾），实时产出 `reasoning_summary_delta`，正文 `text_delta` 保持洁净。
  - `src/main/services/RunService.ts`：在常规发言与重新生成路径累加思考流并节流落盘到 `messages.reasoning_text`（首次非空、每 400 字、转正文、完成及中止/失败事务内，配合 `afterCommit`）；严守 `wirePublicContext` 剥离边界，不进入后续成员上下文、摘要、产物或记忆整理。
  - `src/renderer/store/rendererStore.ts`、`src/renderer/features/timeline/ReasoningBlock.tsx`、`MessageItem.tsx`、`timeline.css`：前端实时累加 `message.reasoning`（含重生成任务），思考中自动展开并隐藏重复「正在输入…」，正文开始或完成后自动温和折叠，支持手动展开、复制与重启持久化。
- **第 1 层（自动化）**：
  - 分支全量：`pnpm run typecheck`、`pnpm test`（150 文件 / 2352 项）、`pnpm run build`、`pnpm e2e`（63 项，含 `tests/e2e/workbench-reasoning.spec.ts`）、`git diff --check` 全部退出码 `0`。
  - 合入 `main` 主线回归：`typecheck`、`pnpm test`（150 文件 / 2352 项）、`build` 全部退出码 `0`。
- **第 2 层（隔离实操截图）**：`docs/verification/workbench-6d-screens/01-light-thinking-live.png` ～ `06-dark-thinking-expanded.png` 共 6 张浅/深色双主题截图，经总控逐张肉眼审阅通过。
- **第 3 层（真实模型实测）**：2026-12-06 在 `workbench-6d` 启动隔离 `pnpm trial`（数据目录 `ai-roundtable-trial`，正式目录未动），用户使用真实 Key 实测确认体验通过并批准合入 `main`。
