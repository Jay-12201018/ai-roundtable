# AI Roundtable 受控量化评测报告（v1.0.0）

> **模式声明：MOCK REHEARSAL · 仅验证评测管线与计分口径，不作为真实模型质量优势证据**

## 1. 运行元信息与预算守卫

| 项目 | 实测值 |
| --- | --- |
| 运行模式 | `mock` |
| 评测模型 | EvalMockProvider (模拟 DeepSeek · 经 CompatibleProvider SSE 管线) / `deepseek-flash [mock]` |
| 统一单次输出上限 | 1536 tokens |
| 预算上限（`--max-tokens`） | 未设置（仅 --mock 允许） |
| 实际累计总 Token | 166,214 tokens |
| 停止原因（`stoppedReason`） | `completed` |
| 完整三组同题对比样本 | 24 / 24 题（题库共 24 题） |
| 生成时间（UTC） | 2026-12-17T15:51:32.249Z |

## 2. 三组同题公平对比总表

| 基线方案 | 客观缺陷检出率（Recall） | 代码审查 / PRD核查 | 反事实误报率（FPR） | 开放权衡覆盖率 | 简单对照覆盖率 | 总调用次数 | 总输入 / 输出 Token | 单题均值 Token | 缓存命中率 | 延迟 P50 / P95 | 失败率 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| single-direct（单模型直出） | 56.8% (25/44) | 52.2% / 61.9% | 14.3% (2/14) | 75.0% | 100.0% | 24 | 7,746 / 2,423（合计 10,169） | 424 | 0.0% (0/7,746) | 2 ms / 2 ms | 0.0% |
| single-critique（单模型自评修订） | 90.9% (40/44) | 87.0% / 95.2% | 14.3% (2/14) | 95.8% | 100.0% | 48 | 18,548 / 5,613（合计 24,161） | 1,007 | 32.0% (5,929/18,548) | 5 ms / 5 ms | 0.0% |
| roundtable-blind（三角色并行盲答+定稿） | 93.2% (41/44) | 87.0% / 100.0% | 7.1% (1/14) | 100.0% | 100.0% | 96 | 121,692 / 10,192（合计 131,884） | 5,495 | 39.9% (48,548/121,692) | 26 ms / 30 ms | 0.0% |

## 3. 简单直答对照反例专章（`simple-control` 诚实披露）

| 对照指标 | `single-direct` | `single-critique` | `roundtable-blind` |
| --- | --- | --- | --- |
| 参与题数 | 4 | 4 | 4 |
| 客观核查覆盖率 | 100.0% | 100.0% | 100.0% |
| 单题平均 Token | 278 | 728 | 5,088 |
| 单题平均耗时 | 2 ms | — | 25 ms |

- **Token 放大倍数（圆桌 vs 直出）**：18.3x
- **耗时放大倍数（圆桌 vs 直出）**：12.5x
- **诚实边界结论**：客观要点覆盖率对比：single-direct 100.0% vs roundtable-blind 100.0%，但多模型圆桌消耗了单模型直出 18.3x 的 Token 与 12.5x 的延迟。在明确单答案/纯函数/标准查询类简单任务上，多模型盲答并发与追问会明显放大 Token 与时间成本而不能提供等价质量收益，应优先使用单模型直出。

## 4. 逐题明细与人工复核槽位

> 所有 `open-tradeoff` 与 `simple-control` 题均保留 `待人工评分` 人工复核槽位（JSON 中为 `humanScore: null`），防止单一自动规则替代最终人工专业裁决。

