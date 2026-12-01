# Metona Ollama Desktop 0.18.7 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（搜索/抓取回归修复）  
> 基线：0.18.6（功能提交 `c5b13aa`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### SearXNG JSON 搜索恢复

0.18.5 的安全传输层没有处理 `Content-Encoding: gzip`，导致 SearXNG 返回的压缩 JSON 被当作文本解析，报：

> SearXNG 搜索异常: 返回了无效 JSON

0.18.7 在 `safe-http` 中自动解压 gzip/deflate/br，SearXNG JSON 搜索恢复正常。Basic 认证仍按 `账号:密码` 填入认证 Key。

### 网页抓取乱码修复

同一根因导致 `web_fetch` 把 gzip 字节按 UTF-8 解码，出现乱码。0.18.7 解压后再解码，并按响应 `charset` 支持 GBK/GB18030/Big5/Shift_JIS 等页面；charset 缺失时回退 UTF-8。

### 安全边界保持

- 解压后才执行 10MB/50MB 大小限制，避免压缩炸弹绕过。
- 解压响应会移除 `content-encoding` / `content-length`，调用方不会误用压缩元数据。
- 未知 `Content-Encoding` 直接拒绝，不静默当文本处理。
- 仍禁止内网/环回地址，SearXNG 仅对用户显式配置的可信实例放行。

---

## 2. 测试

- `tests/security-safe-http.test.ts`：gzip/deflate/br 解压、解压后大小限制、未知编码拒绝、响应头清理。
- `tests/main-tools-web.test.ts`：GBK/UTF-8/非法 charset 解码回退。
- 真实 SearXNG 实例验证：`safeRequest` 解压后 `JSON.parse` 成功并返回结果。
- 全量单测、覆盖率、构建、E2E、合并覆盖率保持通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.7.exe` | `0183253a8f7020c9aa5019e0b3c32e4bca362a4ea39d128bb643ae349577b3ea` |
| Linux x64 | `Metona.Ollama.v0.18.7-x86_64.AppImage` | `641e8f76957d7041f400b775898b32a18e33184edb2ee332e01eb8826cd16771` |
| Linux x64 | `metona-ollama_0.18.7_amd64.deb` | `9e6a36e87c2c1493d3fb46bb6bffeba50c840c91825cb1a67fdbe13867814e5b` |
| macOS x64 | `Metona.Ollama.v0.18.7-mac-x64.zip` | `83b0cd4cba17d0eae314b9801dfdbba8d137c5fa220cffbdcd2eabae15a0fa49` |
| macOS arm64 | `Metona.Ollama.v0.18.7-mac-arm64.zip` | `b870d4d1a529a4f0d402736b8e924b8dba1304babbed1fd9ba7a61fe58df7e76` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 已知限制

- 若实例使用非标准编码（如 zstd），会明确报“不支持的 Content-Encoding”；可在反向代理关闭压缩或使用 gzip。
- GBK/Big5 解码依赖运行时 ICU；缺失时回退 UTF-8。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 5. 升级步骤

1. 直接安装 0.18.7 覆盖 0.18.6。
2. 打开 SearXNG 设置，确认认证 Key 为 `账号:密码`，认证方式为 Basic。
3. 保存后重新搜索即可。
