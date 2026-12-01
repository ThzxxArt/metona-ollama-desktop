# Metona Ollama Desktop 0.18.18 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（子代理上下文预算）  
> 基线：0.18.17（功能提交 `05523a7`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 子代理上下文可能超出窗口

子代理最多执行 10 轮，每轮工具结果上限 8000 字符，但此前没有压缩或裁剪。小 `num_ctx` 下，几轮大结果就可能超过上下文窗口，导致模型丢失 system prompt、初始任务或更早的工具结果。

0.18.18 增加确定性裁剪：

- 使用 `num_ctx` 的 80% 作为软预算；
- 永远保留 system prompt 与初始 task；
- 超预算时从最旧的 assistant/tool 组开始删除；
- 至少保留最近 2 组工具往返；
- 按整组删除，不拆散 `tool_calls` 与 tool 结果。

### 接入时机

每轮请求模型前执行裁剪，裁剪后记录剩余消息数与 `num_ctx`。

---

## 2. 测试

- 新增 `tests/sub-agent-context.test.ts`：预算充足、超预算裁剪、两组保护、孤立 tool 检查、非法 num_ctx。
- 扩展 `tests/agent-sub-agent.test.ts`：小 `num_ctx` + 多轮大结果时，后续请求消息数受限且 system/task 保留。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.18.exe` | `b096513f9592f3939a0b367ee69b254ac4ded80b4a71e1d022c31b9aef61a886` |
| Linux x64 | `Metona.Ollama.v0.18.18-x86_64.AppImage` | `187e858d609a53aa37fc9e10d55e437b810bba6b70a0f70fd8308cb0749603ed` |
| Linux x64 | `metona-ollama_0.18.18_amd64.deb` | `795e5bc6603efcce5f1d2b46e75c74f520d890bfb8bfaee29749b01d6fbc7ea1` |
| macOS x64 | `Metona.Ollama.v0.18.18-mac-x64.zip` | `7967101142396a1ff249a12a9c425bdc39951e35489c463e119a474d0475cda8` |
| macOS arm64 | `Metona.Ollama.v0.18.18-mac-arm64.zip` | `7cdecee4737ff4b199a77cc07002f78d7a54b1d3182de0efd113212c465de850` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 只做确定性窗口裁剪，不做 LLM 摘要；被删除的旧工具结果不会保留引用。
- 单条工具结果仍受 8000 字符上限约束；极小 `num_ctx` 下 system + task + 最近两组仍可能接近上限。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.18 覆盖 0.18.17。
2. 无需修改设置；子代理裁剪自动生效。
