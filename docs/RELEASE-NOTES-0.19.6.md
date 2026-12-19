# Metona Ollama Desktop 0.19.6 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（网络搜索与网页抓取缺陷修复）  
> 基线：0.19.5（功能提交 `28b1454`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 背景

启用 SearXNG 后，`web_search` 连续报错且完全不可用：

```text
SearXNG 未返回任何结果，请尝试其他关键词或调整搜索引擎配置
（不可用引擎: brave: HTTP error; duckduckgo: 验证码; google: 拒绝访问; startpage: 解析错误）
```

根因：SearXNG 实例默认启用的通用引擎全部被上游限流/验证码/拒绝访问，实例返回 HTTP 200 + 空结果；应用缺少降级路径，Agent Loop 还把该错误当作 `unknown` 错误重试，导致多次无效请求。

---

## 2. 修复内容

### ① SearXNG 自动回退内置四引擎（核心修复）

- 当 SearXNG JSON 模式返回 0 条结果且存在 `unresponsive_engines`（实例上游引擎整体失效），或实例首页返回 HTTP 5xx / 网络失败时，自动回退到内置四引擎（Bing / 百度 / 搜狗 / 360搜索）继续搜索与自动抓取。
- 回退结果明确标注：
  - `_mode: 'builtin'`、`_fallback_from: 'searxng'`、`_fallback_reason`；
  - `engine_stats.searxng` 与 `formatted` 顶部回退提示；
  - 日志输出 `SearXNG 不可用，回退内置搜索引擎` 及具体原因；
  - IPC 工具摘要显示 `[内置回退]`。
- 回退也失败时返回组合错误（保留不可用引擎原因与 `_searxng_url`）。
- 地址未配置/格式非法、401/403 认证失败、JSON/结构无效属于配置错误，不静默回退，仍返回可操作的明确报错。

### ② SearXNG 故障冷却 60 秒

- 首次回退后按配置指纹进入 60 秒冷却；冷却期内后续查询直接使用内置引擎，不再重复请求故障实例（适配 Agent Loop 工具重试/多轮搜索）。
- 配置变化（实例地址、引擎、格式、语言、安全搜索、认证配置等）立即解除冷却；冷却到期后自动重试 SearXNG。
- 冷却仅保存在主进程内存，指纹只记录是否已配置 Key 的布尔值，不保存 Key 明文。

### ③ 搜索/抓取确定性错误不再重复重试

- 错误分类将以下失败归为永久错误（`shouldRetry=false`）：
  - SearXNG 未配置/地址格式不正确/无效 JSON/结构无效/认证失败；
  - `不可用引擎`、`未返回任何结果`/`未返回结果`、搜索关键词为空；
  - 仅支持 http/https、无效 URL、不支持的内容类型。
- 避免 Agent Loop 对无结果或配置错误再做 500ms 重试与日志刷屏。

### ④ 编码嗅探修复（`decodeResponseText` / `web_fetch`）

- 支持 UTF-16 LE/BE BOM 解码，避免 UTF-16 页面按 UTF-8 解码出现 NUL 乱码。
- 响应头缺少 charset 或 charset 不可用时，从 HTML 前 4KB 嗅探：
  - `<meta charset="gbk">`；
  - `<meta http-equiv="Content-Type" content="text/html; charset=gb2312">`；
  - XML 声明 `<?xml version="1.0" encoding="gbk"?>`。
- 响应头显式 `charset=utf-8` 仍优先，避免被页面内错误 meta 干扰。

### ⑤ HTML 内容嗅探扩展

- 空 Content-Type 时，`web_fetch` 的 HTML 嗅探支持前置注释以及 `<h1>`–`<h6>`、`<main>`、`<header>`、`<footer>`、`<nav>`、`<aside>`、`<form>`、`<table>`、`<ul>`、`<ol>`、`<li>`、`<span>`、`<a>`、`<pre>`、`<code>`、`<blockquote>` 等标签，并返回正确 `content_type: 'text/html'`。

