# 群聊二期前端交互与全链路 E2E 验证记录（任务 5B）

- 日期：2026-12-03（实跑完成于 2026-12-06）
- 分支：`codex/group-chat-phase2b`（基线 `codex/group-chat-phase2a` `2d9920e`）
- 依据决策：D177、D178、D179

## 一、改动摘要

1. **调度多批次 `more` 兼容修正**：`src/shared/groupChat.ts` 的 `firstBatch()` 调整为仅当调度明确输出 `mode: 'opinion'` 时将 `more` 收束为 `false`，避免未传 `mode` 的历史多批次调度（如 D151 的 12 次发言上限场景）被误收束，并同步更新 `tests/unit/groupChat/rules.test.ts`。
2. **原地「指定最终拍板」快捷条与可点击 `@` 胶囊**：在 `src/renderer/features/composer/Composer.tsx` 与 `composer.css` 中保留 D163 `这条消息由谁回应` 状态语义，将未发言成员 `@名字` 升级为可点击胶囊；多人观点（`opinion`）或复杂任务（`task`）收尾后，在输入框上方原地呈现 `已听取 N 位成员观点 · 指定最终拍板：[成员胶囊]`，点击预填拍板指令、关闭 `@` 弹层并聚焦到末尾（零误触扣费），单人 `decision` 拍板轮结束后自动收起。
3. **复杂任务「协作分工」脉搏卡片与消息职责标签**：新增 `src/renderer/features/timeline/GroupChatPlanCard.tsx`，仅在 `mode === 'task'` 且非 `dropped` 步骤 `>= 2` 时挂载于 `DiscussionTimeline` 本轮首位发言之前（或触发该轮的主持人消息之后），呈现主题、阶段流进度（`分工交付 → 交叉把关 → 融合收口`）及各成员可读状态、职责标签与分工 `brief`；在 `MessageItem.tsx` 为 `decision` 拍板回复渲染强调色 `最终拍板` 标签，为非 `reply` 协作职责渲染四字标签，普通 `reply` 保持清爽。

## 二、三层验收结果

### 第 1 层：自动化检查（全部退出码 0）

| 检查项 | 命令 | 退出码 | 关键数字 |
| --- | --- | --- | --- |
| 类型检查 | `pnpm run typecheck` | `0` | 无 TypeScript 错误 |
| 全量单元与集成测试 | `pnpm test --reporter=dot` | `0` | 142 个测试文件，2313 项全部通过（含新增 `tests/unit/renderer/groupChatPhase2.test.tsx` 与 `tests/unit/theme/contrast.test.ts`） |
| 生产构建 | `pnpm run build` | `0` | Main / Preload / Renderer 全部产物构建成功 |
| 全量桌面端 E2E | `pnpm e2e` | `0` | 58 项桌面 E2E 全部通过（含同步 D177 断言的 `group-chat.spec.ts` 与新建 `group-chat-phase2.spec.ts`） |

### 第 2 层：隔离 Profile 实操与双主题截图自检

通过 `ROUNDTABLE_GROUP_CHAT_PHASE2_SCREENS=1 pnpm e2e tests/e2e/group-chat.spec.ts tests/e2e/group-chat-phase2.spec.ts` 在隔离临时 profile 与本地回环 fixture 下实操并捕获 6 张双主题 PNG（1280×800，全部经 `read_file` 逐张核验）：

- [01-opinion-decision-strip-light.png](group-chat-phase2-screens/01-opinion-decision-strip-light.png) / [01-opinion-decision-strip-dark.png](group-chat-phase2-screens/01-opinion-decision-strip-dark.png)：开放提问 3 人全员独立表态完成，无多余卡片与职责标签，输入框正上方展示「已听取 3 位成员观点 · 指定最终拍板」成员胶囊条。首次截图发现 `.strip-pill` 因带背景色 CSS 过渡在未聚焦窗口切暗色主题时有短暂残留，移除过渡对齐全局 `.btn`/`.chip` 后重截验证双主题即时切换正常。
- [02-final-decision-reply-light.png](group-chat-phase2-screens/02-final-decision-reply-light.png) / [02-final-decision-reply-dark.png](group-chat-phase2-screens/02-final-decision-reply-dark.png)：点击 `小雨` 胶囊预填并回车后仅 `小雨` 发言，消息头呈现强调色 `最终拍板` 标签，拍板条自动收起，底部状态条提供可点击 `@林舟` 胶囊。
- [03-task-plan-card-light.png](group-chat-phase2-screens/03-task-plan-card-light.png) / [03-task-plan-card-dark.png](group-chat-phase2-screens/03-task-plan-card-dark.png)：复杂交付任务顶部展示「协作分工」卡片（主题、阶段脉搏、已完成状态、职责与分工说明），下方成员消息头准确显示 `分工交付`、`质疑把关`、`融合收敛` 标签，亮暗双主题边框与正文层级清晰克制。

### 第 3 层：真实模型实测

- **未验证**（按规范由总控在合并前取得用户同意后以 `pnpm trial` 隔离试用环境实测）。