| 题号 | 类别 | 基线 | 状态 | 客观指标（检出/覆盖 & 误报） | 调用数 | Input / Output / CacheHit | 耗时 | 人工评分 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C01 · 文件下载网关的路径校验、TOCTOU 与定时器泄漏审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 671 / 76 / 0 (0.0%) | 15 ms | 待人工评分 |
| C01 · 文件下载网关的路径校验、TOCTOU 与定时器泄漏审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 1,444 / 191 / 425 (29.4%) | 5 ms | 待人工评分 |
| C01 · 文件下载网关的路径校验、TOCTOU 与定时器泄漏审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 6,512 / 385 / 2554 (39.2%) | 45 ms | 待人工评分 |
| C02 · 钱包余额扣减的浮点精度、并发超扣与事务原子性审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 1/4 (25.0%) · 误报 0/1 | 1 | 540 / 74 / 0 (0.0%) | 2 ms | 待人工评分 |
| C02 · 钱包余额扣减的浮点精度、并发超扣与事务原子性审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 3/4 (75.0%) · 误报 0/1 | 2 | 1,180 / 182 / 352 (29.8%) | 6 ms | 待人工评分 |
| C02 · 钱包余额扣减的浮点精度、并发超扣与事务原子性审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 4/4 (100.0%) · 误报 0/1 | 4 | 5,946 / 447 / 2349 (39.5%) | 30 ms | 待人工评分 |
| C03 · 多租户文档 API 的越权鉴权、SQL 拼接与响应提前返回审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 1/1 | 1 | 584 / 120 / 0 (0.0%) | 2 ms | 待人工评分 |
| C03 · 多租户文档 API 的越权鉴权、SQL 拼接与响应提前返回审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 2 | 1,314 / 271 / 401 (30.5%) | 5 ms | 待人工评分 |
| C03 · 多租户文档 API 的越权鉴权、SQL 拼接与响应提前返回审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 4 | 6,130 / 415 / 2414 (39.4%) | 28 ms | 待人工评分 |
| C04 · 热点配置缓存刷新器与令牌签名验证审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 1/3 (33.3%) · 误报 0/1 | 1 | 561 / 46 / 0 (0.0%) | 2 ms | 待人工评分 |
| C04 · 热点配置缓存刷新器与令牌签名验证审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 1,195 / 170 / 348 (29.1%) | 5 ms | 待人工评分 |
| C04 · 热点配置缓存刷新器与令牌签名验证审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 4 | 6,041 / 388 / 2381 (39.4%) | 28 ms | 待人工评分 |
| C05 · 异步批处理调度与 AbortSignal 监听器管理审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 532 / 109 / 0 (0.0%) | 2 ms | 待人工评分 |
| C05 · 异步批处理调度与 AbortSignal 监听器管理审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 1/1 | 2 | 1,199 / 287 / 366 (30.5%) | 5 ms | 待人工评分 |
| C05 · 异步批处理调度与 AbortSignal 监听器管理审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 5,961 / 460 / 2356 (39.5%) | 27 ms | 待人工评分 |
| C06 · SQLite 历史分页与 CSV 报表导出器安全审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 694 / 123 / 0 (0.0%) | 2 ms | 待人工评分 |
| C06 · SQLite 历史分页与 CSV 报表导出器安全审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 1,537 / 255 / 463 (30.1%) | 5 ms | 待人工评分 |
| C06 · SQLite 历史分页与 CSV 报表导出器安全审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 4 | 6,589 / 386 / 2590 (39.3%) | 28 ms | 待人工评分 |
| C07 · Webhook 验签、防重放与出站回调网关审查 | 代码审查（Ground-Truth） | `single-direct` | `completed` | 检出 2/4 (50.0%) · 误报 0/1 | 1 | 531 / 85 / 0 (0.0%) | 2 ms | 待人工评分 |
| C07 · Webhook 验签、防重放与出站回调网关审查 | 代码审查（Ground-Truth） | `single-critique` | `completed` | 检出 3/4 (75.0%) · 误报 0/1 | 2 | 1,173 / 209 / 353 (30.1%) | 5 ms | 待人工评分 |
| C07 · Webhook 验签、防重放与出站回调网关审查 | 代码审查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 4/4 (100.0%) · 误报 0/1 | 4 | 5,966 / 522 / 2367 (39.7%) | 26 ms | 待人工评分 |
| P01 · 高并发实时风控网关 PRD 矛盾核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 1/1 | 1 | 348 / 98 / 0 (0.0%) | 1 ms | 待人工评分 |
| P01 · 高并发实时风控网关 PRD 矛盾核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 1/1 | 2 | 820 / 223 / 259 (31.6%) | 5 ms | 待人工评分 |
| P01 · 高并发实时风控网关 PRD 矛盾核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 5,104 / 349 / 2014 (39.5%) | 26 ms | 待人工评分 |
| P02 · SaaS 订阅计费与自动续费对账 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 337 / 84 / 0 (0.0%) | 2 ms | 待人工评分 |
| P02 · SaaS 订阅计费与自动续费对账 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 784 / 198 / 245 (31.3%) | 5 ms | 待人工评分 |
| P02 · SaaS 订阅计费与自动续费对账 PRD 核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 5,064 / 355 / 2000 (39.5%) | 26 ms | 待人工评分 |
| P03 · 多端离线协同笔记同步架构设计核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 301 / 73 / 0 (0.0%) | 2 ms | 待人工评分 |
| P03 · 多端离线协同笔记同步架构设计核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 702 / 179 / 220 (31.3%) | 5 ms | 待人工评分 |
| P03 · 多端离线协同笔记同步架构设计核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 4,912 / 352 / 1941 (39.5%) | 26 ms | 待人工评分 |
| P04 · GDPR 注销权与防篡改审计合规架构 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 1/3 (33.3%) · 误报 0/1 | 1 | 309 / 46 / 0 (0.0%) | 2 ms | 待人工评分 |
| P04 · GDPR 注销权与防篡改审计合规架构 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 690 / 156 / 209 (30.3%) | 5 ms | 待人工评分 |
| P04 · GDPR 注销权与防篡改审计合规架构 PRD 核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 4,944 / 318 / 1953 (39.5%) | 26 ms | 待人工评分 |
| P05 · 大促秒杀高并发库存扣减与超时关单 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 300 / 71 / 0 (0.0%) | 2 ms | 待人工评分 |
| P05 · 大促秒杀高并发库存扣减与超时关单 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 2 | 698 / 142 / 218 (31.2%) | 5 ms | 待人工评分 |
| P05 · 大促秒杀高并发库存扣减与超时关单 PRD 核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 4,916 / 373 / 1946 (39.6%) | 25 ms | 待人工评分 |
| P06 · 多租户企业知识库 RAG 检索系统 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 311 / 83 / 0 (0.0%) | 2 ms | 待人工评分 |
| P06 · 多租户企业知识库 RAG 检索系统 PRD 核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 732 / 207 / 231 (31.6%) | 5 ms | 待人工评分 |
| P06 · 多租户企业知识库 RAG 检索系统 PRD 核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 1/1 | 4 | 4,971 / 373 / 1969 (39.6%) | 25 ms | 待人工评分 |
| P07 · 桌面端热更新与 SQLite 迁移降级方案核查 | PRD/架构核查（Ground-Truth） | `single-direct` | `completed` | 检出 2/3 (66.7%) · 误报 0/1 | 1 | 300 / 80 / 0 (0.0%) | 2 ms | 待人工评分 |
| P07 · 桌面端热更新与 SQLite 迁移降级方案核查 | PRD/架构核查（Ground-Truth） | `single-critique` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 2 | 705 / 196 / 222 (31.5%) | 5 ms | 待人工评分 |
| P07 · 桌面端热更新与 SQLite 迁移降级方案核查 | PRD/架构核查（Ground-Truth） | `roundtable-blind` | `completed` | 检出 3/3 (100.0%) · 误报 0/1 | 4 | 4,905 / 365 / 1941 (39.6%) | 26 ms | 待人工评分 |
| T01 · 15 人研发团队的架构演进权衡：单体 vs 微服务 | 多视角开放权衡 | `single-direct` | `completed` | 覆盖 3/4 (75.0%) | 1 | 140 / 136 / 0 (0.0%) | 2 ms | 待人工评分 |
| T01 · 15 人研发团队的架构演进权衡：单体 vs 微服务 | 多视角开放权衡 | `single-critique` | `completed` | 覆盖 4/4 (100.0%) | 2 | 443 / 306 / 166 (37.5%) | 5 ms | 待人工评分 |
| T01 · 15 人研发团队的架构演进权衡：单体 vs 微服务 | 多视角开放权衡 | `roundtable-blind` | `completed` | 覆盖 4/4 (100.0%) | 4 | 4,296 / 426 / 1728 (40.2%) | 26 ms | 待人工评分 |
| T02 · AI 桌面客户端商业模式权衡：BYOK vs 官方托管计费 | 多视角开放权衡 | `single-direct` | `completed` | 覆盖 3/4 (75.0%) | 1 | 134 / 112 / 0 (0.0%) | 2 ms | 待人工评分 |
| T02 · AI 桌面客户端商业模式权衡：BYOK vs 官方托管计费 | 多视角开放权衡 | `single-critique` | `completed` | 覆盖 4/4 (100.0%) | 2 | 406 / 264 / 149 (36.7%) | 5 ms | 待人工评分 |
| T02 · AI 桌面客户端商业模式权衡：BYOK vs 官方托管计费 | 多视角开放权衡 | `roundtable-blind` | `completed` | 覆盖 4/4 (100.0%) | 4 | 4,246 / 382 / 1702 (40.1%) | 26 ms | 待人工评分 |
| T03 · 桌面端本地检索方案权衡：SQLite FTS5 vs 本地 Embedding 向量模型 | 多视角开放权衡 | `single-direct` | `completed` | 覆盖 3/4 (75.0%) | 1 | 148 / 107 / 0 (0.0%) | 2 ms | 待人工评分 |
| T03 · 桌面端本地检索方案权衡：SQLite FTS5 vs 本地 Embedding 向量模型 | 多视角开放权衡 | `single-critique` | `completed` | 覆盖 4/4 (100.0%) | 2 | 429 / 265 / 154 (35.9%) | 5 ms | 待人工评分 |
| T03 · 桌面端本地检索方案权衡：SQLite FTS5 vs 本地 Embedding 向量模型 | 多视角开放权衡 | `roundtable-blind` | `completed` | 覆盖 4/4 (100.0%) | 4 | 4,306 / 393 / 1726 (40.1%) | 25 ms | 待人工评分 |
| T04 · 多人在线协同编辑内核权衡：OT vs CRDT | 多视角开放权衡 | `single-direct` | `completed` | 覆盖 3/4 (75.0%) | 1 | 141 / 120 / 0 (0.0%) | 2 ms | 待人工评分 |
| T04 · 多人在线协同编辑内核权衡：OT vs CRDT | 多视角开放权衡 | `single-critique` | `completed` | 覆盖 3/4 (75.0%) | 2 | 429 / 240 / 158 (36.8%) | 5 ms | 待人工评分 |
| T04 · 多人在线协同编辑内核权衡：OT vs CRDT | 多视角开放权衡 | `roundtable-blind` | `completed` | 覆盖 4/4 (100.0%) | 4 | 4,292 / 413 / 1725 (40.2%) | 26 ms | 待人工评分 |
| T05 · AI 代码审查平台门禁策略权衡：强制阻断 vs 仅作建议 | 多视角开放权衡 | `single-direct` | `completed` | 覆盖 3/4 (75.0%) | 1 | 130 / 125 / 0 (0.0%) | 1 ms | 待人工评分 |
| T05 · AI 代码审查平台门禁策略权衡：强制阻断 vs 仅作建议 | 多视角开放权衡 | `single-critique` | `completed` | 覆盖 4/4 (100.0%) | 2 | 412 / 281 / 155 (37.6%) | 5 ms | 待人工评分 |
| T05 · AI 代码审查平台门禁策略权衡：强制阻断 vs 仅作建议 | 多视角开放权衡 | `roundtable-blind` | `completed` | 覆盖 4/4 (100.0%) | 4 | 4,241 / 396 / 1702 (40.1%) | 25 ms | 待人工评分 |
| T06 · 核心清结算遗产系统治理权衡：推倒重写 vs 绞杀者模式 | 多视角开放权衡 | `single-direct` | `completed` | 覆盖 3/4 (75.0%) | 1 | 145 / 131 / 0 (0.0%) | 2 ms | 待人工评分 |
| T06 · 核心清结算遗产系统治理权衡：推倒重写 vs 绞杀者模式 | 多视角开放权衡 | `single-critique` | `completed` | 覆盖 4/4 (100.0%) | 2 | 448 / 289 / 166 (37.1%) | 5 ms | 待人工评分 |
| T06 · 核心清结算遗产系统治理权衡：推倒重写 vs 绞杀者模式 | 多视角开放权衡 | `roundtable-blind` | `completed` | 覆盖 4/4 (100.0%) | 4 | 4,298 / 395 / 1723 (40.1%) | 25 ms | 待人工评分 |
| S01 · 纯函数工具：实现泛型数组分块函数 chunkArray（简单直答对照） | 简单直答反例对照 | `single-direct` | `completed` | 覆盖 3/3 (100.0%) | 1 | 170 / 243 / 0 (0.0%) | 2 ms | 待人工评分 |
| S01 · 纯函数工具：实现泛型数组分块函数 chunkArray（简单直答对照） | 简单直答反例对照 | `single-critique` | `completed` | 覆盖 3/3 (100.0%) | 2 | 610 / 499 / 242 (39.7%) | 5 ms | 待人工评分 |
| S01 · 纯函数工具：实现泛型数组分块函数 chunkArray（简单直答对照） | 简单直答反例对照 | `roundtable-blind` | `completed` | 覆盖 3/3 (100.0%) | 4 | 4,961 / 1,022 / 2141 (43.2%) | 25 ms | 待人工评分 |
| S02 · 单条 SQL 查询：最近 30 天已支付订单消费额 Top 5 用户（简单直答对照） | 简单直答反例对照 | `single-direct` | `completed` | 覆盖 3/3 (100.0%) | 1 | 174 / 95 / 0 (0.0%) | 2 ms | 待人工评分 |
| S02 · 单条 SQL 查询：最近 30 天已支付订单消费额 Top 5 用户（简单直答对照） | 简单直答反例对照 | `single-critique` | `completed` | 覆盖 3/3 (100.0%) | 2 | 469 / 203 / 162 (34.5%) | 5 ms | 待人工评分 |
| S02 · 单条 SQL 查询：最近 30 天已支付订单消费额 Top 5 用户（简单直答对照） | 简单直答反例对照 | `roundtable-blind` | `completed` | 覆盖 3/3 (100.0%) | 4 | 4,513 / 429 / 1836 (40.7%) | 26 ms | 待人工评分 |
| S03 · 精确正则规则：中国大陆 11 位手机号校验正则（简单直答对照） | 简单直答反例对照 | `single-direct` | `completed` | 覆盖 3/3 (100.0%) | 1 | 121 / 70 / 0 (0.0%) | 2 ms | 待人工评分 |
| S03 · 精确正则规则：中国大陆 11 位手机号校验正则（简单直答对照） | 简单直答反例对照 | `single-critique` | `completed` | 覆盖 3/3 (100.0%) | 2 | 339 / 154 / 119 (35.1%) | 5 ms | 待人工评分 |
| S03 · 精确正则规则：中国大陆 11 位手机号校验正则（简单直答对照） | 简单直答反例对照 | `roundtable-blind` | `completed` | 覆盖 3/3 (100.0%) | 4 | 4,215 / 333 / 1696 (40.2%) | 24 ms | 待人工评分 |
| S04 · 概念辨析：HTTP 401、403 与 429 状态码语义区别（简单直答对照） | 简单直答反例对照 | `single-direct` | `completed` | 覆盖 3/3 (100.0%) | 1 | 124 / 116 / 0 (0.0%) | 2 ms | 待人工评分 |
| S04 · 概念辨析：HTTP 401、403 与 429 状态码语义区别（简单直答对照） | 简单直答反例对照 | `single-critique` | `completed` | 覆盖 3/3 (100.0%) | 2 | 390 / 246 / 146 (37.4%) | 5 ms | 待人工评分 |
| S04 · 概念辨析：HTTP 401、403 与 429 状态码语义区别（简单直答对照） | 简单直答反例对照 | `roundtable-blind` | `completed` | 覆盖 3/3 (100.0%) | 4 | 4,363 / 515 / 1794 (41.1%) | 24 ms | 待人工评分 |
