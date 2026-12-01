# Metona Ollama Desktop 0.18.8 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（SearXNG 空结果修复）  
> 基线：0.18.7（功能提交 `c24ac15`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### SearXNG 窄过滤导致空结果

0.18.7 已修复 gzip 解压，SearXNG JSON 可以正常解析。但部分实例对 `language=zh-CN` 会直接返回：

```json
{"query":"test","results":[],"unresponsive_engines":[...]}
```

应用因此报“SearXNG 未返回任何结果”。0.18.8：

- 默认语言从 `zh-CN` 改为“自动检测”（不发送 `language`）。
- 首屏 JSON 返回 0 条且配置了 `language` / `engines` / `time_range` 时，自动放宽这些过滤重试一次。
- 日志会显示“放宽语言/引擎/时间过滤重试”，便于定位实例行为。

### 保留 0.18.7 的修复

- `safe-http` 自动解压 `gzip` / `deflate` / `br`，解压后才执行大小限制。
- `web_fetch` 按响应 `charset` 解码 GBK/GB18030/Big5/Shift_JIS，修复抓取乱码。
- Basic 认证仍按 `账号:密码` 填入 SearXNG 认证 Key。

---

## 2. 测试

- 新增“空结果时放宽语言/引擎/时间过滤重试一次”测试，断言第二次请求不再携带这些过滤参数。
- 保留 gzip/deflate/br 解压、解压后大小限制、未知编码拒绝、GBK/UTF-8 charset 解码测试。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.8.exe` | `待 Release workflow 生成后回填` |
| Linux x64 | `Metona.Ollama.v0.18.8-x86_64.AppImage` | `待 Release workflow 生成后回填` |
| Linux x64 | `metona-ollama_0.18.8_amd64.deb` | `待 Release workflow 生成后回填` |
| macOS x64 | `Metona.Ollama.v0.18.8-mac-x64.zip` | `待 Release workflow 生成后回填` |
| macOS arm64 | `Metona.Ollama.v0.18.8-mac-arm64.zip` | `待 Release workflow 生成后回填` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 已知限制

- 放宽过滤重试只发生一次；若实例本身没有可用引擎，仍会返回空结果。
- 若实例使用非标准编码（如 zstd），会明确报“不支持的 Content-Encoding”。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 5. 升级步骤

1. 直接安装 0.18.8 覆盖 0.18.7。
2. SearXNG 设置可保持原样；建议语言选择“自动检测”。
3. 保存后重新搜索。
