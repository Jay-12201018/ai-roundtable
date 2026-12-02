# 项目与独立讨论第二期合入前收口验证记录

- 日期：2026-12-02
- 分支：`codex/projects-phase2-integrate`（基线 `main` `05e2431`，收口前提交 `a77f87a`）
- 环境：macOS arm64 · pnpm `11.25.0` · Node `v24.22.0` · Electron `v38.8.6`（ABI139）

## 修复与调整摘要

1. **`MemoryOrganizer` 可用性与降级（`src/main/memory/MemoryOrganizer.ts`）**：补齐严格 JSON 格式及提炼边界；注入当前全局/项目记忆（`{ id, scope, content }`，标明非指令）支持 `update` 与去重；非项目讨论限定只输出 `scope: "global"`；无开场任务且无主持人消息时跳过请求；剥离首尾 Markdown 代码围栏后再解析；按 `scheduleCandidates` 顺序尝试并在服务拒绝/网络报错时切换下一候选，一旦拿到完整响应（含非法 JSON）即停止尝试避免重复计费。
2. **启动恢复（`v19.ts`、`Database.ts`、`validateDatabase.ts`）**：`memory_organizer_requests.status` `CHECK` 约束补入 `'interrupted'`，`markInFlightRunsInterrupted()` 将启动残留 `'generating'` 置为 `'interrupted'`（配合 `request_usage(kind='memory')` 从 `'in_flight'` 转为 `'unknown'`），并在 `validateDatabase` 中补全 v19 表/状态校验。
3. **2 分钟静默计时与退出 Drain（`RunService.ts`、`MemoryOrganizer.ts`、`src/main/index.ts`）**：群聊仅在 `closeRound` 为 `'done'`/`'limit'` 后启动计时，严格流程仅在 `finishRun('completed')` 后启动计时；暂停/停止/失败不触发；新主持人消息到达（含群聊与严格流程插话）或新一轮/新回合开始执行时立即取消待触发计时并用 `AbortController` 中止同 `runId` 在途整理请求（记为 `'aborted'`）；`MemoryOrganizer.shutdown()` 改为 `async` 等待全部在途整理及其写库完成，并在 `src/main/index.ts` 的 `requestShutdown` 中置于 `database.close()` 之前 `await`。
4. **最终收口补丁 A（开场任务 `workflow_runs.task` 纳入自动记忆与来源展示）**：
   - `src/shared/schemas/memory.ts`：`memorySourceTypeSchema` 扩展为 `message` / `task` / `manual`，`memorySchema` 增加可选 `sourceRunId`，`memoryCreateInputSchema` 严格区分三类来源字段组合。
   - `src/main/database/migrations/v18.ts` 与 `src/main/database/recovery/validateDatabase.ts`：`memories` 增加 `source_run_id` 列、表级三态 `CHECK` 约束与触发器/恢复校验，确保 `source_type='task'` 对应的 `workflow_runs` 同房间且 `task` 非空。
   - `src/main/database/Database.ts`、`src/main/memory/MemoryService.ts`、`src/main/memory/MemoryOrganizer.ts`：支持 `task` 来源记忆的创建、更新（含 `task` 与 `message` 来源互转）及 `sourceContext` 左连接展示；只要 `run.task` 或 `messages` 含主持人发言即可触发整理，并在消息记录首位放入 `task:${runId}`。
   - `src/renderer/features/memory/index.tsx`：来源文案更新为「来自讨论（经主持人确认）」。
5. **最终收口补丁 B（结构化产物生成贯通项目背景）**：
   - `src/main/artifact/prompt.ts` 与 `src/main/services/RunService.ts`：`planArtifact` 读取项目说明、有效记忆与勾选的项目成果引用并传入 `buildArtifactRequest`，按 `projectBriefText` → `memoryText` → `artifactReferenceText` 顺序置于 `taskText` 和 `artifactRulesText` 之前，保持 D120 同讨论多产物共享前缀缓存命中；同步更新 `artifactRulesText` 第 2 条明确允许整理上方应用附上的背景/参考材料。
