# 项目与独立讨论第二期：记忆产品表达优化交接

日期：2026-11-24

## 任务与提交

- 任务：`projects-phase2-memory-polish`
- 基线：`9863142`
- 分支：`codex/projects-phase2-memory-polish`
- 实现提交：`2b916d6583e265a667fc352675bea94884fef55f`
- 未修改 `docs/STATUS.md`
- 未合并 main

## 用户可观察变化

- 设置页和项目页的记忆条目会显示来源信息。
  - 手动添加显示“手动添加 · 没有讨论来源”和更新时间。
  - 来自讨论的记忆显示来源讨论、主持人来源消息预览、来源时间和更新时间。
  - 来源消息预览最多 240 字，完整内容仍由原消息记录保留。
- 设置页的全局开关改为“允许讨论使用记忆（全局开关）”，说明关闭后所有讨论都不带全局记忆或项目记忆，已保存内容仍保留。
- 项目页明确说明项目记忆只在当前项目使用，项目开关只控制本项目是否带入全局记忆。说明全局开关关闭时本项目也不会使用任何记忆。
- 讨论页数量改为“本场当前使用了 N 条记忆”。展开后按“全局记忆”和“本项目记忆”分组。数量和内容继续以 Main 的范围查询结果为准。
- 更新了浅色、深色的设置页、项目页和讨论页截图。

## 文件变更

- `src/shared/schemas/memory.ts`
  - 增加可选的 `sourceContext` 输出字段，包含来源讨论名、来源消息 ID、来源消息预览和来源消息时间。
- `src/main/database/Database.ts`
  - 读取记忆时联接来源房间和来源消息，只把联接结果整理成 `sourceContext`，不把辅助列泄漏到 DTO。
- `src/renderer/features/memory/index.tsx`
  - 来源元数据、全局开关和项目开关文案、讨论页范围分组。
- `src/renderer/features/memory/memory.css`
  - 来源信息和讨论页分组的布局。
- `tests/unit/rendererMemory/memoryPanel.test.tsx`
  - 来源呈现、全局和项目开关文案、本场当前使用和范围分组。
- `tests/integration/memory/memory.test.ts`
  - 验证 Main 返回来源讨论、来源消息预览和来源时间，并在编辑后保留来源。
- `tests/e2e/projects-phase2-memory.spec.ts`
  - 同步开关和讨论页的新文案断言。
- `docs/verification/projects-phase2-memory-screens/`
  - 隔离 Electron E2E 生成的浅色、深色截图六张。

## 契约、数据库和安全影响

- migration 18 保持不变，没有新增 migration。
- Shared `Memory` DTO 增加可选 `sourceContext`，旧调用方仍可只消费原有字段。没有新增 IPC channel，Preload typed API 不变。
- Main 继续校验 `sourceType: 'message'` 必须指向同一房间的主持人消息。项目记忆的房间边界和全局记忆范围规则没有放到 Renderer。
- 来源信息只由 Main 从 SQLite 的 `rooms` 和 `messages` 读取。模型文本、成员消息和 Renderer 自己提交的来源不能获得主持人记忆权限。
- 代码没有修改 Key、网络、Provider、Run 调度和现有 migration。

## 单场开始前关闭记忆的评估

当前 Run 的上下文在每次请求时由 Main 通过 `MemoryService.listForContext(roomId)` 读取。Renderer 隐藏讨论页的记忆摘要不能阻止下一条模型请求携带记忆，因此不能用页面隐藏模拟关闭。

安全实现需要新增 migration 19，保持 migration 18 原文不变。建议在 `workflow_runs` 增加持久化的 `memory_policy`，取值为 `inherit` 或 `disabled`，默认值为 `inherit`。新讨论开始前由 Renderer 把选择作为 `run.start` 的可选 typed 字段发送，Main 校验后在创建 Run 的同一事务中保存。上下文读取改为接收 `runId`，先检查该 Run 的策略，再应用全局开关、项目开关和项目范围。RunSnapshot 或独立的 Main 查询还要返回有效策略和本场记忆列表，讨论页据此显示“本场当前使用”。历史 Run 读取缺少该字段时按 `inherit` 兼容。

本轮只完成可行性评估，没有实施 migration 19、`run.start` 新字段或单场关闭入口。后续实施前需要总控登记 migration 版本、Shared/Run 契约变更、Database 和 RunService 接线、Renderer 设置入口，以及跨重启和历史 Run 的测试。

## 实际验证

环境为 macOS arm64，Node `v24.22.0`，pnpm `11.25.0`，Electron `38.8.6`，Vitest `3.2.7`，Playwright `1.64.0`。

- `node_modules/.bin/tsc --noEmit --pretty false`：退出码 0。
- 记忆专项和契约测试，5 个文件、16 项通过。
- 首次全量测试在受限沙箱运行，137 个文件中 132 个完成，2263 项中 2224 项通过。剩余 39 项均因 loopback fixture 监听 `127.0.0.1` 返回 `EPERM`，同时出现 24 个同源未处理错误。
- 在允许本地 loopback 的隔离执行环境重跑全量测试：137 个文件、2263 项全部通过。
- `node_modules/.bin/electron-vite build`：退出码 0。构建输出 Main、Preload 和 Renderer 均生成。Vite 对 Zod 依赖的注释位置发出既有 warning，不影响构建结果。
- `node_modules/.bin/playwright test tests/e2e/projects-phase2-memory.spec.ts --workers=1`：修正文案断言后退出码 0，1 项通过。每例使用临时 profile、`use-mock-keychain`、假 Key、loopback fixture 和外部网络阻断。
- `ROUNDTABLE_MEMORY_SCREENS=1 node_modules/.bin/playwright test tests/e2e/projects-phase2-memory.spec.ts --workers=1`：退出码 0，1 项通过，更新六张截图。
- `git diff --check`：退出码 0。

由于本工作树没有独立 `node_modules`，验证时临时只读复用了同一基线工作树的依赖，并把 Vite 缓存放在隔离临时目录。临时链接已删除，没有进入提交。没有运行真实模型、真实 Key、正式数据目录或未隔离应用。

## 未验证项目

- 未验证真实模型下的记忆内容质量、真实 Key 和费用请求。
- 未运行打包应用 E2E、安装验证或跨平台验证。
- 未测量实际 Token 组合下的对比度，也未逐一实操 800×600、1024×768 和 1600×1000。
- 来源信息通过 Renderer 单测和 Main 集成测试验证。桌面 E2E 覆盖手动记忆、开关和讨论页分组，没有覆盖“从讨论消息创建记忆”的完整 UI 路径，因为当前产品没有该入口。
- 单场开始前关闭记忆尚未实现，讨论页仍显示当前 Main 范围查询结果。

## 总控接线建议

1. 在总控分支审查 `sourceContext` 可选字段和 Database 联接，确认 Shared 契约登记方式。
2. 以 ff-only 方式集成 `2b916d6`，随后在主线重新执行 typecheck、全量测试和本任务隔离 E2E。
3. 若继续实施单场关闭，先分配 migration 19 和 `run.start` 契约变更，再按上面的 Main 持久化策略接入 Renderer。不要用 Renderer 隐藏记忆摘要替代 Main 的关闭策略。
4. 由总控更新 `docs/STATUS.md`、合并状态和主线验证记录。
