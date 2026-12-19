# Metona Ollama Desktop 0.19.4 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（网络搜索与网页抓取优化增强与缺陷修复）  
> 基线：0.19.3（功能提交 `dbedbb9`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 优化与修复内容

### ① SearXNG JSON 搜索结果缓存

- JSON 模式接入与内置引擎一致的 **5 分钟 LRU 缓存**（最多 200 条），仅存于主进程内存。
- 缓存键包含实例地址、查询词、结果数、时间范围、引擎列表、语言与安全搜索；任一项变化不会命中旧缓存。
- 命中时返回 `from_cache: true`、`[缓存]` 标记，并保留引擎统计与 `_mode: 'searxng'`；重复查询不再重复消耗 SearXNG 与上游引擎请求。
- HTML 模式保持实时请求，不缓存页面原文。

### ② SearXNG 默认语言修正

- UI 默认语言为“自动检测”，但主进程读取缺省值为 `zh-CN`；修正为默认 `''`，未显式配置时不再发送 `language` 参数，避免隐式窄过滤导致空结果。

### ③ Markdown 提取质量

- `htmlToMarkdown` 先为 `<pre>` 代码块建立占位符，再处理内联 `<code>` 与其他标签，最后还原为三反引号围栏。
- 修复 `<pre><code>` 被重复包裹反引号的问题，并保留代码缩进与换行。

### ④ 搜索相关性评分

- `computeRelevance` 支持单字中文查询（如 `猫`）与含数字的短词（如 `3D`），自动抓取的相关性过滤不再全判 0 分。

### ⑤ 其他

- `web_fetch` 的 `extract_mode` 大小写不敏感（`Markdown` 等价 `markdown`）。
- SearXNG 配置保存成功后显示成功 toast；Key 未持久化 warning 保持。
- safe-http 回归覆盖：响应头已返回但正文卡住时整体超时仍生效；正文读取期间中止信号立即 reject。

---

## 2. 真实实例验证

使用提供的 SearXNG 实例（Basic `账号:密码`，`engines=bing`）完成临时端到端验证（凭据仅环境变量注入，未写入仓库或日志）：

- 首次搜索成功并自动抓取页面；
- 相同查询第二次命中 SearXNG 缓存（`from_cache=true`）；
- `handleWebFetch('https://example.com/')` 成功。

---

## 3. 测试

新增 3 项测试并扩展相关回归：

- `tests/main-tools-web.test.ts`：默认语言自动检测、SearXNG 缓存命中与配置变化隔离、`extract_mode` 大小写。
- `tests/html-utils.test.ts`：`pre/code` 占位符保真、单字中文/数字词相关性。
- `tests/ui-components-panels.test.ts`：SearXNG 保存成功 toast。
- `tests/security-safe-http.test.ts`：响应头后正文卡住超时与正文读取中止。

验证基线：

- 单元测试：96 个文件，2237 passed / 2 skipped
- 单元覆盖率：statements 94.44% / branches 85.58% / functions 95.44% / lines 95.90%
- E2E：12 passed
- 合并覆盖率：statements 97.97% / branches 86.79% / functions 96.06% / lines 98.37%
- `format:check`、`lint`、`typecheck`、`check:no-temperature`、build 全部通过。

---

## 4. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.4.exe` | `a08218b32b353f8fd4c3fb3c78d3faeb62c01f10244f12f862a2f00b0b5ab241` |
| Linux x64 | `Metona.Ollama.v0.19.4-x86_64.AppImage` | `99af3a766370305ee3a5f3cf829fd21ac050b8d58b1f6b74a7f1d65b06f8459e` |
| Linux x64 | `metona-ollama_0.19.4_amd64.deb` | `85d9efa0f7bae12b3c26f9075ddf976b1e48988387fbd59e2fa94f588e6f156a` |
| macOS x64 | `Metona.Ollama.v0.19.4-mac-x64.zip` | `fcb572f4b0230618ca7db7a60472267064d920f44375635dfc7a2d8a8ce28a18` |
| macOS arm64 | `Metona.Ollama.v0.19.4-mac-arm64.zip` | `a26f4177306ef19c6c93b17ea47e71616a98e35fbc478183f882717c5eb6c1ef` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 5. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 设置格式与备份 allowlist 不变，无新增设置键。
- `.metona` 文件头保持 `METONA3\0`，`backupVersion: 4` 不变。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。

---

## 6. 已知限制

- SearXNG 缓存为进程内 5 分钟 LRU，重启应用或修改查询/配置即重新请求实例。
- SearXNG 上游引擎可用性取决于实例本身；默认引擎被限流时可在设置中指定可用引擎（如 `bing`）。
- 部分站点对自动抓取仍会返回 403/Cloudflare 拦截。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 7. 升级步骤

1. 直接安装 0.19.4 覆盖 0.19.3。
2. 已有 SearXNG 设置与认证配置继续有效，无需修改。
3. 如需减少上游限流影响，可在 SearXNG 设置中显式填写可用搜索引擎（例如 `bing`）。
