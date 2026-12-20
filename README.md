# AI 圆桌（AI Roundtable）

[![CI](https://github.com/Jay-12201018/ai-roundtable/actions/workflows/check.yml/badge.svg)](https://github.com/Jay-12201018/ai-roundtable/actions/workflows/check.yml)
![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)
![Platform: macOS arm64](https://img.shields.io/badge/Platform-macOS%20arm64-0f172a.svg)
![Stack: Electron + React + SQLite](https://img.shields.io/badge/Stack-Electron%20%C2%B7%20React%20%C2%B7%20SQLite-2563eb.svg)

**让几位不同的 AI 模型围坐一桌，替你把问题讨论透，把每一次决策做成可溯源、可透视的工程证据。**

你是主持人：带材料进场、并行盲答、提炼分歧、交叉质疑、透视真实上下文与缓存命中、沉淀可溯源 ADR 决策记录、随时暂停。

AI 圆桌是一个**本地优先、免费开源（MIT）、自备 API Key（BYOK）**的桌面应用。你可以把多家国产大模型拉进同一个圆桌房间，让它们背靠背独立表态、围绕同一份文档或代码交叉把关，并把结论沉淀为项目记忆、结构化决策记录（ADR）/ 产物或安全写盘的代码候选。**所有聊天记录、参考文档、记忆、请求快照与用量账本都只保存在你的电脑本地 SQLite 中。**

<p align="center">
  <img src="./docs/verification/v12-10a-screens/01-home-light.png" alt="AI 圆桌 macOS 原生通透风首页与磨砂几何圆桌席位" width="100%" />
</p>

## 界面一览

| 并行盲答后的共识与分歧矩阵 | 实际发送上下文与缓存命中透视（v1.2） | ADR 架构决策双浮岛工作台（v1.2） |
| :---: | :---: | :---: |
| ![共识与分歧矩阵](./docs/verification/v12-10b-screens/03-blind-matrix-light.png) | ![上下文与缓存命中透视](./docs/verification/v12-10a-screens/07-context-inspector-light.png) | ![ADR 架构决策工作台](./docs/verification/v12-10b-screens/05-adr-workbench-light.png) |

## 核心能力（v1.2.1）

- **实际发送上下文与 Prompt Cache 命中透视（v1.2 新增）**
  - 在任意成员消息的「用量标签 → 请求详情」中点击 **「透视实际上下文」**，滑出毛玻璃只读抽屉，直接查看本轮真正送入模型的每一段消息；
  - 直观拆解 **静态前缀（Prompt Cache 命中区）** 与 **动态历史** 的分段和估算 Token，展示服务商实报的输入 / 缓存命中（含命中率进度条）/ 输出 Token（未返回缓存字段的厂商诚实显示「未上报」，绝不伪造 `0%`）；
  - 显性验证后台安全与工程守卫：**思考过程（`<think>`）已剥离**、**参考文档逐行 `> ` 安全引用**、**并行盲答隔离**，支持一键复制脱敏 JSON（绝不含 API Key）。
- **架构决策记录（ADR）第 5 类结构化产物（v1.2 新增）**
  - 在需求文档（PRD）、会议纪要、行动清单、代码候选之外，新增 **决策记录（ADR）** 产物，将多方争论沉淀为「决策背景 → 候选方案双列优缺点对比 → 最终决策与拍板理由 → 正面/权衡/复核条件」；
  - 经主进程严格 Zod 跨字段引用校验（`chosenOptionId` 与候选方案精确匹配），每条依据挂载 **`#N` 原发言溯源**（点击原地滚动高亮左侧原消息、上游发言修改后自动标注受影响），同步贯通 `⌘K` SQLite FTS5 全文检索与整场 Markdown 导出。
- **外置 CLI Ground-Truth Rubric 量化评测基准（v1.2 新增）**
  - 零应用内侵入、独立运行的外置评测工具 `pnpm eval`（见 [评测协议](docs/evaluations/PROTOCOL.md)），内置 24 道固定中文评测题（其中 14 题 / 58.3% 带 44 项二维信号组客观缺陷清单与 14 项反事实安全陷阱，附 4 道简单直答反例）；
  - 在同一套 `Database(':memory:') + RunService` 真实调度链路上公平对比「单模型直出 vs. 单模型自评 vs. 圆桌并行盲答」的缺陷检出率、陷阱防御率、Token 成本与耗时；默认严格拒绝付费调用，仅允许本地 Mock 演练，必须显式传入 `--paid-ok` 与预算熔断上限才会发起真实请求。
- **带材料进场（本地文档附件 + 项目参考文档）**
  - 输入框与全页拖放支持 `.md / .txt / .pdf / .csv / .json` 及常见源码文件（纯 JS `unpdf` 本地提取 PDF 正文，零云端上传依赖），同时支持图片附件（PNG / JPEG / WebP）；
  - 项目页支持挂载多份「项目参考文档」（对标 Claude Projects），开新讨论自动带入启用文档并可按场增减；所有文档正文均逐行 `> ` 安全防注入引用并如实计入上下文水位。
- **真正的并行盲答 + 共识与分歧提炼**
  - 开放讨论与评审首轮支持开启「并行盲答」：在单一原子事务内共享前置快照，多位成员同时并发流式输出（耗时从 `3×` 降至 `1×`，**0 相互锚定**且最大化 Prompt Cache 前缀复用）；
  - 支持「并排对比 / 时间线」切换；盲答结束后可按需点击「提炼共识与分歧」生成结构化分歧矩阵，并通过统一的「下一步」动作条发起交叉质疑或 `@` 指定成员最终拍板。
- **知识出得去、找得回（整场 Markdown 导出 + SQLite FTS5 全文检索）**
  - 顶栏一键将整场讨论导出为干净的 Markdown（可选是否包含思考过程与生效产物，含 ADR 决策记录，支持复制或本地另存 `.md`）；
  - 基于 SQLite 原生 FTS5 `trigram` 虚表建实时全文索引，`⌘K`（Win/Linux `Ctrl+K`）毫秒级检索历史发言正文、产物内容（含 ADR）、讨论标题与项目，命中片段高亮，回车直跳目标讨论与 `#N` 原消息。
- **可控思考与成本透明（7 档思考强度 + 上下文水位圆环 + 后台通知）**
  - 输入框内置 7 档思考强度（`自动 / 关闭 / 低 / 中 / 高 / 极高 / 最高`），按 8 家厂商官方文档精确映射参数，不支持调节的模型安全跳过绝不触发 400；
  - 深度思考模型流式输出实时展示可折叠思考过程（兼容 `reasoning_content`、`reasoning` 与前导 `<think>`），并从架构层保证思考过程绝不混入后续成员上下文；
  - 输入框右下角内嵌上下文水位小圆环，接近 70% 时温和提醒一键生成摘要压缩上下文；窗口不在前台时，长耗时讨论跑完可发安静的系统通知。
- **macOS 原生通透工作台与首分钟即用（v1.2.1 视觉精修 + 场景预设 + 消息分叉 + 安全写盘）**
  - 新讨论页顶部采用单行「圆桌席位玻璃胶囊条」配四档磨砂几何徽标，下方提供 `2×2` 宽网格场景预设（技术方案评审、商业决策辩论、文章 / PRD 精修、红蓝攻防），全站统一专业简洁的纯职能角色名（`产品 / 工程 / 总结`、`架构师 / 安全与性能审计 / 研发负责人` 等）；
  - 任意已完成公开发言支持「从此处分叉新讨论（Branch）」；内置 8 家国产大模型目录（DeepSeek、豆包、通义千问、Kimi、智谱 GLM、百度文心、腾讯混元、MiniMax），自动同步账号新模型并区分「内置推荐 / 账号新发现」；
  - 遵循三阶原生材质秩序：侧栏采用单层微雾兜底遮罩（Tint Veil）+ macOS 原生 `vibrancy`、正文阅读与 ADR 浮岛坚持零模糊高对比度与 `1px` 锐利边框、对话流彻底去框化、产物底栏收口为单行紧凑工具条；支持「浅色 / 深色 / 跟随系统 × 6 强调色 × 3 底色」自由定制（全组合通过 WCAG AA 对比度校验与减少透明度回退）；代码候选支持逐文件预览与 Diff 确认，应用绝不自动执行生成代码。

> **我们克制不做的功能边界**：AI 圆桌不内置 MCP 商店、本地终端执行、本地向量/ONNX 依赖或花哨拖拽节点画布，专注做安全、克制、零新增原生依赖的多视角深度思考与可验证决策工作台。

## 架构概览

AI 圆桌严格遵循 **Electron 四层安全边界**、**Main 唯一运行状态权威**与 **Facade 模块化分层**原则（`v1.2.0` 已将三大核心文件拆分为无环领域 Repository、运行协作子模块与 Custom Hooks）；更多设计细节见一页式 [架构说明（ARCHITECTURE.md）](docs/ARCHITECTURE.md)。

```mermaid
flowchart LR
  subgraph Renderer["Renderer（React 19 · Zustand · Motion）"]
    UI["App Shell + 12 Custom Hooks\n浮岛对话 / 并行盲答 / 上下文透视 / ADR 工作台"]
  end

  subgraph Preload["Preload（受限 Typed IPC 桥）"]
    Bridge["window.roundtable.*\n无通用 invoke / 无 Node 暴露"]
  end

  subgraph Main["Main（唯一状态权威 · Node / Electron）"]
    Run["RunService Facade + 19 协作模块\n四档路由 / 并行盲答 / AttemptInspector"]
    Ctx["PublicContext & DocumentStore\n静态前缀缓存 / 思考剥离 / 本地 PDF"]
    Prov["CompatibleProvider\n8 家国产模型 / 7 档思考映射 / 有限重试"]
    Sec["KeyService\nmacOS Keychain safeStorage"]
    DB["Database Facade + 领域 Repository\nSQLite v26（WAL）· FTS5（含 ADR）· 自动备份"]
  end

  subgraph Eval["外置受控 CLI（scripts/eval/）"]
    CLI["pnpm eval\n24 题 Ground-Truth Rubric 基准（0 应用侵入）"]
  end

  UI <--> Bridge <--> Run
  Run --> Ctx
  Run --> Prov
  Prov --> Sec
  Run --> DB
  Ctx --> DB
  CLI -. "复用内存库与 RunService" .-> Run
```

## 费用与隐私

- **免费开源（MIT）**：软件本身完全免费，没有订阅、会员、激活码或反盗版机制。
- **BYOK 直接计费**：你直接使用自己在各家模型服务商申请的 API Key，费用由对应厂商直接结算；应用只如实记录并展示服务端返回的 Token 用量（含缓存命中，可导出 CSV），不估算金额。
- **本地优先与密钥安全**：API Key 经系统钥匙串（`safeStorage`）加密保护，明文绝不写入 SQLite、日志、上下文快照、透视抽屉或导出文件；所有讨论数据与备份保存在本机。

## 当前限制（诚实说明）

- **平台支持**：`v1.2.1` 仅提供并验证了 **macOS arm64（Apple Silicon）** 安装包。`electron-builder.yml` 中预留了 Windows 与 Linux 配置，但尚未在这两个平台实际验证，暂不宣称支持。
- **签名与公证**：按 [发布政策](docs/RELEASE_POLICY.md)，macOS 安装包仅做 ad-hoc 封装（`identity: "-"`），不做 Apple Developer ID 签名与公证。首次打开如被系统拦截，请在「系统设置 → 隐私与安全性」中点击「仍要打开」。
- **模型实测覆盖**：真实付费讨论已实测验证 **DeepSeek、豆包、Kimi** 三家（覆盖并行盲答、共识与分歧提炼、多档思考强度降级、本地文档与项目参考文档、消息分叉、目录同步、多模态识图、**v1.2 实际上下文透视与 DeepSeek 第 2 轮 54.6%～64.8% 真实 Prompt Cache 命中**以及**单次生成严格校验通过的 ADR 决策记录**）。通义千问、智谱 GLM、百度文心、腾讯混元、MiniMax 已按官方文档纳入内置目录并通过协议与自动化校验，但尚未全部用真实 Key 跑完完整讨论。
- **量化评测报告状态**：`docs/evaluations/mock-rehearsal-report.md` 当前为本地确定性 Mock 演练产出（验证管线、计分与熔断逻辑）；真实模型全集量化跑分需用户按需提供 API Key 与 `--paid-ok` 自行触发，暂未发布真实模型全集跑分结论。

## 安装（macOS arm64）

从 GitHub Releases 下载 `AI Roundtable-1.2.1-arm64.dmg`（或 `.zip`），也可在本地从源码运行 `pnpm run pack` 在 `dist/` 生成安装包。

1. 打开 `.dmg`，将 **AI Roundtable** 拖入「应用程序」。
2. 首次启动若被 macOS 拦截，前往「系统设置 → 隐私与安全性」点击「仍要打开」。
3. 首次打开可先点「先试玩演示」（离线演示，不联网、无需 Key）；准备好真实讨论时点击「连接…」，选择服务商并粘贴 API Key。

**升级与备份安全**：正式数据库位于 `~/Library/Application Support/ai-roundtable/ai-roundtable.db`。从旧版升级（如 `v1.0.0` 的 `v20 → v26` 或 `v1.1.0` 的 `v25 → v26`）前，应用会自动创建并校验可恢复备份存至同目录 `backups/`；`migration 26` 采用 SQLite 12 步无损重建扩展 `artifacts.kind` 支持 `'adr'` 并校验全部外键，完全保留原有讨论、记忆、产物与历史记录。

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
| `pnpm eval --mock` | 运行 24 题 Ground-Truth Rubric 本地零成本 Mock 评测演练（真实模型须显式 `--paid-ok` 与预算上限） |

测试统一通过 `pnpm test` 在 Electron 内置 Node 环境执行，请勿直接运行 `pnpm exec vitest`。自动化测试全部使用 Mock 或本地夹具，不发起真实付费调用，详见 [验证规则](docs/VALIDATION.md)。

## 工程文档

[架构说明](docs/ARCHITECTURE.md) · [评测协议](docs/evaluations/PROTOCOL.md) · [变更记录](CHANGELOG.md) · [V1 规格](SPEC.md) · [工程规范](AGENTS.md) · [状态看板](docs/STATUS.md) · [接口登记](docs/CONTRACTS.md) · [架构决策](docs/DECISIONS.md) · [设计规范](docs/DESIGN_GUIDELINES.md)

## 许可证 / License

**MIT。** 全文见 [LICENSE](LICENSE)。软件本身免费开源，用户自备模型服务 API Key 并自行承担厂商调用费用，不引入收费、会员订阅、激活码、商业支付或反盗版机制。macOS 安装包仅做 ad-hoc 签名，不做公证。

**MIT licensed.** See [LICENSE](LICENSE). The software is free and open source; users provide their own model-provider API keys and pay provider fees directly. There are no software fees, subscriptions, activation keys, commercial payments, or DRM. macOS builds are ad-hoc signed and are not notarized.

详见 [发布政策](docs/RELEASE_POLICY.md)。
