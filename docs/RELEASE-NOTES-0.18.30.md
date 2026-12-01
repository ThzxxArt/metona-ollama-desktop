# Metona Ollama Desktop 0.18.30 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（会话目标上下文隔离）  
> 基线：0.18.29（功能提交 `5bdc130`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 旧 run 可能记录新 run 的目标

0.18.27 用全局 `_lastUserMessage` 记录当前目标。新 run 开始会覆盖它；如果旧 run 的 `finally` 在新 run 覆盖后执行，旧 run 的会话摘要可能记录成新 run 的目标。

0.18.30 把目标存入 `LoopContext`：

- `ctx.userGoal` 在 run 创建时写入；
- 会话摘要优先使用 `ctx.userGoal`；
- 检查点优先使用 `ctx.userGoal`；
- 全局 `_lastUserMessage` 保留，作为兼容回退。

---

## 2. 测试

- `tests/agent-engine-flow.test.ts`：run 期间全局目标被覆盖时，摘要仍使用 run 自身目标。
- `tests/agent-states.test.ts`：检查点目标回退逻辑保持通过。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.30.exe` | `ed4c3d97a6a208ae577a0aa8dd31514abe223e9f7dbb2eb2624327bd98b1eaea` |
| Linux x64 | `Metona.Ollama.v0.18.30-x86_64.AppImage` | `ad7c22f5aa6e8b61ce0931736ec47820c012d4b1c759c3db705038b8afe1b113` |
| Linux x64 | `metona-ollama_0.18.30_amd64.deb` | `a37bd7a7b06419fc41c303a1146b6d5d32be37920f5a890a2de32d4316a5771b` |
| macOS x64 | `Metona.Ollama.v0.18.30-mac-x64.zip` | `85576329a8b161540174a64e785375c400c53c5de9712cbbdf5aae06774513dc` |
| macOS arm64 | `Metona.Ollama.v0.18.30-mac-arm64.zip` | `76525fb7bdad4a44a5aad7c8471afa3ff40244b0c0038eed9bba1c262cd982d0` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 会话摘要仍只取目标前 200 字符与最后一条 assistant 前 500 字符。
- 全局 `_lastUserMessage` 仍会被更新，但不再作为摘要/检查点首选。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.30 覆盖 0.18.29。
2. 无需修改设置；目标隔离自动生效。
