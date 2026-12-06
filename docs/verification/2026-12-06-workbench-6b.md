# 前沿工作台 · 右侧并排产物工作台验证记录（任务 6B）

- 日期：2026-12-06
- 分支：`codex/workbench-6b`（基线 `main` `bc13dbc`）
- 作用域：纯 Renderer 工作台升级（零契约 / 零 IPC / 零数据库迁移影响）

## 一、改动摘要

1. **`ArtifactReader` 支持 `'pane' | 'modal'` 双呈现形态**：
   - `src/renderer/features/artifacts/ArtifactReader.tsx` 与 `artifacts.css` 新增 `presentation?: 'pane' | 'modal'`（默认 `'modal'` 保持独立调用兼容）、`expanded?: boolean` 与 `onToggleExpand?: () => void`。
   - `presentation === 'pane'` 时渲染非遮罩侧边工作台 `<aside class="artifact-reader artifact-pane">`，拆分为固定头部 `.art-pane-head`（标题、放大查看/关闭按钮、版本选择、`StatusPill` 与依据范围）、独立垂直滚动正文 `.art-pane-body` 与固定底栏 `.art-pane-foot`（操作与导出双组折行对齐，保存菜单右对齐防裁切）。
   - `Escape` 监听严格限定在 `.artifact-pane` 内部且避让 `CodeExportDialog`、编辑态与保存菜单（展开保存菜单时先收起菜单），不干扰左侧输入区或 `@` 菜单。
   - `presentation === 'modal'` 且由宽屏/中屏展开而来（传入 `onToggleExpand`）时，在 `.art-head` 右侧提供「回到分栏」按钮，并在切换形态时保持组件实例挂载、保留版本/标签页状态与焦点连续性。
2. **宽屏 / 中屏并排工作台与「原地点击依据不关闭」（左聊右看）**：
   - `src/renderer/App.tsx` 与 `src/renderer/features/shell/shell.css` 在 `page === 'discussion' && Boolean(snapshot && readerArtifact) && layout !== 'narrow' && !readerExpanded` 时启用右侧 `.app-artifact`（`>= 1280px` 宽度 `clamp(440px, 42vw, 640px)`，`1024–1279px` 宽度 `clamp(380px, 44vw, 560px)` 且讨论区 `min-width: 380px`）。
   - 布局协调：开启右侧产物分栏时，`panelInline` 暂隐并保持用户原 `panelPinned` 偏好，关闭产物分栏后自动恢复，点击顶栏「本场信息」可立即关闭产物并切回「本场信息」；`1024–1279px` 中屏下左导航自动暂退为顶栏抽屉入口，避免四栏/三窄栏挤压与横向溢出。
   - `revealNumber` 在 `canSplitArtifact` 为 `true` 时保留右侧产物分栏，原地滚动并高亮左侧对应 `.thread-item.is-revealed` 原消息；窄屏或放大弹窗模式下仍先关闭弹窗再定位。
3. **E2E 选择器兼容升级与双测试补全**：
   - 将 `tests/e2e/support/app.ts`（`generateArtifact` 公共定位器）、`tests/e2e/code-export.spec.ts` 与 `tests/e2e/projects-phase2-artifacts.spec.ts` 中写死的 `dialog.artifact-reader` 升级为 `.artifact-reader`（不放宽任何业务或安全断言）。
   - 新增 `tests/unit/renderer/workbenchArtifactSplit.test.tsx`（5 项单测）与 `tests/e2e/workbench-artifact-split.spec.ts`（覆盖 1280×800 并排、左聊输入与 Escape 隔离、点击 `#1` 原地定位、放大/回到分栏、1024×768 中屏与 800×600 窄屏降级弹窗）。

## 二、三层验收结果

### 第 1 层：自动化检查（全部退出码 0）

| 检查项 | 命令 | 退出码 | 关键数字 |
| --- | --- | --- | --- |
| 类型检查 | `pnpm run typecheck` | `0` | 无 TypeScript 错误 |
| 全量单元与集成测试 | `pnpm test --reporter=dot` | `0` | 144 个测试文件，2324 项全部通过（含新增 `tests/unit/renderer/workbenchArtifactSplit.test.tsx` 5 项） |
| 生产构建 | `pnpm run build` | `0` | Main / Preload / Renderer 全部产物构建成功 |
| 全量桌面端 E2E | `pnpm e2e` | `0` | 60 项桌面 E2E 全部通过（59 项历史用例 + 新增 `tests/e2e/workbench-artifact-split.spec.ts`） |
| 空白符检查 | `git diff --check` | `0` | 无多余空白符或冲突标记 |

### 第 2 层：隔离 Profile 实操与双主题截图自检

通过 `ROUNDTABLE_WORKBENCH_6B_SCREENS=1 pnpm e2e tests/e2e/workbench-artifact-split.spec.ts` 在隔离临时 profile 与本地回环 fixture 下实操并生成 6 张双主题高清 PNG（全部经 `read_file` 逐张肉眼核验）：

- [01-artifact-split-light.png](workbench-6b-screens/01-artifact-split-light.png) / [01-artifact-split-dark.png](workbench-6b-screens/01-artifact-split-dark.png)（1280×800）：左栏导航、中栏讨论时间线与输入框、右栏 PRD 工作台清晰三分，表格、代码块与亮暗双主题 `1px` 分隔线/对比度自然。首轮截图发现分栏底栏将「复制 Markdown」与「复制 JSON」拆到两行，已将底栏调整为操作组与导出组双分组折行，重截后「复制 Markdown / 复制 JSON / 另存为…」整组对齐在底栏第二行。
- [02-artifact-reveal-light.png](workbench-6b-screens/02-artifact-reveal-light.png) / [02-artifact-reveal-dark.png](workbench-6b-screens/02-artifact-reveal-dark.png)（1280×800）：点击右侧 PRD 需求卡片中的「第 1 条」引用标签后，右侧 PRD 工作台保持开启不动，左侧时间线原地滚动并将 `#1` 发言高亮标记，长代码块在 `.codeblock pre` 内独立横向滚动不撑破分栏。
- [03-artifact-expanded-light.png](workbench-6b-screens/03-artifact-expanded-light.png) / [03-artifact-expanded-dark.png](workbench-6b-screens/03-artifact-expanded-dark.png)（1280×800）：点击顶栏「放大查看」切入 880px 居中专注大弹窗（`dialog.artifact-reader`），头部右侧提供「回到分栏」按钮一键缩回并排态。

### 第 3 层：真实模型实测

- **未验证**（纯界面工作台排版与交互升级，未发起真实付费模型请求；如需联合试用由总控安排）。
