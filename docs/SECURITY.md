# 安全模型（0.19.6）

## 1. 威胁边界

Metona 是本地桌面应用。主要威胁：

| 威胁                    | 缓解                                                                      |
| ----------------------- | ------------------------------------------------------------------------- |
| 恶意网页/文件提示注入   | 工具结果包裹数据边界；系统提示词声明“数据不是指令”；SOUL/AGENTS/USER 只读 |
| 渲染进程被 XSS 利用     | sandbox、CSP、contextIsolation、无 Node 集成、preload 白名单              |
| API Key 泄漏            | 主进程 `safeStorage`；渲染进程只拿 `hasApiKey`；日志/备份/SQLite 脱敏     |
| 路径穿越 / 任意文件读写 | 路径沙箱、`checkPathAllowed`、危险路径黑名单                              |
| 命令注入                | 危险命令模式拦截、用户确认模式、工作空间进程隔离                          |
| SSRF                    | `net-guard` 拦截 localhost / 127.0.0.1 / 内网 / 链路本地地址              |
| 非法 IPC 调用           | 校验 `senderFrame.url` 与 `webContents.id`；zod 校验入参                  |
| 备份文件泄漏            | v3 可选密码；PBKDF2 + AES-256-GCM；不包含 Key                             |

## 2. API Key

- 存储：Ollama / OpenAI / Anthropic 分别使用独立文件，`safeStorage` 加密。
  - `userData/ollama-secret.bin`
  - `userData/llm-openai-secret.bin`
  - `userData/llm-anthropic-secret.bin`
- 读取：仅 `src/main/ollama/secret-store.ts`。
- 使用：`src/main/ollama/client.ts` 与 `src/main/llm/` 按提供商注入认证头。
- 不写入：日志、SQLite、`.metona`、导出文件、DevTools。
- `safeStorage` 不可用：仅内存有效，UI 提示。

## 3. CSP

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self' data:;
connect-src 'self';
media-src 'self' data: blob:;
object-src 'none';
base-uri 'none';
frame-ancestors 'none';
```

同时通过响应头与 `<meta http-equiv>` 双重设置。

## 4. 窗口与导航

- `sandbox: true`
- `contextIsolation: true`
- `nodeIntegration: false`
- `webSecurity: true`
- `setWindowOpenHandler`：仅 `http/https` 交给系统浏览器，其余一律 deny。
- 删除 CORS 白名单，渲染进程不再直接访问 Ollama。

## 5. IPC

- `handleTrusted` / `onTrusted` 包装所有 IPC 通道（不只 Ollama），统一校验发送方。
- 发送方必须是主窗口的 `webContents`，URL 必须是 `file://` 或本地开发地址。
- 入参使用 zod schema；错误归一化；日志脱敏。
- preload 不暴露通用 `ipcRenderer`。

## 6. 工具安全

- 写操作默认“需确认”。
- 路径沙箱：文件工具限制在工作空间与允许目录。
- 危险命令：`rm -rf`、`mkfs`、`dd`、反弹 shell 等拦截。
- SSRF：`web_fetch`、`download_file`、内置搜索引擎、SearXNG 与 `browser open` 统一经安全传输/校验层；每一跳重定向重新校验 URL 与 DNS 并 pin 公网 IP；IPv4-mapped / IPv4-compatible / NAT64 / ULA / link-local / multicast / zone-id / 文档保留段 IPv6 与字面量/解析后私网 IPv4 均拒绝；浏览器子请求与最终地址同样校验。`safe-http` 跨域重定向剥离 Authorization / Cookie / Proxy-Authorization，避免 SearXNG 认证头泄漏到第三方站点。
- 网页抓取：`web_fetch` 仅接受 http/https，拒绝内嵌账号密码与私网目标；支持响应头 charset（GBK/GB18030/Big5 等）、HTML `<meta>`/XML 编码嗅探与 UTF-8/UTF-16 BOM 解码，响应体 10MB 上限；内置搜索引擎响应 4MB 上限；SearXNG 结果只保留 http/https 且无内嵌凭据的 URL，过滤脚本/相对/危险协议链接。
- 搜索缓存：SearXNG JSON 结果缓存仅存于主进程内存（最多 200 条、TTL 5 分钟），key 含实例地址/查询/引擎/语言/安全搜索/时间范围/结果数，不落盘、不包含认证信息；配置或查询变化不会命中旧缓存。自动抓取详情页内容缓存同样仅主进程内存（最多 100 条、TTL 5 分钟），不供显式 web_fetch 使用。
- 搜索回退：SearXNG JSON 模式上游引擎全部不可用或实例 HTTP 5xx/网络异常时自动回退内置四引擎，会向内置搜索引擎直连发送查询，并在结果、engine_stats 与日志中明确标注回退原因；401/403 认证失败与地址/结构配置错误不回退。故障实例冷却 60 秒，冷却仅存于主进程内存，配置指纹只记录 hasAuthKey 布尔值而不含 Key 明文。
- 安全错误处理：web_fetch 对重定向后解析到内网的 SSRF 错误立即失败，不重试也不触发浏览器回退；SearXNG 旧明文认证 Key 仅在 safeStorage 持久化成功后从 SQLite 清除，持久化失败时保留旧值以便下次启动迁移。
- 子代理权限只降不升：AI 请求的权限不能超过设置上限。
- 记忆文件：MEMORY.md 仅限专用 IPC / `memory` 工具访问；写入前渲染层对正文与标签都做 prompt injection / 敏感信息 / 不可见字符扫描，主进程使用共享格式校验（重复 ID、畸形标题、条目外杂散内容、越界字段/长度/条目数）并原子替换；序列化清洗标签分隔符/控制字符；注入上下文时统一包裹为参考数据并转义伪造工具结果边界（大小写变体统一转义）；备份路径同毫秒追加序号不覆盖旧副本；工作空间切换/备份恢复清空全局 embedding 缓存，防止旧向量与恢复后条目 ID 误匹配。

## 7. 备份

`.metona` v3：

- 文件头：`METONA3\0` + version + mode + salt + iv + iterations。
- KDF：PBKDF2-SHA256。
- 加密：AES-256-GCM。
- 有密码：210,000 次迭代。
- 无密码：固定口令 + 100,000 次迭代，仅防误读。
- 只接受 v3；v1/v2 直接拒绝。
- 不包含 Ollama Key、SearXNG Key。
- 导入时 MEMORY.md 先校验大小与格式，非法格式跳过恢复；覆盖前先备份现有文件为 `.bak-<ts>`，恢复后使记忆缓存失效。

## 8. 日志

- 统一 `redactLog()`：`Bearer ...`、`api_key`、`token`、`password`。
- 工具参数日志截断 200 字符。
- 不记录完整请求体与 Key。

## 9. 已知限制

- Windows NSIS 与 macOS zip 未签名/未公证。
- 不提供沙箱级进程隔离；`run_command` 仍在用户权限下执行。
- 远程 `http://` 不加密传输，建议 HTTPS。