### ⑥ 浏览器回退 retries 计数修正

- `web_fetch` 记录实际 fetch 尝试次数，浏览器回退返回的 `retries` 为实际重试次数（首次 403/429/502/503 直接回退时为 0，`retry=false` 网络失败回退时为 0），不再错误报告 4 或 1。

### ⑦ 设置面板说明

- SearXNG 面板与帮助说明补充：实例默认引擎全部不可用时会自动回退内置搜索引擎并在日志中提示。

---

## 3. 真实实例验证

使用提供的 SearXNG 实例（Basic `账号:密码`，仅通过环境变量注入，未写入仓库/日志/文档）进行临时端到端验证：

- 实例默认引擎返回 `results: []` 与 `unresponsive_engines` 时，`web_search` 自动回退内置四引擎并成功返回结果，自动抓取正常；
- 冷却期内第二次查询直接走内置引擎并标注冷却原因；
- 日志不含认证 Key；
- `handleWebFetch('https://example.com/')` 成功。

---

## 4. 测试与验证基线

新增/扩展测试：

- `tests/main-tools-web.test.ts`：SearXNG 默认引擎全部不可用回退、HTTP 502 回退、60 秒冷却/配置变化/到期重试、401/403 不回退、回退失败组合错误；meta/http-equiv/XML charset、非法响应头回退 meta、UTF-16 BOM、显式 UTF-8 优先；`web_fetch` meta-only GBK、`h1`/注释 HTML 嗅探、retries 计数。
- `tests/agent-safety.test.ts`：搜索/抓取确定性错误分类为永久错误不重试。

验证结果：

- 单元测试：96 个文件，2250 passed / 2 skipped
- 单元覆盖率：statements 94.45% / branches 85.61% / functions 95.46% / lines 95.91%
- E2E：12 passed
- 合并覆盖率：statements 97.96% / branches 86.81% / functions 96.07% / lines 98.36%
- `format:check`、`lint`、`typecheck`、`check:no-temperature`、build 全部通过。

---

## 5. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.6.exe` | `b6e242c374713b8ab87bc4133fc6cb424f9663295a6867f63cdd423dddc51ab7` |
| Linux x64 | `Metona.Ollama.v0.19.6-x86_64.AppImage` | `91ad79d1ab1f9d89a80dd08664d711a338783f52f86998b164e96efc84910645` |
| Linux x64 | `metona-ollama_0.19.6_amd64.deb` | `4122e393085436929cbc6dab4b50c7db50286cafb3bfe17f48f721e87c30c387` |
| macOS x64 | `Metona.Ollama.v0.19.6-mac-x64.zip` | `f05874485afe398e6ff0377fc35c19205a93951feb305158baa167ebc2b21d4d` |
| macOS arm64 | `Metona.Ollama.v0.19.6-mac-arm64.zip` | `8c7ee20c65aecb4f98eab132562ef5cd97ef98f0a730cdb1511559ad282ed078` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 6. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 设置格式与备份 allowlist 不变，无新增设置键。
- `.metona` 文件头保持 `METONA3\0`，`backupVersion: 4` 不变。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。
- SearXNG 搜索缓存与自动抓取缓存仍为进程内 5 分钟 LRU；新增故障冷却为进程内 60 秒。

---

## 7. 已知限制

- SearXNG 回退会直接请求内置四引擎（Bing / 百度 / 搜狗 / 360搜索）；若用户处于受限网络，内置引擎也可能不可用。
- 冷却期内不会尝试 SearXNG；如需立即重试，可修改 SearXNG 配置（如地址/引擎/认证）或重启应用。
- 不同 SearXNG 实例的上游引擎可用性不同；实例本身修复后可自动恢复使用。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 8. 升级步骤

1. 直接安装 0.19.6 覆盖 0.19.5。
2. 已有 SearXNG 设置与认证配置继续有效，无需修改。
3. 再次发起联网搜索：当实例默认引擎仍不可用时，会自动回退内置搜索引擎并在日志提示原因，搜索结果正常返回。
