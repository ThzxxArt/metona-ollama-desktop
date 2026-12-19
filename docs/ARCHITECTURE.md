# 架构说明（0.19.6）

## 1. 分层

```text
Renderer（sandbox + CSP）
  features/chat · features/settings · features/workspace · dashboard
        │
        └── shared contracts + typed IPC
                    │
              preload.ts（薄白名单）
                    │
Main Process
  OllamaService · SettingsService · DatabaseService(node:sqlite)
  ToolService · McpService · WorkspaceService · MediaService
  SecurityService（path / command / net / secrets / sender）
```

- **Renderer** 不直接访问 LLM、Node、文件系统。
- **Preload** 只暴露领域 API（`ollama`、`db`、`workspace`、`tool`、`mcp`、`media`），不暴露通用 `ipcRenderer`。
- **Main** 统一处理网络、数据库、密钥、工具执行与安全校验。
- **Shared** 存放 contracts 与 zod schemas，主进程与渲染进程共享类型。

## 2. LLM 连接层

```text
src/main/ollama/
  config.ts        # 提供商 / URL 归一化 / 上下文 / 持久化
  secret-store.ts  # Ollama / OpenAI / Anthropic Key 分槽加密
  client.ts        # 统一出口：Ollama NDJSON 或第三方适配器
  errors.ts        # 401/403/404/429/5xx/TLS/网络
src/main/llm/
  openai.ts        # OpenAI Chat Completions / SSE / tools / embeddings
  anthropic.ts     # Anthropic Messages / SSE / tool_use / thinking
  shared.ts        # 消息、工具、图片、认证头转换
  sse.ts           # SSE 解析
  transport.ts     # 超时、取消、错误分类
src/main/ipc/ollama.ts
```

## 2.1 模块拆分

```text
src/main/ipc/
  register.ts  app.ts  ollama.ts  tools.ts  db.ts
  memory.ts    mcp.ts  media.ts   shared.ts
src/main/window-state.ts   # 主窗口 / 退出状态（打破 main ↔ ipc / menu / tray 循环）
src/main/tools/
  command.ts   # run_command
  web.ts       # web_fetch / web_search
  system.ts    # download_file / compress
src/main/tool-handlers-system.ts  # 兼容入口，re-export

src/renderer/services/agent/
  state.ts  runtime.ts  prompt.ts  stream.ts
  tool-planning.ts  trace.ts  stats.ts  types.ts
  states/{init,parsing,executing,observing,reflecting,compressing}.ts
src/renderer/services/context/
  tokenizer.ts  builder.ts  compressor.ts  metrics.ts
  session-summary.ts  checkpoint.ts  types.ts
src/renderer/services/memory/
  search.ts     # 记忆混合检索、Token 预算上下文格式化
  lifecycle.ts  # 去重、容量清理、幂等 TTL 衰减、统计
src/shared/
  memory-format.ts   # MEMORY.md v2 解析/序列化/严格校验（主进程 + 渲染进程共用）
src/renderer/services/tools/
  catalog.ts  validate.ts  format.ts  analytics.ts
src/renderer/services/workspace-state.ts  # 无 UI 依赖的工作空间路径
src/renderer/features/settings/
  connection.ts  data.ts
```


请求路径：

```text
Renderer OllamaAPI
  → preload.metonaDesktop.ollama
  → ipcMain 'ollama:*'
  → main/ollama/client.ts
  → Ollama 本地 / 自建 / Cloud
     或 main/llm/openai.ts / anthropic.ts
  → 统一转换为 OllamaStreamChunk 返回渲染层
```

第三方协议适配原则：

- 渲染层与 Agent Loop 不感知 OpenAI / Anthropic 差异，只消费统一 chunk。
- 工具调用、工具结果、图片、thinking、usage 在 `src/main/llm/shared.ts` 中转换。
- 发送前修复工具消息配对：移除孤立 tool 消息与缺失结果的 `tool_calls`，避免 OpenAI / Anthropic 400。
- 第三方 API Key 只在主进程读取；渲染进程只拿 `hasApiKey`。

流式：

1. `ollama:chat:start` 返回 `streamId`。
2. 主进程每 16ms 合并 chunk，通过 `ollama:chat:chunk` 推送。
3. `ollama:chat:abort` 触发 `AbortController`。
4. 完成/失败通过 `ollama:chat:done` 通知，渲染端清理监听器。

## 3. 数据库

