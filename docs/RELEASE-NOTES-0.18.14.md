# Metona Ollama Desktop 0.18.14 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（第三方协议工具消息配对修复）  
> 基线：0.18.13（功能提交 `de2bfe4`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 工具消息严格配对

OpenAI Chat Completions 与 Anthropic Messages 要求 assistant 的 `tool_calls` / `tool_use` 与后续 tool 结果严格配对。上下文裁剪、用户中止或旧历史数据可能留下：

- assistant 有 `tool_calls`，但缺少对应 tool 结果；
- tool 消息没有所属的 assistant 调用；
- 多个并行调用只返回部分结果。

此前转换层会直接透传这些消息，第三方服务可能返回 400。0.18.14 在发送前统一修复：

- 缺失 `tool_call_id` 的调用补齐稳定 ID；
- 只保留有对应结果的 `tool_calls`；
- 孤立 tool 消息丢弃；
- 缺失全部结果时，assistant 有文本则保留文本并移除 `tool_calls`，无文本则整条丢弃；
- 不伪造工具结果，真实结果顺序与 ID 保持不变。

### README Warning 收敛

`README.md` 的 `[!WARNING]` 只保留最新版本描述，不再堆叠历史版本说明。

---

## 2. 测试

- `tests/llm-shared.test.ts`：孤立 tool、部分缺失结果、全部缺失结果、缺失 ID 补齐、多余结果丢弃。
- 既有 OpenAI / Anthropic 工具配对测试保持通过。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.14.exe` | `1d4ef7a61a991c3e2b07f4a32b21ec4def12ee738d35f1c49da30ce7949ad71a` |
| Linux x64 | `Metona.Ollama.v0.18.14-x86_64.AppImage` | `2b6f91410761c9ef6cf34fdeb4492ccf79535ee04a62cf21edeb88412bf30db0` |
| Linux x64 | `metona-ollama_0.18.14_amd64.deb` | `a8577ab5954512faa15315b663e68136d072fabd40caa70759489ec8d81c95af` |
| macOS x64 | `Metona.Ollama.v0.18.14-mac-x64.zip` | `4832b2805d9da033403dede39b4c46738413c0986e036ef90fa9763020667bf5` |
| macOS arm64 | `Metona.Ollama.v0.18.14-mac-arm64.zip` | `bb5b9da16b5a222ccf14655d062b24fb69f307e3a8ae28099f8d16204e3c6a26` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 修复只作用于 OpenAI / Anthropic 转换层；Ollama 原生请求路径保持原样。
- 缺失结果的调用会被移除，而不是补造结果；如果模型依赖该结果，需要重新调用工具。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.14 覆盖 0.18.13。
2. 无需修改设置；消息配对修复自动生效。
