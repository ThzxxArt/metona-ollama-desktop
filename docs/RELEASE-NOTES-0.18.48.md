# Metona Ollama Desktop 0.18.48 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（工具批次、子代理与视频附件持久化）  
> 基线：0.18.47（功能提交 `562d6a6`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 个问题：

### ① `run_command` 与读写工具并行

`run_command` 可能读写任意工作区路径，但参数中没有可提取的路径（除显式 cwd），此前会与写文件/读文件并排执行，造成竞态。

现在 `run_command` 始终独占批次：排在前面工具之后串行，后续工具也等待它完成。

### ② `diff` 路径未参与读写依赖

`diff` 使用 `path1` / `path2`，未纳入依赖检测，可能与写操作并行读到中间状态。

现在两个路径都参与读写依赖检测。

### ③ 子代理启动前已中止仍调用模型

主 Agent 的 `AbortController` 若在子代理启动前已中止，注册的 `abort` 监听不会触发，子代理仍会发起模型调用。

现在检测到 `signal.aborted` 时立即中止子代理，不调用模型。

### ④ 子代理高风险命令重复确认

高风险命令分支先调用一次确认；若工具模式也需要确认，后续又调用一次。

现在高风险命令确认后记录 `highRiskConfirmed`，跳过二次确认。

### ⑤ 视频帧附件未持久化

`ChatMessage._videoFrames` 未写入数据库，重载会话后视频帧图片丢失，`/retry` 也无法重新携带视频帧。

现在 `ChatDB` 在 `saveSession` / `getSession` / `importSessions` 中完整保存、恢复、导入 `videoFrames`。

---

## 2. 测试

- `tests/agent-tool-planning.test.ts`：命令独占批次、diff 路径依赖。
- `tests/agent-sub-agent.test.ts`：预中止不调用模型、高风险命令单次确认。
- `tests/renderer-chat-db.test.ts`：视频帧保存/恢复/导入。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.48.exe` | `b5a0ccb51666e74803483c01d8fe33cadb731407c8b97f1a295c19a9cd39ecc9` |
| Linux x64 | `Metona.Ollama.v0.18.48-x86_64.AppImage` | `7cb84bd9c6345907d3e83da5bc1cf86ddc53e37e273b7da8845add14827f3af2` |
| Linux x64 | `metona-ollama_0.18.48_amd64.deb` | `a06b2f6b0c09d06236129d18a0436146ef4f85f473b73015b9c3cb770899d654` |
| macOS x64 | `Metona.Ollama.v0.18.48-mac-x64.zip` | `c271a1f8c1cf55a56a73d9dbe5274ad51bb8949a81bf13b68d0e14ec94d99b28` |
| macOS arm64 | `Metona.Ollama.v0.18.48-mac-arm64.zip` | `1f33708548dbdfd2b7d6ac3df7f7cf4ac35eda049edea550ca42e540e9743a34` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- `run_command` 独占批次会减少与只读工具的并行度，但避免路径竞态。
- 视频帧 base64 随 attachments JSON 存储，视频较多时会增加数据库体积。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.48 覆盖 0.18.47。
2. 无需修改设置；工具调度、子代理与附件持久化修复自动生效。