- `node:sqlite` 同步 API + WAL。
- 打开前执行版本兼容检查：`user_version = 180` 保留；旧库/未来版本库/损坏库先完整备份再新建，未来版本备份绝不删除。
- 表：`sessions`、`messages`、`tool_calls`、`settings`、`traces`、`tool_audit`、`memory_embeddings`。
- `PRAGMA foreign_keys = ON`、`busy_timeout = 5000`。
- 旧 `sql.js`、`METONA_DB_ENGINE=sqljs`、IndexedDB fallback 全部删除。

## 4. Agent Loop

保留 8 状态机：

```text
INIT → THINKING → PARSING → EXECUTING → OBSERVING
     → REFLECTING → COMPRESSING → TERMINATED
```

0.18.0 删除：

- Plan Mode 分支、计划确认、`plan_track`、断点续传。
- `AgentMode`、`LoopContext.mode`、`planApproved`、`planRetries`。

上下文管理：

- 手动 `num_ctx`，实际发送用户设置值；模型标称上限仅作参考，可手动超过。
- 最大输出 Token：Ollama `options.num_predict`；OpenAI `max_tokens` / `max_completion_tokens`；Anthropic `max_tokens`。
- 滑动窗口 + LLM 结构化 JSON 摘要。
- 压缩/记忆提取使用 `format` JSON Schema。
- 记忆系统 2.0（0.19）：
  - `src/shared/memory-format.ts` 是 MEMORY.md 格式的单一权威：兼容 0.18 旧条目头，支持可选 `created/updated/pinned/decay/hits/last` 元数据；严格校验重复 ID、畸形标题、未知字段、越界 importance/tags/内容长度与 500 条上限。
  - 主进程 `memory:write` 写入前再次严格校验并原子替换（临时文件 + rename）；`memory:init` 对非法文件使用 `.bak-<ts>` 备份后重建。
  - 检索：中文 bigram + Latin 分词、IDF、标签/短语/模糊匹配；rule / preference / pinned 全局注入；可选 embedding 混合分数；`formatMemoryContext` 支持 Token 预算并按优先级裁剪，注入前清理控制字符与伪造工具边界。
  - 生命周期：TTL 使用 `decayStep` 记录已应用步数（幂等）；pinned 免疫衰减/清理；容量清理综合重要性、年龄与访问频率；`updateEntryById` / `setEntryPinned` / `memory update` 支持编辑与置顶。
  - 自动提取按会话记录对话指纹，避免同一对话重复调用 LLM；`memoryAutoExtract` / `memoryTTLEnabled` 可在设置中开关。
  - 记忆缓存按 epoch 失效：工作空间切换或备份恢复后忽略旧访问统计写回；写入串行化并清理 embedding 缓存；主 Agent 记忆写操作不命中工具缓存并在成功后清理 memory 工具缓存。
  - 0.19.1 深度修复：`parseMemoryMd` / `validateMemoryMd` / `serializeMemoryMd` 统一处理 UTF-8 BOM 与 CRLF；严格校验拒绝条目外杂散内容；序列化清洗标签中的 `|`、`,`、控制字符并裁剪数量/长度；`searchMemory` 在 `limit` 下为查询命中至少保留一半名额，且 `search()` 对空白查询直接返回空；TTL 编辑后进行衰减基线刷新避免历史步数重复扣减；自动提取跳过 `null`/非对象条目并按会话指纹去重、受 `memoryAutoExtract` 服务层开关约束；`memory:init` 在开始初始化前同步丢弃旧缓存，`writeMemoryFromBackup` 写入前后均失效缓存并清访问统计写回；语义检索向量写回增加 embedding epoch 守卫；`memory:init`/`memory:backup` 同毫秒备份路径唯一。
  - 0.19.2 优化与修复：embedding 缓存按条目增量失效——新增或仅 importance/tags/pinned/type 更新不清理向量，正文编辑/删除/批量删除只调用 `db:deleteMemoryEmbeddings` 删除受影响 ID，TTL 仅移除过期条目 ID，缺失按 ID 删除能力或删除失败时回退全量清理，`clearAll`/备份恢复/工作空间切换（`initMemoryFile({ resetEmbeddings: true })`）清空全局 embedding 缓存（数据库缓存无工作空间列，避免相同 ID 跨空间或恢复后旧 ID 误命中）；缺失向量最多 4 路并发调用 `/api/embed`（单条失败不影响其他条目）；第 11 条之后的 rule/preference/pinned 仍参与关键词评分；`formatMemoryContext` 按 ID 去重并跳过空白；标签参与安全扫描并统一以 `untagged` 作为空标签回退；面板添加支持标签输入；memory 工具 search limit 钳制 1-50。
  - 0.19.3 网络搜索与抓取：`web_fetch` 与内置四引擎统一经 `safe-http`（整包超时、4MB 上限、逐跳重定向、字符集解码）；`safe-http` 跨域重定向剥离 Authorization/Cookie/Proxy-Authorization，并补齐 IPv6 展开/IPv4-mapped/IPv4-compatible/NAT64/zone-id 私网判定；SearXNG 根地址/引擎列表/authType/authKey 规范化，JSON payload 严格校验、结果去 HTML 标签+实体解码、仅保留 http/https 且无内嵌凭据 URL、按 host 小写+路径大小写保留去重、稀疏分页继续翻页、空结果附带不可用引擎原因、401/403 认证提示；`web_fetch` 接受大小写 Content-Type、空类型 HTML 嗅探、单/双引号 charset、BOM 去除；HTML 数字实体支持完整 Unicode 码点；SearXNG 设置保存规范化 URL 并提示 Key 未持久化。
  - 0.19.4 搜索与抓取优化：SearXNG JSON 结果接入共享 5 分钟 LRU 缓存（key 包含 baseUrl/query/effectiveMax/timeRange/engines/language/safesearch，缓存命中保留 engineStats 与 `[缓存]` 标记）；SearXNG 默认语言修正为空（自动检测）；`htmlToMarkdown` 先提取 `<pre>` 代码块为占位符再处理内联 `<code>`，还原时保留缩进且不重复反引号；`computeRelevance` 支持单字中文与数字词；`web_fetch extract_mode` 大小写不敏感；SearXNG 保存成功显示 toast。
  - 0.19.5 搜索与抓取增强：自动抓取详情页增加 5 分钟 LRU 内容缓存（最多 100 条，tryFetchOne 命中不再请求页面）；`web_fetch` 对重定向后解析到内网/禁止访问/非法协议/内嵌凭据等安全错误立即失败（不重试、不回退浏览器）；HTTP 403/429/502/503、超时、最终网络错误写入 lastError，浏览器回退失败时保留具体原因；短拦截页只尝试一次浏览器回退；空 Content-Type HTML 嗅探返回 `text/html`；SearXNG 旧明文 Key 仅在 `setSearchKey` 报告持久化成功时清除 SQLite（主进程迁移与渲染层加载两端修复），持久化失败保留旧值供下次启动重试。
  - 0.19.6 搜索与抓取缺陷修复：SearXNG JSON 模式在实例返回 0 条且 `unresponsive_engines` 非空（或首页 HTTP 5xx/网络异常）时自动回退内置四引擎，结果标记 `_fallback_from='searxng'`/`_fallback_reason` 并在 `engine_stats`/`formatted`/日志标注；按配置指纹对故障实例进入 60 秒冷却，冷却期内后续查询直接使用内置引擎，配置变化立即解除，到期自动重试 SearXNG；401/403 认证失败与地址/结构配置错误不回退；`decodeResponseText` 增加 UTF-16 BOM 与 HTML `<meta>`/XML 编码嗅探（响应头显式 UTF-8 优先），`web_fetch` 空 Content-Type HTML 嗅探覆盖前置注释与常见标签；浏览器回退 `retries` 记录实际重试次数；错误分类将搜索无结果/不可用引擎/认证失败/地址配置及抓取参数确定性错误归为不可重试。

