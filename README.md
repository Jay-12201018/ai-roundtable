# AI 圆桌（AI Roundtable）

让几位 AI 围坐一桌，替你把问题讨论透。你是主持人：定目标、点名、插话、拍板、随时暂停。

AI 圆桌是一个本地优先的开源桌面应用（Electron、React、TypeScript、SQLite）。你用自己的 API Key 连接多家国产大模型，让不同模型的成员在同一个房间里独立表态、交叉审查、分步协作，并把讨论沉淀为项目记忆、结构化文档或代码候选。所有数据只保存在你的电脑上。

## 核心能力

- **多家国产模型交叉协作**：内置 8 家国内主流大模型服务目录——DeepSeek、豆包、通义千问、Kimi、智谱 GLM、百度文心、腾讯混元、MiniMax（共用统一 OpenAI 兼容协议适配器）。连接后自动拉取账号可用模型，支持多模态模型看图（PNG、JPEG、WebP，每张不超过 10 MB，每条最多 4 张；不支持看图的成员会收到明确说明）。
- **反锚定多 Agent 群聊**：默认以自然群聊开场，支持四档意图分流——开放求看法时默认全员独立表态并遵循反照抄协议；复杂任务自动形成协作骨架并引入质疑视角；一轮结束后可在输入框上方原地**指定成员最终拍板**或点击未发言成员补充点名。也可切换顺序发言、双人对话、审查修订链、深度辩论等严格流程。
- **主持人绝对权威**：随时暂停、单步、继续、停止、插话、`@` 点名、修改某条发言并重新生成受影响回复；停止时已生成内容完整保留。模型文本、思考过程、引用与摘要均不具备主持人权限。
- **项目与独立讨论、项目记忆与项目成果**：
  - 左侧栏区隔「独立讨论」与「项目」：新讨论默认直接开聊，项目支持配置 4000 字背景说明、常用阵容、全局/项目记忆（支持手动增删或从发言一键整理）以及跨场次项目成果复用；
  - 新讨论页以居中输入框为中心，未开始讨论时自动收起空白信息栏。
- **并排产物工作台与代码安全写盘**：
  - 把讨论一键整理为需求文档、会议纪要、行动清单或代码候选；宽屏与中屏在右侧**并排展开**产物，不遮罩左侧聊天，点击来源引用 `#N` 原地滚动高亮左侧原消息；
  - 代码候选支持逐文件预览新建、覆盖与 Diff，只写勾选文件，覆盖须单独确认，应用绝不自动执行生成代码。
