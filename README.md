# AI 圆桌（AI Roundtable）

[![CI](https://github.com/Jay-12201018/ai-roundtable/actions/workflows/check.yml/badge.svg)](https://github.com/Jay-12201018/ai-roundtable/actions/workflows/check.yml)
![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)
![Platform: macOS arm64](https://img.shields.io/badge/Platform-macOS%20arm64-0f172a.svg)
![Stack: Electron + React + SQLite](https://img.shields.io/badge/Stack-Electron%20%C2%B7%20React%20%C2%B7%20SQLite-2563eb.svg)

**让几位不同的 AI 模型围坐一桌，替你把问题讨论透。**

你是主持人：带材料进场、并行盲答、提炼分歧、交叉质疑、点名拍板、随时暂停。

AI 圆桌是一个**本地优先、免费开源（MIT）、自备 API Key（BYOK）**的桌面应用。你可以把多家国产大模型拉进同一个圆桌房间，让它们背靠背独立表态、围绕同一份文档或代码交叉把关，并把结论沉淀为项目记忆、结构化产物或安全写盘的代码候选。**所有聊天记录、参考文档、记忆与用量账本都只保存在你的电脑本地 SQLite 中。**

<p align="center">
  <img src="./docs/verification/v11-7h-screens/01-home-pure-white.png" alt="AI 圆桌 v1.1 纯白流光浮岛首页与纯职能圆桌席位" width="100%" />
</p>

## 界面一览

| 并行盲答后的共识与分歧矩阵 | 居中毛玻璃设置与自由外观定制 | 对话 + 产物双浮岛工作台 |
| :---: | :---: | :---: |
| ![共识与分歧矩阵](./docs/verification/v11-7h-screens/04-blind-synthesis-pure-white.png) | ![外观定制](./docs/verification/v11-7h-screens/05-appearance-customizer-light.png) | ![双浮岛产物工作台](./docs/verification/v11-7h-screens/07-twin-islands-artifact.png) |

## 核心能力（v1.1.0）

- **带材料进场（本地文档附件 + 项目参考文档）**
  - 输入框与全页拖放支持 `.md / .txt / .pdf / .csv / .json` 及常见源码文件（纯 JS `unpdf` 本地提取 PDF 正文，零云端上传依赖），同时支持图片附件（PNG / JPEG / WebP）；
  - 项目页支持挂载多份「项目参考文档」（对标 Claude Projects），开新讨论自动带入启用文档并可按场增减；所有文档正文均逐行 `> ` 安全防注入引用并如实计入上下文水位。
- **真正的并行盲答 + 共识与分歧提炼**
  - 开放讨论与评审首轮支持开启「并行盲答」：在单一原子事务内共享前置快照，多位成员同时并发流式输出（耗时从 `3×` 降至 `1×`，**0 相互锚定**且最大化 Prompt Cache 前缀复用）；
  - 支持「并排对比 / 时间线」切换；盲答结束后可按需点击「提炼共识与分歧」生成结构化分歧矩阵，并通过统一的「下一步」动作条发起交叉质疑或 `@` 指定成员最终拍板。
- **知识出得去、找得回（整场 Markdown 导出 + SQLite FTS5 全文检索）**
  - 顶栏一键将整场讨论导出为干净的 Markdown（可选是否包含思考过程与生效产物，支持复制或本地另存 `.md`）；
  - 基于 SQLite 原生 FTS5 `trigram` 虚表建实时全文索引，`⌘K`（Win/Linux `Ctrl+K`）毫秒级检索历史发言正文、产物内容、讨论标题与项目，命中片段高亮，回车直跳目标讨论与 `#N` 原消息。
- **可控思考与成本透明（7 档思考强度 + 上下文水位圆环 + 后台通知）**
  - 输入框内置 7 档思考强度（`自动 / 关闭 / 低 / 中 / 高 / 极高 / 最高`），按 8 家厂商官方文档精确映射参数，不支持调节的模型安全跳过绝不触发 400；
  - 深度思考模型流式输出实时展示可折叠思考过程（兼容 `reasoning_content`、`reasoning` 与前导 `<think>`），并从架构层保证思考过程绝不混入后续成员上下文；
  - 输入框右下角内嵌上下文水位小圆环，接近 70% 时温和提醒一键生成摘要压缩上下文；窗口不在前台时，长耗时讨论跑完可发安静的系统通知。
- **首分钟即用与长久生命力（场景预设 + 消息分叉 + 模型目录保鲜）**
  - 新讨论页提供 4 套克制高频场景预设（技术方案评审、商业决策辩论、文章 / PRD 精修、红蓝攻防），全站统一采用专业简洁的纯职能角色名（`产品 / 工程 / 总结`、`架构师 / 安全与性能审计 / 研发负责人` 等），不干扰全局常用阵容；
  - 任意已完成公开发言支持「从此处分叉新讨论（Branch）」，原子克隆 `#1..#N` 与附件沿新路线继续推演，不破坏原记录、不重复计费；
  - 内置 8 家国产大模型目录（DeepSeek、豆包、通义千问、Kimi、智谱 GLM、百度文心、腾讯混元、MiniMax），自动同步账号新模型并清晰标注「内置推荐 / 账号新发现」。
- **纯白流光浮岛桌面体验与安全写盘**
  - 默认 100% 纯中性白浮岛 + macOS 原生毛玻璃与融合标题栏，支持「浅色 / 深色 / 跟随系统 × 6 强调色 × 3 底色」自由定制（全组合通过 WCAG AA 对比度校验）；
  - 宽/中屏自动展开并排双浮岛产物工作台（需求文档、会议纪要、行动清单、代码候选），点击引用 `#N` 原地滚动高亮左侧原消息；代码候选支持逐文件预览与 Diff 确认，应用绝不自动执行生成代码。

> **我们克制不做的功能边界**：AI 圆桌不内置 MCP 商店、本地终端执行或花哨拖拽节点画布，专注做安全、克制、可控的多视角深度思考与决策工作台。

## 架构概览

AI 圆桌严格遵循 **Electron 四层安全边界**与 **Main 唯一运行状态权威**原则；更多设计细节见一页式 [架构说明（ARCHITECTURE.md）](docs/ARCHITECTURE.md)。

```mermaid
flowchart LR
  subgraph Renderer["Renderer（React 19 · Zustand · Motion）"]
    UI["纯状态投影 UI\n浮岛对话 / 并行盲答 / 产物工作台"]
  end

  subgraph Preload["Preload（受限 Typed IPC 桥）"]
    Bridge["window.roundtable.*\n无通用 invoke / 无 Node 暴露"]
  end

  subgraph Main["Main（唯一状态权威 · Node / Electron）"]
    Run["RunService & GroupChat\n四档路由 / 并行盲答 / 防锚定"]
    Ctx["PublicContext & DocumentStore\n静态前缀缓存 / 思考剥离 / 本地 PDF"]
    Prov["CompatibleProvider\n8 家国产模型 / 7 档思考映射 / 有限重试"]
    Sec["KeyService\nmacOS Keychain safeStorage"]
    DB["SQLite v25（WAL）\n不可变审计账本 · FTS5 全文索引 · 自动备份"]
  end

  UI <--> Bridge <--> Run
  Run --> Ctx
  Run --> Prov
  Prov --> Sec
  Run --> DB
  Ctx --> DB
```

## 费用与隐私

- **免费开源（MIT）**：软件本身完全免费，没有订阅、会员、激活码或反盗版机制。
- **BYOK 直接计费**：你直接使用自己在各家模型服务商申请的 API Key，费用由对应厂商直接结算；应用只如实记录并展示服务端返回的 Token 用量（含缓存命中，可导出 CSV），不估算金额。
- **本地优先与密钥安全**：API Key 经系统钥匙串（`safeStorage`）加密保护，明文绝不写入 SQLite、日志、上下文快照或导出文件；所有讨论数据与备份保存在本机。

## 当前限制（诚实说明）

- **平台支持**：`v1.1.0` 仅提供并验证了 **macOS arm64（Apple Silicon）** 安装包。`electron-builder.yml` 中预留了 Windows 与 Linux 配置，但尚未在这两个平台实际验证，暂不宣称支持。
- **签名与公证**：按 [发布政策](docs/RELEASE_POLICY.md)，macOS 安装包仅做 ad-hoc 封装（`identity: "-"`），不做 Apple Developer ID 签名与公证。首次打开如被系统拦截，请在「系统设置 → 隐私与安全性」中点击「仍要打开」。
- **模型实测覆盖**：真实付费讨论已实测验证 **DeepSeek、豆包、Kimi** 三家（覆盖深度思考、多档思考强度降级、并行盲答、共识与分歧提炼、本地文档与项目参考文档、消息分叉、目录同步及多模态识图）。通义千问、智谱 GLM、百度文心、腾讯混元、MiniMax 已按官方文档纳入内置目录并通过协议与自动化校验，但尚未全部用真实 Key 跑完完整讨论。

## 安装（macOS arm64）

从 GitHub Releases 下载 `AI Roundtable-1.1.0-arm64.dmg`（或 `.zip`），也可在本地从源码运行 `pnpm run pack` 在 `dist/` 生成安装包。

1. 打开 `.dmg`，将 **AI Roundtable** 拖入「应用程序」。
2. 首次启动若被 macOS 拦截，前往「系统设置 → 隐私与安全性」点击「仍要打开」。
3. 首次打开可先点「先试玩演示」（离线演示，不联网、无需 Key）；准备好真实讨论时点击「连接…」，选择服务商并粘贴 API Key。

**升级与备份安全**：正式数据库位于 `~/Library/Application Support/ai-roundtable/ai-roundtable.db`。从旧版升级（如 `v1.0.0` 的 `v20 → v25`）前，应用会自动创建并校验可恢复备份存至同目录 `backups/`；`migration 25` 仅对未曾修改的默认阵容静默替换为纯职能名称，完全保留你自定义的成员名、提示词、项目与历史记录。

## 本地开发与验证

需要 Node.js 24 与 pnpm 11（`packageManager` 固定为 `pnpm@11.25.0`）。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

| 命令 | 作用 |
| --- | --- |
| `pnpm typecheck` | TypeScript 严格类型检查 |
| `pnpm test` | 单元与集成测试（在 Electron 自带 Node 下运行，避免原生 ABI 冲突；支持 `pnpm test <路径>`） |
| `pnpm e2e` | 构建后用 Playwright 驱动真实 Electron（独立临时数据目录、假密钥后端、阻断外网） |
| `pnpm e2e:packaged` | 对 `dist/` 真实打包产出的 `.app` 运行隔离端到端校验 |
| `pnpm build` | Main / Preload / Renderer 三端生产构建 |
| `pnpm run pack` | 打当前平台安装包，输出至 `dist/` |
| `pnpm native:check` | 校验 `better-sqlite3` 的 Electron 原生 ABI，必要时自动重建 |
| `pnpm trial` | 构建最新源码并在独立目录 `ai-roundtable-trial` 启动隔离试用版（绝不触碰正式库） |
| `pnpm rehearse:upgrade <copy.db>` | 对 `sqlite3 .backup` 生成的离线副本演练迁移与备份恢复，拒绝直接指向正式/试用目录 |

测试统一通过 `pnpm test` 在 Electron 内置 Node 环境执行，请勿直接运行 `pnpm exec vitest`。自动化测试全部使用 Mock 或本地夹具，不发起真实付费调用，详见 [验证规则](docs/VALIDATION.md)。

## 工程文档

[架构说明](docs/ARCHITECTURE.md) · [变更记录](CHANGELOG.md) · [V1 规格](SPEC.md) · [工程规范](AGENTS.md) · [状态看板](docs/STATUS.md) · [接口登记](docs/CONTRACTS.md) · [架构决策](docs/DECISIONS.md) · [设计规范](docs/DESIGN_GUIDELINES.md)

## 许可证 / License

**MIT。** 全文见 [LICENSE](LICENSE)。软件本身免费开源，用户自备模型服务 API Key 并自行承担厂商调用费用，不引入收费、会员订阅、激活码、商业支付或反盗版机制。macOS 安装包仅做 ad-hoc 签名，不做公证。

**MIT licensed.** See [LICENSE](LICENSE). The software is free and open source; users provide their own model-provider API keys and pay provider fees directly. There are no software fees, subscriptions, activation keys, commercial payments, or DRM. macOS builds are ad-hoc signed and are not notarized.

详见 [发布政策](docs/RELEASE_POLICY.md)。
