# 项目与独立讨论第二期：记忆管理界面交接

日期：2026-11-24

## 分支与提交

- 分支：`codex/projects-phase2-memory-ui`
- 基线：`f2e1b82`
- 实现提交：`eb66286`（`feat(ui): add memory management surfaces`）
- 工作树：待交接文档提交完成后保持干净
- 未修改 `docs/STATUS.md`
- 未合并 main

## 已完成

- 设置页新增“记忆”分类
  - 读取并显示全局记忆
  - 全局“在讨论中使用关于你的记忆”开关
  - 手动添加、编辑、删除全局记忆
  - 删除使用二次确认对话框
  - 显示来源类型和更新时间
- 项目页新增“项目记忆”区
  - 显示当前项目记忆
  - 手动添加、编辑、删除项目记忆
  - “使用关于你的记忆”开关通过 typed memory API 保存
  - 已归档项目的记忆区只读
- 讨论页在时间线顶部显示本场使用的记忆数量
  - 可展开查看本场记忆内容
  - 全局记忆关闭或项目关闭全局记忆时，按 Main 返回的设置显示实际数量
  - 读取失败提供重试入口
- 新增 Renderer 单元测试和隔离桌面 E2E
- E2E 实操保存浅色、深色截图
  - `docs/verification/projects-phase2-memory-screens/settings-memory-light.png`
  - `docs/verification/projects-phase2-memory-screens/settings-memory-dark.png`
  - `docs/verification/projects-phase2-memory-screens/project-memory-light.png`
  - `docs/verification/projects-phase2-memory-screens/project-memory-dark.png`
  - `docs/verification/projects-phase2-memory-screens/discussion-memory-expanded-light.png`
  - `docs/verification/projects-phase2-memory-screens/discussion-memory-expanded-dark.png`

## 文件变更

- `src/renderer/features/memory/index.tsx`
  - 记忆列表、编辑、删除确认、全局开关、项目开关和讨论页摘要
- `src/renderer/features/memory/memory.css`
  - 记忆区、列表、对话框预览和讨论页摘要样式
- `src/renderer/features/settings/SettingsPage.tsx`
  - 新增“记忆”设置分类并接入全局记忆面板
- `src/renderer/features/rooms/RoomPage.tsx`
  - 接入项目记忆区并遵循归档只读状态
- `src/renderer/App.tsx`
  - 将 `window.roundtable.memory` 传入设置页、项目页和讨论页
- `tests/unit/rendererMemory/memoryPanel.test.tsx`
  - 覆盖全局记忆 CRUD、删除确认、项目开关、项目新增和讨论页数量展开
- `tests/e2e/projects-phase2-memory.spec.ts`
  - 覆盖设置页、项目页和真实隔离 Electron 讨论页路径

## 契约与数据库影响

- 没有修改 Shared Schema、IPC 通道、Preload 或 migration
- 复用上一个交接提交提供的 `window.roundtable.memory` typed API
- Renderer 只读取 Main 返回的记忆和设置，不写数据库、不访问文件系统、不拼接上下文提示词
- 没有真实模型请求。桌面 E2E 使用项目自带 loopback fixture、假 Key 和每例临时 profile

## 验证结果

以下命令均在本分支实际执行。

- `node_modules/.bin/tsc --noEmit`：退出码 0
- `node_modules/.bin/electron-vite build`：退出码 0
- `node scripts/electron-node.cjs node_modules/vitest/vitest.mjs run tests/unit/rendererMemory/memoryPanel.test.tsx tests/unit/rendererSettings/settingsPage.test.tsx tests/unit/rendererRooms/projectPage.test.tsx tests/unit/rendererRooms/roomPage.test.tsx tests/unit/rendererSync.test.tsx --reporter=dot`：退出码 0，5 个文件、48 项通过
- `node scripts/electron-node.cjs node_modules/vitest/vitest.mjs run --reporter=dot`：退出码 0，137 个文件、2261 项通过
- `ROUNDTABLE_MEMORY_SCREENS=1 node_modules/.bin/playwright test tests/e2e/projects-phase2-memory.spec.ts --workers=1`：退出码 0，1 项通过
- `git diff --check`：退出码 0
- `node_modules/.bin/playwright test tests/e2e/projects-phase2-memory.spec.ts --list`：退出码 0，确认 1 个 E2E 用例被发现

本工作树直接运行 `pnpm test` 时，pnpm 自检把依赖目录识别为需要重新安装，随后因当前环境无法访问 npm registry 失败。实际验证使用仓库 `test` 脚本底层的 `node scripts/electron-node.cjs node_modules/vitest/vitest.mjs`，并在允许 loopback fixture 的隔离执行环境中完成全量测试。

第一次在受限沙箱里执行全量测试和桌面 E2E 时，loopback fixture 监听 `127.0.0.1` 被系统返回 `EPERM`，导致网络相关测试超时。之后在允许本地 loopback 的隔离执行环境中重跑，全量测试和本任务 E2E 均通过。这个环境差异不涉及业务断言。

## 未验证项目

- 未运行真实模型和真实 Key
- 未运行打包应用 E2E、安装验证或跨平台验证
- 未测量实际 Token 组合下的对比度
- 未在 800×600、1024×768、1600×1000 逐一做桌面实操，本轮截图为隔离 E2E 默认窗口 1280×800 的浅色和深色
- 未修改或验证项目成果 UI
- 当前 RunSnapshot 契约没有保存本场使用的记忆 ID。讨论页数量因此按页面读取时 Main 返回的全局开关、项目开关和范围列表计算。若在查看历史讨论前编辑或删除记忆，数量和展开内容会反映当前范围，精确的历史记忆审计需要后续 Main/Shared 契约支持。

## 总控接线步骤

1. 在总控分支审查并以 ff-only 方式集成 `eb66286`。
2. 集成后确认 `src/renderer/App.tsx` 继续把上一个交接提供的 `api.memory` 传给设置页、项目页和讨论页。
3. 在主线重新执行 typecheck、全量测试和本任务 E2E。网络 fixture 需要允许本地 loopback 监听。
4. 由总控更新 `docs/STATUS.md`、合并状态和主线验证记录。项目与独立讨论第二期的成果 UI 仍待后续任务。

## 文档提交

- 交接文档提交会在 `eb66286` 之后单独提交，提交 SHA 写入最终回复。