上下文预算（0.18.11）：

- OBSERVING 的工具消息上限、截断阈值、归档/诊断/检查点/临时消息清理周期集中在 `agent/harness-budget.ts`。
- 压力分级：low 80 / medium 60 / high 40 / critical 30 条工具消息；high/critical 才截断旧工具结果（5000/3000 字符）。
- 工具消息裁剪后重新计算压力，后续截断与合并使用最新快照。
- 归档与截断保留最近尾部消息，避免破坏当前工具调用链。

Harness 提示词分层（0.18.9）：

```text
行为文件（SOUL/AGENTS）
  → 稳定区：安全边界 → Harness 执行协议 → 环境 → 日期
  → 动态区：记忆 → 历史摘要 → 工作空间 → 运行时状态
  → 用户消息
```

- 所有内置提示词集中在 `agent/prompt-registry.ts`：Harness 协议、压缩、记忆提取、子代理。
- 稳定区靠前、动态区靠后，扩大 LLM Prefix Caching 复用。
- 模型空响应时只注入一次 Harness 继续提示，避免空转。
- 修改/命令执行后没有成功验证时，只注入一次验证提醒（`[Harness 验证检查]`），要求先 read_file/diff/测试再结束。
- 相同工具 + 相同参数连续失败 2 次后，只注入一次失败恢复提醒（`[Harness 失败恢复]`），要求换参数/方案或说明阻塞。
- 工具缓存按 INIT + TTL 管理；工作区写操作后立即清理 read/list/search/diff 路径缓存，写后读执行真实工具。
- 工具结果统一走 `services/tool-result-envelope.ts`：转义文件/网页/命令输出中的伪造 `TOOL_RESULT_START/END` 边界，防止提前关闭信封。
- 历史构建只为有结果的 `tool_call` 注入 `tool_calls`，缺失结果的调用与空 assistant 不进入历史。
- 子代理工具调用按 provider `index` 聚合，同轮同名调用分别执行；工具执行期间中止返回“子任务执行已中止”。
- 子代理上下文按 `num_ctx` 的 80% 裁剪最旧 assistant/tool 组，保留 system、初始 task 与最近两组。
- `spawn_task` 属于副作用工具：工具层超时跟随子代理超时，结果不缓存，成功后清理主 Agent 路径缓存。
- `limited_write` / `full_write` 的 `spawn_task` 成功后进入 Harness 验证闭环；`readonly` 不触发。
- 工具消息裁剪按位置精简 `tool_calls`，只删除被裁结果对应的调用，避免孤立 tool 消息。
- 子代理失败结果保留 `run_command`/`git` 的 stdout/stderr/exitCode，并统一走 8000 字符截断。
- 工具调用记录 `durationMs`，结果头、Agent metrics 与工具审计使用真实耗时；历史旧数据无耗时时显示“未知”。
- 流式异常与看门狗终止标记 `loopFailed`，跳过会话摘要并立即清理记忆提取 timer。
- 度量历史内存、localStorage 与备份恢复统一保留最近 100 条；重复 load 不叠加。
- 度量备份恢复保留工具调用名称、状态与耗时，热力图和成功率按真实调用计算。
- `runAgentLoop` 写入 `_lastUserMessage`，会话摘要与检查点使用当前用户目标。
- ChatDB 解析 `images`/`tool_calls` 使用容错 JSON，单条损坏不再导致会话加载失败。
- 工具信封名称清理引号/换行/尖括号，MCP 工具名不会破坏 `name` 属性。
- 会话目标存入 `LoopContext.userGoal`，摘要与检查点不再受新 run 全局目标覆盖。
- 工具结果截断不修改原始嵌套对象；最大轮次/最终空响应不写摘要；摘要回退到最近非空 assistant。
- 工具结果归档重新封装完整信封；head/tail 截断补齐缺失边界；归档判断幂等。
- 同轮并发工具卡片按名称 + 参数指纹匹配；DOM 丢失时同步内存卡片；Agent 回调使用原始 call。
- SQLite 同时间戳消息按 rowid 插入顺序返回；会话摘要读取校验数组、过滤非法项并限制 10 条。
- 旧 run 中止后的工具结果不写缓存、不清路径缓存、不更新写文件指纹、不执行 post_tool Hook。
- `/retry` 支持跨会话归属、中止保存 partial、空文本但有工具/思考/统计时入库，且不关闭新 run 的流式状态。
- 手动压缩期间禁止同会话发送；旧会话压缩完成不重建新会话 DOM；压缩/撤销保存失败不阻断内存操作。
- 历史面板搜索/翻页/会话点击只应用最新响应；加载失败降级提示；`/undo` 保存期间切换会话不重建新会话 DOM。
- Agent 与 `/retry` 切换会话后不再写新会话 DOM/工具卡片；模型能力检测旧响应不覆盖新选择。
- Header 连接状态/版本/运行模型只应用最新响应；模型名转义；API 不可用时清除旧状态。
- 已保存模型暂不在模型列表时补占位选项，避免选择被覆盖为空。
- `/retry` 预保存失败仍继续；记忆/MCP 列表只应用最新响应；记忆删除与历史删除/导出失败有提示。
- MCP 加载/切换/删除/添加失败、工具模式保存失败、SearXNG 开关/配置保存失败均有反馈或回滚。
- 并发 `loadModels` 只应用最新列表；清空历史、读取连接配置、工作空间切换、SearXNG 打开加载失败均有提示或恢复。
- 提示词缓存优先：系统提示仅保留稳定内容；日期/记忆/摘要/工作空间/运行时状态在 user 尾巴；预算内保留完整历史；MCP 工具按名称排序。
- 记忆写入失败不污染缓存；add/replace 克隆后持久化；clearAll 清 embedding；访问统计写回读取锁内最新缓存。
- 路径依赖解析相对/绝对与 Windows 大小写；同批重复只读共享执行；备份导出/导入错误与主题确认一致；文本工具参数必须为对象。
- `run_command` 独占批次；`diff` 路径参与依赖；子代理预中止与高风险命令单次确认；视频帧附件随消息持久化/恢复/导入。
- 消息附件持久化文件内容/API 内容；删除/清空/导入重置消息追踪；写类 git 独占批次；记忆访问统计只记录返回项。
- 压缩哈希使用完整内容；消息合并保留图片/thinking/tool_name；非法 numCtx 安全返回；无 system 输入不再生成空 system；每次 run 重置 token 趋势。
- 非法 num_ctx 回退默认；metrics 严格 runId 归属；轨迹降级存储重建非数组；MEMORY.md 校验重复 ID 且 ID 不冲突；摘要备份恢复规范化。
- 0.19.0 Memory v2：共享格式严格校验 + 主进程原子写入；Token 预算注入；幂等 TTL + 置顶保护；搜索/筛选/编辑/置顶记忆面板；会话去重自动提取；记忆生命周期设置；备份恢复格式校验与缓存失效。
- 0.19.1 记忆 v2 深度修复：BOM/CRLF/条目外杂散内容格式边界、危险标签清洗、搜索命中名额保护、空白查询短路、自动提取 null/中止/开关、编辑后 TTL 基线、并发与缓存 epoch、备份路径唯一、导入设置刷新与面板失败处理。
- 0.19.2 记忆系统优化：embedding 按条目增量失效与 4 路并发生成；工作空间切换/备份恢复清理全局向量；标签安全扫描与 untagged 回退；第 11 条之后全局记忆可搜索；面板添加标签；search limit 1-50；批量删除 embedding IPC。
- 0.19.3 网络搜索与抓取深度修复：SearXNG 认证/地址/清洗/去重/分页/错误诊断增强；web_fetch 与内置搜索引擎统一 safe-http；跨域重定向剥离认证头与 IPv6 SSRF 加固；Content-Type/charset/BOM/HTML 嗅探与 Unicode 实体修复；SearXNG 配置保存规范化与 Key 持久化提示。
- 0.19.4 搜索与抓取优化增强：SearXNG JSON 结果 5 分钟 LRU 缓存与配置维度缓存键；默认语言自动检测；Markdown `pre/code` 占位符保真；相关性单字中文/数字词；extract_mode 大小写；保存成功提示。
- 0.19.5 搜索与抓取优化修复：自动抓取详情页 5 分钟缓存；web_fetch SSRF 错误立即失败与浏览器回退错误保留；短拦截页单次浏览器尝试；HTML 嗅探 content_type；SearXNG 旧明文 Key 迁移安全清理。
- 0.19.6 搜索与抓取缺陷修复：SearXNG 全部引擎不可用/服务异常自动回退内置四引擎与 60 秒冷却；搜索/抓取确定性错误不重试；HTML meta/XML charset 与 UTF-16 BOM 解码；web_fetch 嗅探扩展与 retries 修正。