- **前沿工作台效率与思考过程流**：
  - 讨论自动提炼精炼标题（群聊首轮零额外 Token 复用调度议题，支持顶栏双击或按钮原地重命名）；
  - `⌘K`（Win/Linux `Ctrl+K`）全局模糊检索讨论标题、原始目标、项目与高频命令，配套 `⌘N`、`⌘\`、`⌘.` 快捷键；
  - 深度思考模型（兼容 `reasoning_content`、`reasoning` 与前导 `<think>`）流式输出时自动展开实时思考过程、正文开始后温和折叠并持久化，且从架构层保证思考过程绝不进入后续成员的公共上下文。
- **摘要、用量与意外退出恢复**：
  - 讨论变长时一键生成可编辑摘要，保留原文；
  - 用量页按讨论、模型、日期与用途统计真实 Token（含缓存命中），支持导出 CSV；
  - 意外退出或重启后数据不丢失，未完成请求标为中断由你决定恢复或放弃；网络层对无响应及 408/409/429/5xx 自动有限重试。

## 费用

AI 圆桌免费开源（MIT）。调用模型的费用由你所选的模型服务商直接向你的账户收取，账单请查看对应服务商控制台；应用只记录并展示服务商返回的 Token 用量，不估算金额，也没有订阅、会员或激活码。

## 当前限制（诚实说明）

- **平台支持**：v1.0.0 首发只提供并验证了 **macOS arm64（Apple Silicon）** 安装包。`electron-builder.yml` 中预留了 Windows 和 Linux 打包配置，但尚未在这两个平台上实际验证，暂不宣称支持。
- **签名与公证**：按发布政策，macOS 安装包只做 ad-hoc 封装（`identity: "-"`），不做 Apple Developer ID 签名与公证。首次打开如被系统拦截，请在「系统设置 → 隐私与安全性」中点击「仍要打开」。
- **模型实测覆盖**：真实付费讨论已实测验证 **DeepSeek** 与 **豆包**（含深度思考模型与多模态识图）。通义千问、Kimi、智谱 GLM、百度文心、腾讯混元、MiniMax 均已按官方文档纳入内置目录并通过协议与自动化校验，但尚未全部用真实 Key 跑完完整讨论。

## 安装（macOS arm64）

从 GitHub Releases 下载 `AI Roundtable-1.0.0-arm64.dmg`（或 `.zip`），也可在本地从源码运行 `pnpm run pack` 在 `dist/` 生成安装包。

1. 打开 `.dmg`，将 **AI Roundtable** 拖入「应用程序」。
2. 首次启动若被 macOS 拦截，前往「系统设置 → 隐私与安全性」点击「仍要打开」。
3. 首次打开可先点「先试玩演示」（离线演示，不联网、无需 Key）；准备好真实讨论时点击「连接…」，选择服务商并粘贴 API Key。

**本地数据与升级安全**：数据库位于 `~/Library/Application Support/ai-roundtable/ai-roundtable.db`。升级到需要迁移的新版本前，应用会自动校验并备份旧库到同目录 `backups/`。API Key 经系统钥匙串保护后加密存储，明文绝不写入数据库、日志或导出文件。

## 本地开发与验证

需要 Node.js 24 和 pnpm 11（`packageManager` 固定为 `pnpm@11.25.0`）。

```bash
pnpm install --frozen-lockfile
pnpm dev
```

| 命令 | 作用 |
| --- | --- |
| `pnpm typecheck` | TypeScript 类型检查 |
| `pnpm test` | 单元与集成测试（在 Electron 自带 Node 下运行，支持 `pnpm test <路径>`） |
| `pnpm e2e` | 构建后用 Playwright 驱动真实 Electron（独立临时数据目录、假密钥后端、阻断外网） |
| `pnpm e2e:packaged` | 对 `dist/` 真实打包产出的 `.app` 运行隔离端到端校验 |
| `pnpm build` | Main / Preload / Renderer 生产构建 |
| `pnpm run pack` | 打当前平台安装包，输出至 `dist/` |
| `pnpm native:check` | 校验 `better-sqlite3` 的 Electron 原生 ABI，必要时自动重建 |

测试统一运行在 Electron 自带 Node 环境（避免原生模块 ABI 冲突），请勿直接运行 `pnpm exec vitest`。自动化测试只使用 Mock 或本地夹具，不发起真实付费请求，详见 [验证规则](docs/VALIDATION.md)。

### 隔离试用（不触碰正式数据）

```bash
pnpm trial
```

`pnpm trial` 会构建最新源码并用独立数据目录启动（macOS：`~/Library/Application Support/ai-roundtable-trial`），确保不读写正式数据库。如需清理试用目录，可运行 `pnpm trial:reset`（预览）或 `pnpm trial:reset --yes`（确认删除）。

### 数据库升级演练

升级前可用 `sqlite3 "<正式库>" ".backup '/tmp/copy.db'"` 生成独立副本，再执行 `pnpm rehearse:upgrade /tmp/copy.db` 在临时目录无损演练迁移；脚本只读输入文件，并拒绝直接指向正式或试用数据目录。

## 工程文档

[V1 规格](SPEC.md) · [工程规范](AGENTS.md) · [变更记录](CHANGELOG.md) · [任务清单](tasks/README.md) · [状态看板](docs/STATUS.md) · [接口登记](docs/CONTRACTS.md) · [架构决策](docs/DECISIONS.md) · [设计规范](docs/DESIGN_GUIDELINES.md)

## 许可证 / License

**MIT。** 全文见 [LICENSE](LICENSE)。软件本身免费开源，用户自备模型服务 API Key 并自行承担厂商调用费用，不引入收费、会员订阅、激活码、商业支付或反盗版机制。macOS 安装包仅做 ad-hoc 签名，不做公证。

**MIT licensed.** See [LICENSE](LICENSE). The software is free and open source; users provide their own model-provider API keys and pay provider fees directly. There are no software fees, subscriptions, activation keys, commercial payments, or DRM. macOS builds are ad-hoc signed and are not notarized.

详见 [发布政策](docs/RELEASE_POLICY.md)。
