# Metona Ollama Desktop 0.18.12 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（Harness 失败恢复闭环）  
> 基线：0.18.11（功能提交 `aa2ff6f`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 相同调用连续失败只提醒一次

0.18.9 已在 Harness 协议中要求“失败最多重试 2 次；仍失败则换方案或说明阻塞”，但模型仍可能在多个循环里原样重复调用同一个失败工具。0.18.12 增加运行时失败检测：

- 相同工具 + 相同参数连续失败 2 次后，注入一次 `[Harness 失败恢复]` 提示。
- 提示包含工具名、失败次数和最后错误，要求换参数/换方案或说明阻塞。
- 只提醒一次，避免无限循环。
- 提示标记为 `ephemeral`，不进入持久会话。
- 同一签名成功后清零，不把“失败→成功→再失败”误判为连续失败。
- `cancelled` 不计入失败；不同参数、不同工具互不影响。

### 检查时机

失败检查放在 REFLECTING 的“仍有工具调用 → THINKING”分支之前。OBSERVING 结束后 `ctx.toolCalls` 仍保留刚执行完的调用，放在分支之后会导致模型持续调用失败工具时永远不触发。

---

## 2. 测试

- 扩展 `tests/agent-harness-policy.test.ts`：阈值、成功清零、不同参数/工具、cancelled、提示内容。
- 扩展 `tests/agent-states.test.ts`：连续失败提醒、只提醒一次、成功重试不触发。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.12.exe` | `58c8ac2b408aa95df62b5af133a153c41961e1c3f09c3a1fdf5b5851fe9ed0c6` |
| Linux x64 | `Metona.Ollama.v0.18.12-x86_64.AppImage` | `04ec2172077ebb176f4d2164ad53676f4b242567dbfcb8111872c46716a4c261` |
| Linux x64 | `metona-ollama_0.18.12_amd64.deb` | `e2a059c7426948ed091f301d7eaf0b9c89a7f509f100030988eda6e283ff1741` |
| macOS x64 | `Metona.Ollama.v0.18.12-mac-x64.zip` | `7076938062115d052bce795b650de61345e473d09f8b08fa77812aee7920a2bf` |
| macOS arm64 | `Metona.Ollama.v0.18.12-mac-arm64.zip` | `8a4c6c561b97ce884d4205f670b69834b71d0d6a6ac102fea45c7f978fa38713` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 只检测“相同工具 + 相同参数”的重复失败；模型换参数后继续失败属于正常试错，不会被拦截。
- 提醒只出现一次；模型选择忽略时仍会正常结束。
- 瞬时错误的自动重试与退避策略保持不变。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.12 覆盖 0.18.11。
2. 无需修改设置；失败恢复提醒自动生效。
