# Metona Ollama Desktop 0.19.5 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（网络搜索与网页抓取优化增强与缺陷修复）  
> 基线：0.19.4（功能提交 `9aff2af`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 优化与修复内容

### ① 自动抓取详情页缓存

- 新增主进程内存 LRU 详情页缓存：TTL 5 分钟、最多 100 条，仅用于搜索后的自动抓取，不影响显式 `web_fetch` 的新鲜度。
- SearXNG/Builtin 搜索缓存命中后，外层自动抓取相同结果页时直接复用已抓取内容，不再重复请求详情页。
- 缓存键为结果 URL，成功抓取后写入；失败结果不缓存。

### ② web_fetch 安全错误快失败

- 重定向后目标 DNS 解析到内网（`域名 ... 解析到内网地址`）、禁止访问、非法协议、内嵌凭据、无效 URL 等安全错误现在立即返回“安全拦截”失败。
- 不再对这些错误重试 4 次，也不会触发浏览器回退，避免无效网络请求/等待与潜在 SSRF 探测。

### ③ 浏览器回退失败保留具体错误

- HTTP 403/429/502/503 触发浏览器回退后若失败，错误信息保留 `HTTP xxx`。
- 请求超时后浏览器回退失败，保留“请求超时 (Xs)”。
- 最终网络错误（如 ECONNREFUSED）在浏览器回退失败后保留原始错误。
- 短拦截页（文本 <200 字符）只尝试一次浏览器回退，不再二次等待渲染。

### ④ 内容类型修正

- 空 Content-Type 时嗅探为 HTML 并转换文本后，返回的 `content_type` 为 `text/html`，不再误报 `text/plain`。

### ⑤ SearXNG 旧明文 Key 迁移安全

- 修正渲染层 `loadSearxngConfig` 与主进程 `handleWebSearchSearxng`：仅在 `setSearxngKey`/`setSearchKey` 加密持久化成功后清除 SQLite 中的 `searxng_auth_key`。
- 当系统安全存储不可用导致 Key 仅加载到内存时，保留 SQLite 旧值供下次启动重试迁移，避免凭据永久丢失；本次请求仍正常携带旧 Key。

---

## 2. 真实实例验证

使用提供的 SearXNG 实例（Basic `账号:密码`，`engines=bing`）进行临时端到端验证（凭据仅环境变量注入，未写入仓库或日志）：

- 首次搜索成功并自动抓取首个结果页；
- 第二次相同查询命中搜索缓存，`from_cache=true` 且 `_fetched_count=1`（详情页来自自动抓取缓存）；
- `handleWebFetch('https://example.com/')` 成功。

---

## 3. 测试

新增 5 项测试并扩展既有回归：

- `tests/main-tools-web.test.ts`：详情页缓存命中、SSRF 重定向快失败、浏览器回退错误保留（HTTP 403/超时/网络）、短拦截页单次浏览器尝试、SearXNG 旧 Key 持久化失败不清理 SQLite。
- `tests/ui-components-panels.test.ts`：渲染层旧 Key 持久化失败不清理 SQLite。
- `tests/security-safe-http.test.ts`、`tests/html-utils.test.ts` 保持 0.19.4 回归覆盖。

验证基线：

- 单元测试：96 个文件，2242 passed / 2 skipped
- 单元覆盖率：statements 94.43% / branches 85.57% / functions 95.44% / lines 95.90%
- E2E：12 passed
- 合并覆盖率：statements 97.96% / branches 86.78% / functions 96.06% / lines 98.36%
- `format:check`、`lint`、`typecheck`、`check:no-temperature`、build 全部通过。

---

## 4. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.5.exe` | `bf4443749e6997730e31914e058968a3f293f6b7c8201abe6ad27511ef53eabc` |
| Linux x64 | `Metona.Ollama.v0.19.5-x86_64.AppImage` | `c2267857dd72182a492e9a5cf20d51494e195a6b4fb5960b799e31d94a42cac0` |
| Linux x64 | `metona-ollama_0.19.5_amd64.deb` | `caeb36e45dbc14d73990d10767ff2435a68337b460425a5d98389d1de7b15e72` |
| macOS x64 | `Metona.Ollama.v0.19.5-mac-x64.zip` | `f73a23b0da1aa0531d4b02e488f76cccc2c8f96fe29dde28ad1a46d66667695c` |
| macOS arm64 | `Metona.Ollama.v0.19.5-mac-arm64.zip` | `55b90155badbfa198268d434a7eb256ea1a1f5f76bfbccdbd8d126322be374bd` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 5. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 设置格式与备份 allowlist 不变，无新增设置键。
- `.metona` 文件头保持 `METONA3\0`，`backupVersion: 4` 不变。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。

---

## 6. 已知限制

- SearXNG 搜索缓存与自动抓取详情页缓存均为进程内 5 分钟 LRU，重启应用或修改查询/配置即重新请求。
- SearXNG 上游引擎可用性取决于实例本身；默认引擎被限流时可在设置中指定可用引擎（如 `bing`）。
- 部分站点对自动抓取仍会返回 403/Cloudflare 拦截。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 7. 升级步骤

1. 直接安装 0.19.5 覆盖 0.19.4。
2. 已有 SearXNG 设置与认证配置继续有效，无需修改。
3. 若此前存在旧明文 SearXNG Key 且系统安全存储不可用，升级后仍会保留并在可用时自动迁移。
