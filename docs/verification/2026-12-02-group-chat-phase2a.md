# 群聊第二期（任务 5A）验证台账：四档调度与独立立场内核

- **执行日期**：2026-12-03
- **工作目录**：`<worktrees>/group-chat-phase2a`
- **分支 / 基线**：`codex/group-chat-phase2a`（基于 `main` `255ecba`）
- **平台与运行时**：macOS `darwin` `arm64` · Node `v24.22.0` · pnpm `11.25.0` · Electron `38.8.6`（ABI `139`）
- **对应决策**：D177、D178、D179（后端四档分流调度、反锚定独立立场协议与 `GroupChatState.round` 状态投影）

## 1. 排他文件变更范围

| 文件 | 变更摘要 |
| --- | --- |
| `src/shared/groupChat.ts` | `ScheduleOutput` 透传 `mode`；新增 `isDecisionRequest`（区分最终拍板与中立总结，映射 `propose_merge` 并开启思考）与 `asksOpenView`（开放观点全员表态）；升级 `ruleSpeakers`（任务回退改为 `challenge + medium`、开放观点全员入列）与 `firstBatch`（保留最多 2 位带独立 `brief` 的 `long` 子模块分工、开放观点补齐成员并收束 `more: false`、复杂任务首轮保底 `challenge`） |
| `src/main/groupChat/schedulePrompt.ts` | 重写 `direct / opinion / task / decision` 四档分流提示词与输出 JSON 示例，移除一期“别让所有人都说”限制 |
| `src/main/context/types.ts` | `contextInputSchema.shape.groupChat` 新增可选 `priorSpeakers` 与 `decision: z.literal(true)` |
| `src/main/context/transcript.ts` | 保持 `groupChatRulesText` 静态前缀不变（强化拒绝复述与客套）；在 `groupChatCueText` 按顺位动态注入 `priorSpeakers` 反锚定连贯指引、严格审计级 `challenge` 指引及 `decision` 专属三段拍板指引 |
| `src/main/services/RunService.ts` | `planNextBatch` 二批调度硬保底其他成员 `challenge`（若二批跳排 `propose_merge` 则插在前面）；`executeTurn` 幂等贯通 `priorSpeakers` 与 `decision`（兼容正常执行、`retryTurn` 与跨轮次 `regenerate`）；`groupChatView` 确定性投影 `mode`、`topic` 与有序 `steps[]` |
| `tests/unit/groupChat/rules.test.ts` | 同步一期开放提问旧断言，新增四档分流、双模块分工、`challenge` 首轮防线、拍板识别与 `groupChatCueText` 单测 |
| `tests/unit/context/discussionFormat.test.ts` | 新增 `priorSpeakers` / `decision` 动态后缀注入、防伪造标签净化及 D120 共享 `system` 缓存前缀一致性单测 |
| `tests/integration/groupChat/groupChat.test.ts` | 同步一期开放提问人数断言，新增 `opinion / direct / task / decision` 端到端集成测试、二批 `challenge` 硬保底、`retryTurn` / `regenerateMessage` 幂等重放及 `groupChatStateSchema` / `runSnapshotSchema` 严格校验 |

## 2. 实际执行命令与结果

| 检查项 | 执行命令 | 退出码 | 结果与关键数字 |
| --- | --- | --- | --- |
| 类型检查 | `pnpm run typecheck` | `0` | TypeScript 严格模式零报错 |
| 群聊与上下文专项 | `pnpm test tests/unit/groupChat tests/unit/context tests/integration/groupChat --reporter=dot` | `0` | `5 passed (5)` 文件，`318 passed (318)` 用例 |
| 全量单元与集成回归 | `pnpm test --reporter=dot` | `0` | `141 passed (141)` 文件，`2306 passed (2306)` 用例（Electron ABI 139） |
| 生产构建 | `pnpm run build` | `0` | Main / Preload / Renderer 构建通过 |
| 格式与敏感信息扫描 | `git diff --check` 及密钥/数据库后缀扫描 | `0` | 零空白错误，零 `.db`/`.env`/密钥文件 |

## 3. 未覆盖与留待后续阶段验证边界

- **前端界面（第 2 层实操截图）**：未验证。本任务（5A）严格限定在后端调度、上下文协议与状态投影排他边界，不改 `src/renderer/**`；原地「指定最终拍板」胶囊条与「协作分工 · 阶段脉搏卡片」UI 实操截图由后续 `[任务 5B]` 完成。
- **第 3 层真实模型实测**：未验证。真实国产大模型在开放观点反锚定、复杂任务交叉挑刺与最终拍板上的实际生成表现，待 `[任务 5B]` 合流后由总控与用户在 `pnpm trial` 隔离环境中实测确认。
- **契约与数据库迁移影响**：复用总控已冻结的 `src/shared/schemas/groupChat.ts`，无额外公共 Schema、Preload/IPC 白名单或 SQLite migration 变更（数据库保持 `v19`）。
