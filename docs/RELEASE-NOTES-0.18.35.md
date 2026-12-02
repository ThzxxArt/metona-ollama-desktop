# Metona Ollama Desktop 0.18.35 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（中止后的跨 run 隔离）  
> 基线：0.18.34（功能提交 `6c30ec0`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 旧 run 的工具结果污染新 run

旧 run 被新 run 中止后，已经发起的工具仍可能返回。结果处理此前会继续执行全局副作用：

- 写入只读工具缓存；
- 按写操作清理路径缓存；
- 更新 `FileWriteDedup` 已写文件指纹；
- 执行 `post_tool` Hook。

新 run 可能因此拿到旧缓存、丢失新缓存或被旧 Hook 状态影响。

0.18.35 在结果处理阶段增加运行归属守卫：

- 写文件指纹：仅 `!isAborted(ctx.runId)` 更新；
- 路径缓存失效：仅 `!isAborted(ctx.runId)` 清理；
- `post_tool` Hook：旧 run 中止后不执行；
- 只读工具缓存：仅 `!isAborted(ctx.runId)` 写入。

`recordToolCall` 原有 runId 隔离保持不变。

---

## 2. 测试

- `tests/agent-engine-flow.test.ts`：中止后的只读结果不缓存；中止后的写工具不清理路径缓存。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.35.exe` | `af54b5e72f1927d8de51d0c8d9b81c1d497e7bcfc8cd13fdb92c4a8c34b01d4c` |
| Linux x64 | `Metona.Ollama.v0.18.35-x86_64.AppImage` | `4c1dc02fddc133468c3bed3506c6b708b7d4cbfaf764a866183bac2706185035` |
| Linux x64 | `metona-ollama_0.18.35_amd64.deb` | `8bdf2bee78e76dab948100dd743639e4f88c17f27a5aedbc777de4a0cd5bc246` |
| macOS x64 | `Metona.Ollama.v0.18.35-mac-x64.zip` | `4a09097c34624516c0220866dca604785e6bdf0af2d8750a143e60e2acea2a82` |
| macOS arm64 | `Metona.Ollama.v0.18.35-mac-arm64.zip` | `c860abbb806bc2616c18306d71b04c4a32aa90afe504f1614a5d00d0ee359f84` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 工具进程本身仍可能继续运行到自己的超时/结束；本版只隔离结果处理副作用。
- 新 run 的正常缓存与 Hook 行为不变。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.35 覆盖 0.18.34。
2. 无需修改设置；跨 run 隔离自动生效。