## 5. 工具系统

```text
src/renderer/services/tool-registry.ts   # 18 个定义 + 校验 + 调度
src/main/tool-dispatch.ts                # 主进程执行器
src/main/tool-handlers-*.ts              # 文件/系统/Git 实现
```

- `TOOL_DEFINITIONS` 与实际注册表同源。
- `tools-modal.ts` 动态生成工具卡片。
- `MODE_TOOLS` 仅包含写操作：`run_command`、`write_file`、`delete_file`、`edit_file`、`file_transfer`、`download_file`、`compress`。
- 旧工具名不注册、不解析、不保留别名。

## 6. 状态与事件

- 单例 `state`，类型化 slice：`connection`、`chat`、`agent`、`context`、`ui`。
- 组件统一 `initX()` / `disposeX()`，避免全局监听泄漏。
- 跨组件事件使用 `CustomEvent` / 强类型回调，减少直接依赖。

## 7. 安全边界

- `sandbox: true` + CSP + `contextIsolation`。
- IPC 校验发送方（`senderFrame.url` + `webContents.id`）与 zod 入参。
- 路径沙箱、命令拦截、SSRF 防护。
- 日志脱敏：`Authorization`、`api_key`、`token`、`password`。
- API Key 只在主进程 `SecretStore`。

详见 [SECURITY.md](SECURITY.md)。
