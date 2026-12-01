# Metona Ollama Desktop 0.18.17 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（历史消息工具配对）  
> 基线：0.18.16（功能提交 `6f96e0b`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 历史中的未完成工具调用

`buildHistoryMessages` 会为历史 assistant 注入 `tool_calls`，但只为有结果的调用注入 tool 消息。若用户中止、应用退出或旧数据迁移留下未完成调用，会形成：

```text
assistant(tool_calls: read_file a, read_file b)
tool(read_file a)
（缺少 read_file b 的结果）
```

第三方协议已在发送前修复；Ollama 原生历史仍可能拿到不完整配对。0.18.17 在历史构建阶段直接处理：

- 只为有结果的 `tool_call` 注入 `tool_calls`；
- 缺失结果的调用从 assistant 中移除；
- 没有内容/thinking/images/tool_calls 的空 assistant 整条丢弃；
- assistant 有文本时保留文本，仅移除 `tool_calls`。

### 保持不变的格式

完整工具调用仍使用原有信封与结果顺序；`tool-result-envelope` 的边界转义保持不变。

---

## 2. 测试

- `tests/history-builder.test.ts`：无结果调用、部分缺失结果、全部缺失但保留文本。
- 既有当前用户排除、信封格式、maxCount 裁剪测试保持通过。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.17.exe` | `5ddbf53129fca0631bebd857d6e6397a89caaf04812c62e7d685559361b0b03c` |
| Linux x64 | `Metona.Ollama.v0.18.17-x86_64.AppImage` | `75655825bf6d636bcf49c4a662d5407f31f6be3b8bf0eee29cbbb0acaea3e5a2` |
| Linux x64 | `metona-ollama_0.18.17_amd64.deb` | `f9037f27d18aef3c1772c2ab5eb84e57d036e3a938b017b51b806cacca78ac7a` |
| macOS x64 | `Metona.Ollama.v0.18.17-mac-x64.zip` | `dfebd1a585de620866402be704137ad98bc5e6871cd98ead55a077f79bf134db` |
| macOS arm64 | `Metona.Ollama.v0.18.17-mac-arm64.zip` | `f1716d55a9b603cafb86413423b61228cbde06e7bfab30f9524b60a24c2b03d4` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 只处理历史消息构建；当前 Loop 内每个工具调用都会写入结果，不受影响。
- 缺失结果的调用会被移除，而不是补造结果；需要时模型可重新调用工具。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.17 覆盖 0.18.16。
2. 无需修改设置；历史配对修复自动生效。
