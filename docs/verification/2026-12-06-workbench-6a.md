# 前沿工作台 · 新讨论页输入框中心化验证记录（任务 6A）

- 日期：2026-12-06
- 分支：`codex/workbench-6a`（基线 `main` `ebad3e4`）
- 作用域：纯 Renderer 工作台升级（零契约 / 零 IPC / 零数据库迁移影响）

## 一、改动摘要

1. **未开始讨论收起右侧空「本场信息」面板**：`src/renderer/App.tsx` 将 `panelAvailable` 收窄为 `page === 'discussion' && Boolean(snapshot)`，在进入「新讨论」且尚未生成 Run 快照时隐藏无效的右侧空栏及顶栏切换按钮；首条消息创建 Run 后自动恢复右侧栏能力与用户原有 `panelPinned` 偏好。
2. **新讨论页输入框视觉中心化**：
   - `src/renderer/features/composer/Composer.tsx` 与 `composer.css` 为 `TaskComposer` 新增 `centered?: boolean` 英雄居中模式（`.dock.is-centered`），取消底栏渐隐遮罩与底边距，增大输入区初始舒适高度，强化 `:focus-within` 清晰边界，并将 `.settings-pop` / `.mention-pop` 置于 `.composer-stage` 下方向下展开（避免居中位置向上弹出被视口顶部裁切）。
   - `src/renderer/App.tsx` 与 `src/renderer/features/shell/shell.css` 在新讨论画布（`page === 'discussion' && !snapshot && !runId && Boolean(roomId) && !room?.archivedAt`）将页面排布为：**居中迎宾头（标题 + 成员小头像/模式副标签） → 居中 `TaskComposer` → 紧凑居中 `recentTasks` 胶囊 → 轻量圆桌配置卡**；已存在 `snapshot`、恢复加载中或已归档只读态仍沿用原有底部位置，不重渲染第二个输入框；阻塞模型提示文案同步指向「下方成员那一行」。
3. **紧凑可折叠圆桌工作台配置卡**：
   - `src/renderer/features/rooms/NewDiscussionSetup.tsx` 与 `rooms.css` 将配置区重构为二层级圆角工作台卡片，顶栏展示成员小头像、讨论方式、人数及已选成果数量摘要与 `收起配置` / `展开配置` 按钮（`aria-expanded`，偏好持久化至 `localStorage` 键 `roundtable.setupCollapsed`，默认展开 `false`）。
   - 存在成员模型警告（`line.warn`）、行内保存失败（`errors`）或整体配置错误（`error`）时，自动强制保持展开并禁用收起按钮，确保阻塞原因不会被折叠隐藏。
   - 展开态将「讨论方式」与「几位成员」合并为单行顶部工具条，成员列表采用 36px 级紧凑单行排版与细分隔线，保留全部既有 E2E 选择器（`.setup-seg`、`.setup-strict`、`.setup-list`、`.setup-row`、`.setup-artifacts` 等）及 8 位成员列表内部滚动能力。

## 二、三层验收结果

### 第 1 层：自动化检查（全部退出码 0）

| 检查项 | 命令 | 退出码 | 关键数字 |
| --- | --- | --- | --- |
| 类型检查 | `pnpm run typecheck` | `0` | 无 TypeScript 错误 |
| 全量单元与集成测试 | `pnpm test --reporter=dot` | `0` | 143 个测试文件，2319 项全部通过（含新增 `tests/unit/renderer/workbenchNewDiscussion.test.tsx` 6 项及 `tests/unit/theme/contrast.test.ts` 5 项） |
| 生产构建 | `pnpm run build` | `0` | Main / Preload / Renderer 全部产物构建成功 |
| 全量桌面端 E2E | `pnpm e2e` | `0` | 59 项桌面 E2E 全部通过（58 项历史用例 + 新增 `tests/e2e/workbench-new-discussion.spec.ts`） |
| 空白符与差异检查 | `git diff --check` | `0` | 无多余空白符或冲突标记 |

### 第 2 层：隔离 Profile 实操与双主题截图自检

通过 `ROUNDTABLE_WORKBENCH_6A_SCREENS=1 pnpm e2e tests/e2e/workbench-new-discussion.spec.ts` 在隔离临时 profile 与本地回环 fixture 下实操并生成 6 张双主题高清 PNG（全部经 `read_file` 逐张核验）：

- [01-new-discussion-centered-light.png](workbench-6a-screens/01-new-discussion-centered-light.png) / [01-new-discussion-centered-dark.png](workbench-6a-screens/01-new-discussion-centered-dark.png)（1280×800）：右侧空「本场信息」栏与顶栏开关已收起，居中迎宾头、英雄级圆角输入框与下方紧凑圆桌配置卡层次分明，亮暗双主题边框、焦点轮廓与文字对比度清晰；全屏无裁切、无横向溢出。
- [02-new-discussion-collapsed-light.png](workbench-6a-screens/02-new-discussion-collapsed-light.png) / [02-new-discussion-collapsed-dark.png](workbench-6a-screens/02-new-discussion-collapsed-dark.png)（1280×800）：点击「收起配置」后配置卡收拢为居中的单行极简胶囊摘要条（`群聊 · 3 位成员` + `展开配置`），刷新页面仍保持折叠记忆。首轮测试时发现 `.setup` 继承 `container-type: inline-size` 导致 `width: fit-content` 折叠塌缩换行，已将容器查询边界下移至 `.setup-body` 并重新验证通过。
- [03-new-discussion-narrow-light.png](workbench-6a-screens/03-new-discussion-narrow-light.png) / [03-new-discussion-narrow-dark.png](workbench-6a-screens/03-new-discussion-narrow-dark.png)（800×600）：窄屏下左侧导航收起为抽屉按钮，标题、输入卡与完整 3 位成员列表清晰可读，无横向滚动。首轮截图发现 600px 高视口下 `.empty-room` 触发 flex 收缩导致第 2 位成员被半截裁切，已补充 `@media (max-height: 679px)` 放开 `.empty-room` 的 `flex: none` 并重截复核，3 行成员全部完整呈现。

### 第 3 层：真实模型实测

- **未验证**（纯界面工作台排版与交互升级，未发起真实付费模型请求；如需联合试用由总控安排）。
