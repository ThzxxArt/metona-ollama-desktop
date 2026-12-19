# 测试指南（0.19.6）

## 1. 分层

| 层级 | 内容                                                                                                                    | 位置                                                      |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 单元 | URL 归一化、认证头、上下文钳制、卸载策略、备份加解密、18 工具 schema                                                    | `tests/*.test.ts`                                         |
| 工具 | `browser` 9 action、`file_transfer`、`read_file.paths`、`list_directory.format=tree`、`session.action`、工具总数 === 18 | `tests/tools-consolidated.test.ts`                        |
| 契约 | zod IPC schema                                                                                                          | `tests/ipc-contract.test.ts`                              |
| 契约 | 第三方协议工具消息配对修复                                                                                              | `tests/llm-shared.test.ts`                                |
| 回归 | Plan Mode 完全移除、temperature 不存在                                                                                  | `tests/plan-mode-removed.test.ts`、`check:no-temperature` |
| 回归 | IPC 发送方校验覆盖全部通道                                                                                              | `tests/ipc-trust.test.ts`                                 |
| 回归 | SQLite upsert 不级联删除子表                                                                                            | `tests/db-safety.test.ts`                                 |
| 回归 | Harness 上下文预算、验证与重复失败恢复                                                                                  | `tests/agent-harness-budget.test.ts`、`tests/agent-harness-policy.test.ts` |
| 回归 | 工具缓存失效：工作区写操作后清理 read/list/search/diff                                                                  | `tests/agent-tool-planning.test.ts`、`tests/agent-engine-flow.test.ts`    |
| 回归 | 子代理同轮同名工具调用、稀疏 index 与中止结果                                                                            | `tests/agent-sub-agent.test.ts`                           |
| 回归 | 工具结果信封边界转义                                                                                                    | `tests/tool-result-envelope.test.ts`                      |
| 回归 | 历史消息工具配对：缺失结果调用与空 assistant                                                                              | `tests/history-builder.test.ts`                           |
| 回归 | 子代理上下文预算：旧工具往返裁剪与配对保护                                                                                | `tests/sub-agent-context.test.ts`                         |
| 回归 | spawn_task 超时、缓存与工作区失效                                                                                         | `tests/agent-tool-planning.test.ts`、`tests/agent-engine-flow.test.ts` |
| 回归 | 写权限子代理进入验证闭环                                                                                                  | `tests/agent-harness-policy.test.ts`、`tests/agent-states.test.ts` |
| 回归 | 工具消息裁剪按位置精简 tool_calls                                                                                         | `tests/agent-states.test.ts`                              |
| 回归 | 子代理失败命令保留 stdout/stderr/exitCode 并截断                                                                          | `tests/agent-sub-agent.test.ts`                           |
| 回归 | 工具耗时记录与历史耗时展示                                                                                                | `tests/agent-engine-flow.test.ts`、`tests/history-builder.test.ts` |
| 回归 | 失败流式异常/看门狗不写会话摘要                                                                                           | `tests/agent-engine-flow.test.ts`                         |
| 回归 | 度量历史 100 条上限、重复 load 与备份恢复                                                                                 | `tests/agent-services.test.ts`                            |
| 回归 | 度量备份恢复保留工具调用明细                                                                                              | `tests/agent-services.test.ts`                            |
| 回归 | 会话摘要/检查点使用当前用户目标                                                                                           | `tests/agent-engine-flow.test.ts`                         |
| 回归 | 会话读取容忍损坏的 images/tool_calls JSON                                                                                 | `tests/renderer-chat-db.test.ts`                          |
| 回归 | 工具信封名称清理引号/换行/尖括号                                                                                          | `tests/tool-result-envelope.test.ts`                      |
| 回归 | 会话目标存入 LoopContext，旧 run 不受新目标覆盖                                                                           | `tests/agent-engine-flow.test.ts`                         |
| 回归 | 工具结果截断不可变、最大轮次/空响应收尾、摘要回退                                                                          | `tests/tools-modules.test.ts`、`tests/agent-engine-flow.test.ts`、`tests/context-modules.test.ts` |
| 回归 | 工具结果归档/截断信封边界与幂等                                                                                           | `tests/agent-safety.test.ts`、`tests/tool-result-envelope.test.ts`、`tests/agent-states.test.ts` |
| 回归 | 同轮并发工具回调与工作空间卡片关联                                                                                        | `tests/agent-engine-flow.test.ts`、`tests/ui-components-workspace.test.ts` |
| 回归 | SQLite 同时间戳顺序、会话摘要损坏读取                                                                                     | `tests/db-sqlite.test.ts`、`tests/context-modules.test.ts` |
| 回归 | 中止后的跨 run 缓存/Hook 隔离                                                                                             | `tests/agent-engine-flow.test.ts`                         |
| 回归 | `/retry` 跨会话归属、中止与空文本入库                                                                                     | `tests/ui-components-chat.test.ts`                        |
| 回归 | 手动压缩并发保护、跨会话 DOM 与保存失败                                                                                   | `tests/ui-components-chat.test.ts`                        |
| 回归 | 历史面板异步竞态、加载失败与撤销 DOM 归属                                                                                 | `tests/ui-components-chat.test.ts`                        |
| 回归 | Agent/重试 DOM 归属与模型能力检测竞态                                                                                     | `tests/ui-components-chat.test.ts`、`tests/ui-components.test.ts` |
| 回归 | Header 连接/运行模型竞态与模型名转义                                                                                       | `tests/ui-components.test.ts`                        |
| 回归 | 已保存模型缺失时的占位与选择保留                                                                                           | `tests/ui-components.test.ts`                        |
| 回归 | 重试预保存、记忆/MCP 列表竞态与操作失败降级                                                                               | `tests/ui-components-chat.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 设置面板 MCP/工具模式/SearXNG 保存失败反馈                                                                                 | `tests/ui-components.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 设置面板异步失败统一提示与回滚                                                                                             | `tests/ui-components.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 并发模型列表、清空历史、连接配置、工作空间与 SearXNG 打开失败                                                               | `tests/ui-components.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 提示词前缀缓存（动态尾部、预算内全历史、历史上限、MCP 排序）                                                               | `tests/agent-states.test.ts`、`tests/build-context.test.ts`、`tests/history-builder.test.ts`、`tests/agent-tool-registry.test.ts` |
| 回归 | 记忆写入失败缓存一致性、clearAll embedding、web_fetch 超时开关                                                             | `tests/memory-service-io.test.ts`、`tests/agent-tool-planning.test.ts` |
| 回归 | 路径冲突解析、同批重复只读合并、备份导出/主题确认、文本工具参数校验                                                       | `tests/agent-tool-planning.test.ts`、`tests/agent-engine-flow.test.ts`、`tests/backup-v4.test.ts`、`tests/settings-data-branches.test.ts`、`tests/tool-parsing.test.ts` |
| 回归 | 命令独占批次、diff 路径依赖、子代理中止/单次确认、视频帧持久化                                                             | `tests/agent-tool-planning.test.ts`、`tests/agent-sub-agent.test.ts`、`tests/renderer-chat-db.test.ts` |
| 回归 | 文件内容持久化、会话追踪重置、写类 git 独占批次、记忆访问统计、错误模式 LRU                                               | `tests/renderer-chat-db.test.ts`、`tests/agent-tool-planning.test.ts`、`tests/memory-service.test.ts`、`tests/agent-safety.test.ts` |
| 回归 | 压缩哈希完整性、消息合并保真、numCtx 防护、空 system 省略、token 趋势重置                                                   | `tests/context-branches.test.ts`、`tests/context-modules.test.ts`、`tests/agent-states.test.ts` |
| 回归 | 非法 num_ctx 回退、metrics runId、轨迹降级存储、记忆重复 ID/ID 冲突、摘要恢复规范化                                         | `tests/ui-components.test.ts`、`tests/agent-services.test.ts`、`tests/memory-service-io.test.ts`、`tests/context-modules.test.ts` |
| 回归 | Memory v2 共享格式严格校验与主进程原子写入拒绝非法 MEMORY.md                                                              | `tests/memory-v2.test.ts`、`tests/ipc-memory.test.ts`     |
| 回归 | 记忆混合检索、Token 预算注入、幂等 TTL / 置顶保护、编辑/搜索/筛选面板、自动提取会话去重、生命周期设置与备份格式校验        | `tests/memory-v2.test.ts`、`tests/ui-components-panels.test.ts`、`tests/agent-tool-registry.test.ts`、`tests/agent-tool-planning.test.ts` |
| 回归 | Memory v2 深度边界：BOM/CRLF、条目外杂散内容、危险标签、搜索命中名额、空白查询、TTL 编辑基线、提取 null/中止/关闭、并发写、缓存 epoch、语义旧向量写回、初始化前缓存失效 | `tests/memory-v2-deep.test.ts` |
| 回归 | 主进程同毫秒备份唯一、BOM/CRLF init 校验；同批 memory 写不去重、写后清理 memory 缓存；导入设置刷新记忆开关；非法 MEMORY 跳过与布尔 allowlist | `tests/ipc-memory.test.ts`、`tests/agent-engine-flow.test.ts`、`tests/settings-features.test.ts`、`tests/backup-v4.test.ts` |
| 回归 | Memory 0.19.2：embedding 按条目增量失效/回退、4 路并发缺失向量、TTL 精准删 ID、标签安全扫描与 untagged 回退、全局记忆 >10 可搜索、面板添加标签、备份/工作空间清向量、批量删 embedding IPC、search limit 1-50 | `tests/memory-v2-deep.test.ts`、`tests/memory-service-io.test.ts`、`tests/ipc-db.test.ts`、`tests/db-sqlite.test.ts`、`tests/main-preload.test.ts`、`tests/ui-components-panels.test.ts`、`tests/agent-tool-registry.test.ts` |
| 回归 | 网络 0.19.3：SearXNG Basic/Bearer 认证/URL 规范化/结果清洗/危险 URL 过滤/去重大小写/稀疏分页/错误诊断/HTML charset；web_fetch Content-Type/charset/BOM/HTML 嗅探；内置引擎 safe-http 与 GBK；safe-http 跨域剥离认证头与 IPv6/NAT64 SSRF；HTML Unicode 数字实体；SearXNG 配置保存 | `tests/main-tools-web.test.ts`、`tests/security-safe-http.test.ts`、`tests/html-utils.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 网络 0.19.4：SearXNG JSON 5 分钟缓存与配置键隔离、默认语言自动检测；Markdown pre/code 占位符保真；相关性单字中文/数字词；extract_mode 大小写；保存成功提示；safe-http 响应头后正文卡住超时/正文读取中止 | `tests/main-tools-web.test.ts`、`tests/html-utils.test.ts`、`tests/security-safe-http.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 网络 0.19.5：自动抓取详情页缓存、web_fetch 重定向后私网错误快失败、回退失败保留 HTTP/超时/网络错误、短拦截页单次浏览器尝试、HTML 嗅探 content_type、SearXNG 旧明文 Key 仅持久化成功才清理 | `tests/main-tools-web.test.ts`、`tests/ui-components-panels.test.ts` |
| 回归 | 网络 0.19.6：SearXNG 全部引擎不可用/5xx 自动回退内置四引擎、60 秒冷却与配置变化/到期重试、401/403 不回退；HTML meta/XML charset 与 UTF-16 BOM 解码；web_fetch meta-only GBK、h1/注释 HTML 嗅探、retries 计数；搜索/抓取确定性错误不重试 | `tests/main-tools-web.test.ts`、`tests/agent-safety.test.ts` |
| E2E  | Playwright Electron：设置、连接、工具面板                                                                               | `tests/e2e/*.spec.ts`                                     |

