# Metona Ollama Desktop 0.18.47 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（核心调度与备份修复）  
> 基线：0.18.46（功能提交 `e950b20`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 个问题：

### ① 相对/绝对路径与 Windows 大小写依赖检测

`pathsConflict` 原先只做字符串前缀比较：

- `a.txt` 与 `/ws/a.txt` 不会识别为同一文件；
- Windows 下 `C:\Work\A.txt` 与 `c:/work/a.txt` 不会识别为同一文件。

现在相对路径按工作空间解析，路径包含关系使用分段判断；Windows 平台/风格路径大小写不敏感。

### ② 同批重复只读调用仍执行两次

工具调度原先在 `isDuplicateCall` 命中时仍依赖已有缓存，首次同批重复调用没有缓存，因此会执行两次，日志却声称“跳过重复”。

现在同批非副作用调用按缓存键共享进行中的 Promise：只执行一次，两个调用都得到结果并各自触发回调/记录。

### ③ 备份导出前置失败无捕获

`exportAllSessions` 读取会话、设置、记忆、元数据都在 `try` 外，任一失败会产生未处理拒绝。

现在统一捕获，提示“导出失败: …”并记录日志。

### ④ 拒绝设置导入仍应用备份主题

导入 v4 设置时用户拒绝覆盖设置，但之后仍会根据 `theme` / `themeMode` 应用备份主题。

现在拒绝设置导入时不应用备份主题；旧版无设置字段的备份仍保持原有主题恢复行为。

### ⑤ 文本工具参数接受非对象

`parseToolCallsFromText` 允许 `arguments` 为数组或字符串，后续校验与执行行为异常。

现在要求 arguments 为 plain object，否则忽略该解析结果。

---

## 2. 测试

- `tests/agent-tool-planning.test.ts`：相对/绝对路径、Windows 大小写冲突。
- `tests/agent-engine-flow.test.ts`：同批重复只读共享一次执行。
- `tests/settings-data-branches.test.ts`：导出读取失败提示。
- `tests/backup-v4.test.ts`：拒绝设置导入时不应用主题。
- `tests/tool-parsing.test.ts`：忽略数组/字符串 arguments。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.47.exe` | `92206d0a21e7937396bcdea47cb2ba7145843b92598fe9a7f55ea498fe403d2e` |
| Linux x64 | `Metona.Ollama.v0.18.47-x86_64.AppImage` | `97b465d0927b9b9563ab9a12e221a25d93eac4a686ba7650c3b22783e97ab57d` |
| Linux x64 | `metona-ollama_0.18.47_amd64.deb` | `d4cdc7ffc0342776e48f43cb6347fd11a0c9dbd583d5b7ad9ba4bed53afa1489` |
| macOS x64 | `Metona.Ollama.v0.18.47-mac-x64.zip` | `772819ec5fdb059e8f523b04047cce743e4d3a054dbf1d561a8b740d8c3da727` |
| macOS arm64 | `Metona.Ollama.v0.18.47-mac-arm64.zip` | `97cdfe99eae83472a9e37960339e76df2d27d4b3e42d15800dd8e5c306c65d12` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 同批重复只读调用共享结果，工具调用指标仍按请求次数计 2 次。
- 路径冲突按词法规范化判断，不做 realpath 解析（符号链接等仍由主进程路径策略处理）。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.47 覆盖 0.18.46。
2. 无需修改设置；核心调度与备份修复自动生效。
