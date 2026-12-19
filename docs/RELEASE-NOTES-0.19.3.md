# Metona Ollama Desktop 0.19.3 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（网络搜索与网页抓取深度测试与缺陷修复）  
> 基线：0.19.2（功能提交 `2293f6a`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复与增强内容

本版聚焦 `web_search` / `web_fetch` / SearXNG / safe-http，共 6 组改动：

### ① SearXNG 认证与配置

- 支持 Bearer Token 与 Basic `账号:密码`（自动 Base64）；`authType` 大小写/空白规范化、密钥 trim，日志不输出密钥。
- 兼容实例地址误填 `/search` 后缀或尾部斜杠，自动规范化根地址；非法协议/内嵌凭据给出明确错误。
- 引擎列表自动 trim、去空项（如 `google , bing ,,` → `google,bing`）。
- 401/403 返回“认证失败：请检查 Basic 账号:密码 或 Bearer Token 配置”提示。
- SearXNG 设置保存时规范化 URL；Key 仅加载内存未持久化时给出 warning 提示。

### ② SearXNG 搜索结果解析

- 标题/摘要移除内联 HTML 标签并解码 HTML 实体（含 Unicode 码点），合并空白。
- 只保留 http/https 且不含内嵌账号密码的结果 URL；过滤 `javascript:`、相对链接等危险/无效项。
- URL 去重保留路径与查询大小写，仅统一协议/主机大小写、默认端口、fragment 与尾部斜杠。
- 容忍 `null`/字符串结果项、非数组 `unresponsive_engines`；非法顶层或 `results` 非数组返回明确结构错误。
- 空结果附带不可用引擎原因（如 `brave: HTTP error; google: access denied`），便于排查上游限流。
- 稀疏分页（单页少于 5 条）继续翻页，直到无新结果或达到上限，不再过早截断。
- HTML 模式按响应 charset 解码（GBK 等不乱码）。

### ③ web_fetch

- URL 自动 trim 并通过 `new URL` 规范化协议大小写与主机；仍拒绝非 http/https 与内嵌凭据。
- Content-Type 判定大小写不敏感（支持 `Text/HTML` 等）。
- 空 Content-Type 时嗅探常见 HTML 片段（`<!doctype html>/html/head/body/meta/title/div/p/article/section`）并转文本。
- charset 支持单引号/双引号/空白；解码后去除 UTF-8 BOM。
- `max_chars` 小数向下取整，负数视为不截断。

### ④ 内置四引擎搜索

- Bing / 百度 / 搜狗 / 360 全部改走 `safe-http`：整包超时（含读取正文）、4MB 响应上限、逐跳重定向校验与 DNS pin。
- 内置引擎响应按 charset 解码（GBK 页面不再乱码）。
- 搜狗支持相对 `/link?url=` 跳转结果（仍跳过自身链接）；Bing 兼容带额外 class 的 `b_algo`；百度 `data-url` 解码实体。
- 统一 URL 规范化去重；缓存键加入 `enhance_snippets`，避免关闭/开启摘要增强互相污染缓存。
- 查询 trim；`max_results` 非法值回退默认并限制 1–30；`fetch_top` 整数化。

### ⑤ safe-http SSRF 与认证头安全

- 跨域重定向剥离 `Authorization` / `Cookie` / `Proxy-Authorization`，同源重定向保留，自定义头透传。
- IPv6 私网判定支持展开/压缩形式：IPv4-mapped、IPv4-compatible、IPv4-translated、NAT64、ULA、link-local、multicast、documentation、zone-id，防止畸形 IPv6 绕过 SSRF 检查。
- 拒绝 `localhost.` 尾部点与 `.home.arpa` 等本地域名；`browser` 子请求/导航校验复用 `validateSafeUrl`，与主传输层一致。

### ⑥ HTML 工具

- 数字实体使用 `String.fromCodePoint` 支持 BMP 之外 Unicode 码点（`&#x1F600;` → 😀），非法码点/代理项保持原样，不再错误截断。

---

## 2. 真实实例验证

使用提供的 SearXNG 实例（Basic `账号:密码`）进行了临时端到端验证（凭据仅环境变量注入，未写入仓库或日志）：

- JSON API Basic 认证返回 HTTP 200；
- 指定 `engines=bing` 时返回有效结果；默认引擎不可用时给出具体不可用原因；
- `handleWebSearch` 搜索并自动抓取首个页面成功；
- `handleWebFetch` 抓取公网页面成功。

---

## 3. 测试

新增 33 项通过测试：

- `tests/main-tools-web.test.ts`：SearXNG 认证/规范化/清洗/去重/分页/结构/错误诊断/HTML GBK；内置引擎相对链接/Bing class/GBK；web_fetch URL/Content-Type/charset/BOM/HTML 嗅探/max_chars/404。
- `tests/security-safe-http.test.ts`：IPv6 展开/mapped/compatible/NAT64/zone-id、local 域名尾部点、跨域剥离认证头与同源保留。
- `tests/html-utils.test.ts`：Unicode 数字实体与非法码点。
- `tests/ui-components-panels.test.ts`：SearXNG 保存 URL 规范化与 Key 未持久化提示。

验证基线：

- 单元测试：96 个文件，2234 passed / 2 skipped
- 单元覆盖率：statements 94.41% / branches 85.58% / functions 95.35% / lines 95.87%
- E2E：12 passed
- 合并覆盖率：statements 97.94% / branches 86.78% / functions 95.97% / lines 98.34%
- `format:check`、`lint`、`typecheck`、`check:no-temperature`、build 全部通过。

---

## 4. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.3.exe` | `2bd162c773f2ae2fc73af1a53a7988506e98a0e1cdb0d3f9f5c41ca794077669` |
| Linux x64 | `Metona.Ollama.v0.19.3-x86_64.AppImage` | `8d12a44f85ba5243b6bad056fcffa9c99b1764d4467f4c40c5142869c8cc51be` |
| Linux x64 | `metona-ollama_0.19.3_amd64.deb` | `881c7b5b53a0849aa5bdc8eb539f05a69ac2e9694a49781ec47a85e16a2898d4` |
| macOS x64 | `Metona.Ollama.v0.19.3-mac-x64.zip` | `22bccd4b8c6df4c97dc3d7f97701d9619fe1db09f969e2e298123cb664261763` |
| macOS arm64 | `Metona.Ollama.v0.19.3-mac-arm64.zip` | `43ec007ddc81fc01f10f44cdde71cb70e283ee9fb1a01cb478bc7d440ea96b0b` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 5. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 0.18.x / 0.19.x 设置格式兼容，无新增设置键；`searxng_url` 保存时会自动去掉误填的 `/search` 后缀。
- `.metona` 文件头保持 `METONA3\0`，payload 仍为 `backupVersion: 4`。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。

---

## 6. 已知限制

- SearXNG 上游引擎可用性取决于实例本身；部分公共引擎可能被限流/拒绝，错误信息现在会列出不可用引擎原因，可在设置中指定可用引擎（如 `bing`）。
- 部分站点对自动抓取仍会返回 403/Cloudflare 拦截，超出限制或需要登录的页面可能抓取失败。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 7. 升级步骤

1. 直接安装 0.19.3 覆盖 0.19.2。
2. 已有 SearXNG 配置继续有效；如地址带 `/search` 后缀，保存或搜索时会自动规范化。
3. 推荐在 SearXNG 配置中按实例要求选择 Bearer 或 Basic，并填写账号:密码；如默认引擎经常被限流，可在“搜索引擎”中显式指定可用引擎。