## 2. 常用命令

```bash
npm run typecheck
npm test
npm run test:coverage
npm run lint
npm run format:check
npm run check:no-temperature
npm run build
```

E2E（Linux 需要 xvfb）：

```bash
npm run build
xvfb-run -a npm run test:e2e
```

## 3. 当前基线

- 测试文件：96
- E2E 文件：2（`tests/e2e/app.spec.ts` 与 `tests/e2e/layout.spec.ts`）
- 通过：2250（2 skipped，均为平台条件跳过）
- 跳过：2
- 单元覆盖率（全仓 `src/**/*.ts`）：statements 94.45% / branches 85.61% / functions 95.46% / lines 95.91%
- E2E 合并后覆盖率：statements 97.96% / branches 86.81% / functions 96.07% / lines 98.36%

## 4. 覆盖率门槛

CI 对**整个 `src/**/*.ts`** 强制执行 v8 覆盖率门槛，不排除 UI、Electron 入口或工具层：

```text
statements ≥ 85%
lines      ≥ 85%
functions  ≥ 85%
branches   ≥ 85%
```

`vitest.config.ts` 的 include 只有 `src/**/*.ts`，exclude 只有 `**/*.d.ts`。任何文件都不能靠排除来抬高覆盖率。

E2E 覆盖率通过 Playwright `page.coverage` 采集 renderer V8 数据，通过 `NODE_V8_COVERAGE` 采集 Electron main 进程数据；`npm run test:e2e:coverage` 负责采集，`npm run coverage:merge` 负责：