6. **文档、截图验收与测试对齐**：
   - `docs/DECISIONS.md` 更新 `D173` / `D176`，同步校对 `src/main/database/migrations/v18.ts` 与 `src/main/context/transcript.ts` 的 `D173–D175` 编号。
   - 扩展 `tests/e2e/projects-phase2-artifacts.spec.ts` 并生成 6 张浅色/深色实操截图至 `docs/verification/projects-phase2-artifacts-screens/`；经逐张查看修复 `src/renderer/features/rooms/rooms.css` 中 `<fieldset class="setup-artifacts">` 顶线穿字与 3 位成员列表在 1280×800 视口下第 3 成员被裁切的问题，并重新截图复查通过。
   - 补齐 `organizer.test.ts`（开场任务记忆提炼与更新）、`migrationV18.test.ts`（`source_type='task'` 入库/读取/触发器拒绝）、`artifacts.test.ts`（产物生成带入项目说明/记忆/成果及共享前缀校验）与 `memoryIpc.test.ts` / `memoryPanel.test.tsx` 断言。

## 三层验收结果

### 第一层：自动化测试与升级演练

| 检查项 | 命令 | 退出码 | 关键结果 |
| --- | --- | --- | --- |
| 类型检查 | `pnpm run typecheck` | `0` | 无类型错误 |
| 全量单元与集成测试 | `pnpm test --reporter=dot` | `0` | 141 个文件、2294 条用例全部通过（含 `organizer.test.ts` 12 项、`migrationV18.test.ts` 2 项、`artifacts.test.ts` 17 项） |
| 生产构建 | `pnpm run build` | `0` | main / preload / renderer 完整构建成功 |
| 相关桌面隔离 E2E | `pnpm e2e tests/e2e/projects-phase2-memory.spec.ts tests/e2e/projects-phase2-artifacts.spec.ts tests/e2e/artifacts.spec.ts` | `0` | 5 条隔离 E2E 用例全部通过（无截图变量，未覆盖历史截图） |
| 试用库副本升级演练 | `pnpm rehearse:upgrade /tmp/roundtable-phase2-rehearse2.sqlite3` | `0` | `v16 → v19`，`升级备份可恢复：是`，`输入文件：没有变化`，`结果：通过`；演练后已立即删除临时副本 |
| 空白与敏感信息扫描 | `git diff --check`、Tracked DB/Key 文件扫描 | `0` | 无行尾空白问题；工作树变更文件无真实 Key/DB/环境文件 |

### 第二层：隔离 profile 实操截图

命令：`ROUNDTABLE_PROJECT_ARTIFACTS_SCREENS=1 pnpm e2e tests/e2e/projects-phase2-artifacts.spec.ts`（退出码 `0`，1 条用例通过，使用隔离临时 profile 与本地 loopback fixture，无外网请求）。

- `docs/verification/projects-phase2-artifacts-screens/project-artifacts-list-light.png` / `-dark.png`：项目页「项目成果」区展示标题、产物类型、来源讨论、时间与版本号，双主题层级清晰、对比度良好。
- `docs/verification/projects-phase2-artifacts-screens/project-artifact-reader-light.png` / `-dark.png`：点击成果标题后跳转来源讨论并打开 R14 产物查看器，正文、依据标签与底部导出按钮展示正常。
- `docs/verification/projects-phase2-artifacts-screens/project-new-discussion-artifacts-light.png` / `-dark.png`：项目内「新讨论」页勾选「带入项目成果」，修复 CSS 后 3 位成员列表完整无裁切、分隔线位于标题上方、浅/深双主题布局与对比度正常。

### 第三层：真实模型实测

- **未验证**：尚未在本分支使用真实 Key 发起真实付费模型调用；合入 `main` 前由总控配合用户通过 `pnpm trial` 实测 `MemoryOrganizer`（自动提炼全局/项目记忆、更新已有记忆与 2 分钟静默防抖）及项目成果带入链路。
