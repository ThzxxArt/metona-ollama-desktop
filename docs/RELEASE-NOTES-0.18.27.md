# Metona Ollama Desktop 0.18.27 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（会话目标追踪修复）  
> 基线：0.18.26（功能提交 `9ab0aa5`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 会话摘要与检查点记录旧目标

`_lastUserMessage` 只在测试里设置，生产代码从未写入。检查点和会话摘要因此回退到：

```ts
ctx.messages.find((m) => m.role === 'user')
```

`ctx.messages` 包含历史消息，取到的是历史首条用户消息，而不是当前用户请求。

0.18.27 在 `runAgentLoop` 入口写入：

```ts
state.set('_lastUserMessage', userContent);
```

会话摘要优先使用该值；检查点原本已优先读取它，自动获得当前目标。

---

## 2. 测试

- `tests/agent-engine-flow.test.ts`：带历史消息时摘要使用当前目标；`_lastUserMessage` 为当前目标。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.27.exe` | `b3db034a3283aa09198453330d5a22eecb2f607c1f8dc06e93ccbc18fe0d7982` |
| Linux x64 | `Metona.Ollama.v0.18.27-x86_64.AppImage` | `804c184985e9419d7c125f2277077c52e8d4585175edcb1edf1121517f1c81bf` |
| Linux x64 | `metona-ollama_0.18.27_amd64.deb` | `d5d6a0f2225b3fbed63c59463092f48c24291dcfe1c5b38dba642be39b83d618` |
| macOS x64 | `Metona.Ollama.v0.18.27-mac-x64.zip` | `eb35b4ad78c641f02edce3b308ddcd9f957e075c0e4bf4d38d77e4fecdb238a0` |
| macOS arm64 | `Metona.Ollama.v0.18.27-mac-arm64.zip` | `8848816178b2e68d7b05141f82abb509b45345fd9f437f9f727fb9832e0fe54c` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 会话摘要仍只取当前目标前 200 字符与最后一条 assistant 前 500 字符。
- 历史摘要/备份格式不变。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.27 覆盖 0.18.26。
2. 无需修改设置；目标追踪自动生效。