1. 用 source map 把 bundle 覆盖率映射回 `src/**/*.ts`；
2. 以 Vitest 的 statement/branch/function map 为唯一分母，把 E2E 覆盖到的相同源码位置标记为已覆盖（避免 bundle source map 与源码 statement id 不同导致分母翻倍）；
3. 重新执行四项 85% 门槛并生成 `coverage/merged/`。

## 5. 新增测试约定

- 纯函数放 `src/shared/*`，便于在 Node 环境直接测试。
- 不依赖 Electron 的模块优先抽成纯函数。
- Ollama 集成测试使用本地 mock HTTP server，覆盖 NDJSON、401/404/429、abort、卸载。
- 工具测试必须断言 `TOOL_DEFINITIONS.length === 18`。
- 任何新工具合并都要补 schema/action 分支测试。
- 不允许用 `.skip`、排除文件、降低阈值、`v8 ignore` 或删除测试来达标。

## 6. CI

`.github/workflows/ci.yml`：

1. Node 24
2. `npm ci`
3. `npm run lint`
4. `npm run format:check`
5. `npm run check:no-temperature`
6. `npm run typecheck`
7. `npm run test:coverage`（全仓单测门槛）
8. `npm run build`
9. E2E + V8 覆盖率（xvfb）
10. `npm run coverage:merge`（单元 + E2E 合并门槛）
