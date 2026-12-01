# Metona Ollama Desktop 0.18.22 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（子代理失败结果可诊断性）  
> 基线：0.18.21（功能提交 `cb964ec`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 失败命令丢失诊断信息

子代理的 `formatResult` 对失败工具只保留 `error`：

```text
{ success: false, error: "命令失败" }
```

`run_command` / `git` 的 `stdout`、`stderr`、`exitCode` 被丢弃，子代理看不到编译或测试错误，难以自我修正。失败结果也没有走 8000 字符截断，超大 stderr 可能直接撑爆子代理上下文。

0.18.22 对齐主 Agent 的失败格式：

- `run_command` / `git` 失败保留 `error`、`exitCode`、`stdout`、`stderr`、`command`、`cwd`、`duration`；
- 其他工具失败保留 `error`；
- 失败结果同样走 8000 字符智能截断。

---

## 2. 测试

- `tests/agent-sub-agent.test.ts`：失败命令保留 stderr/exitCode、超大 stderr 截断、普通失败保留 error。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.22.exe` | `9d5533dd574c08c304d895c81cb4ab560a8b802c329fcdb39f97af6970fd9321` |
| Linux x64 | `Metona.Ollama.v0.18.22-x86_64.AppImage` | `f84b7582b645c6bb8f73c9d5433bfdeabd2034dda226867b58129e1156bdcd0a` |
| Linux x64 | `metona-ollama_0.18.22_amd64.deb` | `4250f06e2a09484cafa90798a36ee1bf8b526080c1b7577ccb34ed92123279fb` |
| macOS x64 | `Metona.Ollama.v0.18.22-mac-x64.zip` | `6fea80e230ceeb50bf5ed9e7d4212d0f7ab74cc86fe1457145d8eb35122d1074` |
| macOS arm64 | `Metona.Ollama.v0.18.22-mac-arm64.zip` | `ddc33d6dbc0b7d5c905d0337418e14e9638a08ad5f80da42c425b137e378436e` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 截断后的 stderr 只保留前 8000 字符，极长日志仍可能丢失尾部信息；需要时子代理可分页/缩小命令输出。
- 普通工具失败只保留 error，避免把无关大字段塞入上下文。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.22 覆盖 0.18.21。
2. 无需修改设置；失败结果格式自动生效。
