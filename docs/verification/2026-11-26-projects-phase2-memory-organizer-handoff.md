# 项目与独立讨论第二期：自动整理记忆交接

日期：2026-11-30

## 任务与分支

- 基线：`e5cb9eb`
- 分支：`codex/projects-phase2-memory-organizer`
- 当前提交：`61b86a2274e2a47de223023f549bfb69e9099822`
- 未修改 `docs/STATUS.md`，未合并 main

## 实现

- `MemoryOrganizer` 在讨论结束或主持人消息后启动 2 分钟静默计时。新主持人消息重置计时，取消和 Main 关闭会清理计时器。整理失败只结束当前尝试，不重试。
- 复用 `scheduleCandidates` 顺序选择本场成员可用的快速模型，发送 `fastReply` 请求并限制每条引用 2000 字。
- 严格解析 create、update、discard 候选。每条候选必须带 `sourceMessageId`、`scope` 和内容。
- 主持人消息可直接作为来源。成员消息只有紧邻下一条主持人消息满足 `isAcknowledgement` 才有资格入库。两名成员连续提案时，只有被主持人紧接着认可的后一条可以入库。
- 项目记忆要求当前房间为项目，并且来源来自当前项目。独立讨论不能产生项目记忆。已有同内容记忆去重，更新保留新来源消息。
- 新增 migration 19。migration 18 已发布并承载记忆表和项目成果引用，不能追加修改。当前 `request_usage.kind` 的 CHECK 约束也只允许 `turn`、`summary`、`artifact`、`schedule`，无法真实记录自动整理。migration 19 因此新增 `memory_organizer_requests` 审计表，并在事务内重建 `request_usage` 以加入专用 `memory` kind，同时复制原有行、索引、身份不可变、单次关闭、结果不可变和禁止删除约束。

## 文件变更

- Main：`src/main/memory/MemoryOrganizer.ts`、`src/main/memory/MemoryService.ts`、`src/main/database/Database.ts`、`src/main/database/migrations/v19.ts`、`src/main/database/recovery/validateDatabase.ts`、`src/main/services/RunService.ts`、`src/main/index.ts`
- Shared/usage：`src/shared/schemas/memoryOrganizer.ts`、`src/shared/schemas/usage.ts`、`src/shared/schemas/run.ts`、`src/main/usage/UsageService.ts`、`src/renderer/features/usage/UsagePage.tsx`
- 测试：`tests/integration/memory/organizer.test.ts`、`tests/integration/persistence/migrationV19.test.ts`

## 实际验证

独立依赖来自基线工作树，复制到 `/private/tmp/roundtable-node-modules-organizer`，验证结束后移除 worktree 内链接。使用仓库 Electron Node 入口，未启动开发服务、未访问正式 profile、未调用真实 Provider。

- `node_modules/.bin/tsc --noEmit --pretty false`：退出码 0。使用独立复制依赖。
- 自动整理专项：4 项通过，覆盖两人先后提案、主持人认可后一条入库、全局关闭、已有记忆更新、静默期重置与取消。
- `node scripts/electron-node.cjs node_modules/vitest/vitest.mjs run tests/integration/memory/organizer.test.ts tests/integration/persistence/migrationV19.test.ts --reporter=dot`：退出码 0，2 个文件、6 项通过。覆盖 migration 18 到 19 升级并保留旧 request_usage、来源认可、服务层主持人来源校验、memory 用量恢复校验、关闭计时和已有记忆更新。
- 记忆与上下文专项：4 个文件、10 项通过。
- `git diff --check`：通过。
- 全量测试在当前沙箱中未作为通过依据。网络 loopback 测试因系统禁止监听 `127.0.0.1` 出现 `EPERM`，并有既有网络相关超时。其余失败结果已保留在临时日志中。

## 未验证与接线建议

- 未运行真实模型、真实 Key、打包应用、跨平台发布和正式数据库升级。
- 总控应复核 migration 19 在试用库副本上的升级演练，接线后重跑全量测试和适用桌面 E2E。
- 总控接线时应把 migration 19、usage `memory` 和 RunService hook 纳入主线集成审查。
