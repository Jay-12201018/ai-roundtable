# 项目成果第二期交接

## 任务与提交

- 任务：项目页汇总有效成果，并允许主持人在项目内新讨论中选择成果作为参考材料。
- 基线：`3c642fb`。
- 分支：`codex/projects-phase2-project-artifacts`。
- 功能提交：`6281c4f`。本交接文档随后作为独立文档提交。

## 文件变更

- Shared 新增项目成果列表、带入材料 DTO、长度与数量上限，并扩展 Run 输入的 `artifactVersionIds`。
- Main Database 新增项目成果聚合、讨论成果引用保存与读取、同项目/有效版本/来源和长度校验。
- Artifact Service、IPC、Preload 注册 `artifact.listProject`。
- RunService 在创建 Run 前校验选择的成果，并把 Main 读取的成果引用注入每位成员上下文。
- Context transcript 逐行引用成果，明确标为“应用附上的参考材料”并声明不是指令。Renderer 只提交版本 ID，不拼接上下文。
- 项目页新增“项目成果”区，点击后切换到来源讨论并打开既有 R14 ArtifactReader。新讨论页新增成果勾选，默认全部不选。
- 新增 Main/上下文/Renderer/项目集成测试和隔离 Electron E2E。更新 IPC/preload surface probes。

## 行为与使用

项目页只展示该项目内每个 artifact 的最新有效版本，包含标题、类型、来源讨论和时间。点击标题复用既有产物查看器。项目内开始新讨论时，主持人可勾选成果版本。Main 根据已持久化的 `discussion_artifact_refs` 读取材料，并为每位成员生成带来源和逐行 `> ` 引用的 system message。独立讨论没有项目成果目录，也不能带入项目成果。

## 契约、数据库与安全影响

- 沿用 migration 18 已有的 `discussion_artifact_refs`、触发器和外键，没有新增或修改 migration。
- 新增 `artifact.listProject` IPC，输入只包含 `projectRoomId`，Renderer 不能传入正文、来源或上下文消息。
- Run 创建时只接受当前项目的有效 artifact version。跨项目、独立讨论、重复 ID、伪造来源、无效版本、单项超过 20,000 字符或总量超过 120,000 字符均拒绝，最多 32 项。
- 成果内容仅由 Main 从数据库读取并重新解析 schema，Renderer 不作为来源权威。内容以参考材料标记进入上下文，不获得主持人或应用指令权限。

## 实际验证

- `node_modules/.bin/tsc --noEmit --pretty false`：通过。
- `node_modules/.bin/electron-vite build`：通过。仅有既有 Zod 注释位置警告。
- `node scripts/electron-node.cjs node_modules/vitest/vitest.mjs run --configLoader runner tests/unit/context/buildPublicContext.test.ts tests/integration/projects/projectArtifacts.test.ts tests/unit/rendererRooms/projectPage.test.tsx tests/unit/rendererRooms/newDiscussionSetup.test.tsx`：4 个文件、96 个测试通过。Renderer 测试有既有 React `act(...)` 警告。
- 更广目标集：`tests/integration/artifacts/artifacts.test.ts tests/integration/projects/projectArtifacts.test.ts tests/integration/projects/projects.test.ts tests/unit/contracts tests/unit/context tests/unit/rendererRooms`，19 个文件、322 个测试通过。
- `node_modules/.bin/playwright test tests/e2e/projects-phase2-artifacts.spec.ts --config playwright.config.ts --workers=1`：1 个隔离 Electron E2E 通过。使用临时 `roundtable-e2e-*` profile、loopback fixture 和假 Key，无真实模型请求。
- `pnpm test` 未执行成功，因当前环境的 pnpm 试图为工作区外的临时依赖链接重新安装依赖并被网络限制阻止。底层 Electron/Vitest 命令已直接执行并通过。

## 未验证项目

- 未执行完整跨平台打包或发布验证。
- 未调用真实 Provider，也未在非隔离 userData 上启动桌面应用。
- 项目页来源讨论切换和 R14 查看器在隔离 E2E 中已验证可打开，其他平台的视觉布局仍需总控做集成检查。

## 总控接线步骤

1. 检查本提交文件清单，确认不带入临时 `node_modules` 链接、数据库或测试 profile。
2. 合并后运行 TypeScript、目标 Vitest、Electron E2E 和适用的全量验证。
3. 复核 `artifact.listProject` IPC 登记、Run 输入兼容性和 migration 18 依赖，再接入总控状态看板。
4. 在集成环境验证项目 A/B 隔离、独立讨论无成果、未勾选不注入，以及 R14 查看器从项目成果跳转到来源讨论。
