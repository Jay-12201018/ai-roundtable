# 项目与独立讨论第二期：IPC 与记忆上下文交接

日期：2026-11-23

## 分支与提交

- 分支：`codex/projects-phase2-ipc-context`
- 基线：`7b1179e`
- 完成提交：`7160326`
- 工作树：干净
- 未修改 `docs/STATUS.md`

## 已完成

- 新增 `MemoryApiContract` 和 8 个 `memory.*` IPC 通道
- Preload 暴露 typed memory API
- Main 在启动时创建 `MemoryService`
- Main 把按讨论房间计算的记忆传给上下文构建器
- 项目讨论读取全局记忆和本项目记忆
- 独立讨论只读取全局记忆
- 全局开关关闭时不注入任何记忆
- 项目关闭使用全局记忆后只注入项目记忆
- 记忆材料逐行引用，并标明是应用记录的参考材料
- 保留跨项目来源、跨项目读取和超过 128 条记忆的拒绝校验
- 加入 IPC、Preload、上下文和隔离集成测试

## 主要文件

- `src/shared/contracts/memory.ts`
- `src/shared/contracts/ipc.ts`
- `src/preload/index.ts`
- `src/main/ipc/registerIpc.ts`
- `src/main/context/types.ts`
- `src/main/context/transcript.ts`
- `src/main/context/buildPublicContext.ts`
- `src/main/context/wirePublicContext.ts`
- `src/main/memory/MemoryService.ts`
- `src/main/index.ts`

## 验证

- TypeScript 检查通过
- 全量测试通过，136 个测试文件、2256 项
- `git diff --check` 通过
- 未运行桌面 E2E
- 未运行真实模型
- 未运行未隔离应用
- 未完成设置页、项目记忆管理区、讨论页记忆数量提示和项目成果 UI

## 总控接线建议

1. 审查 `src/shared/contracts/memory.ts`、`src/shared/contracts/ipc.ts` 与 `src/preload/index.ts` 的契约一致性。
2. 集成该提交后，先运行 typecheck、全量测试和 IPC 相关测试。
3. 后续 UI 使用 `window.roundtable.memory` 管理全局记忆和项目记忆。
4. 上下文注入已接入 Main 的 `createPublicMessagesBuilder`，后续不要在 Renderer 直接拼记忆文本。
5. 后续任务需要补桌面 E2E、隔离 profile 实操截图、项目成果 IPC 和成果带入上下文。
