# Metona Ollama Desktop 0.18.36 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（重试链路收尾稳定性）  
> 基线：0.18.35（功能提交 `f171e7f`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 最终空文本消息被丢弃

`/retry` 的 `onDone` 仅在 `finalContent` 非空时入库。若模型最终只返回工具记录、思考内容或 token 统计，消息会丢失。

现在最终入库条件为：

- 可见文本非空；
- 思考内容非空；
- 有工具记录；
- 有任意 token/耗时统计。

首轮完成与多轮迭代两条路径一致。

### 重试结果写入错误会话

重试运行中切换会话后，回调直接更新 `CURRENT_SESSION`，结果写入新会话，旧会话没有持久化。

现在增加会话所有权守卫：

- 仍停留在原会话：正常更新 state；
- 已切换到其他会话：只更新捕获的旧会话并持久化，不污染新会话。

### 中止重试被当作失败

重试中止时进入普通异常分支，显示“重试失败”，已生成内容也不会保存。

现在 `AbortError` 按正常停止处理：

- 有内容：显示 `[已停止]`，保存带 `stopped` 标记的 partial 消息；
- 无内容：移除 placeholder，不产生空消息；
- 清理中止工具记录并显示“已停止生成”。

### 旧重试关闭新 run 的流式状态

重试的 finally 无条件关闭 `IS_STREAMING` 与发送按钮。若旧重试延迟结束，会关闭新 run 的流式状态。

现在仅在 `!getActiveRun()` 时收尾，与正常发送路径一致。

---

## 2. 测试

- `tests/ui-components-chat.test.ts`：空文本含工具记录入库、跨会话归属、中止保存 partial、无内容中止不入库、旧重试不关闭新 run。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.36.exe` | `c30b707e84eb3c674e972809f027eea8295d3e609e3ea721ac23e8cf40f6c931` |
| Linux x64 | `Metona.Ollama.v0.18.36-x86_64.AppImage` | `a7ceed0690d542266ab42106991c5c84c781b735bec6d14dbaf15f40f51d8196` |
| Linux x64 | `metona-ollama_0.18.36_amd64.deb` | `181bdc7139165dfadb509578750d91fb3a018846b89f5dab679ffd7987a7e703` |
| macOS x64 | `Metona.Ollama.v0.18.36-mac-x64.zip` | `7f098e0628bc73d38ce233d1d44a34ccf33dc6d28609d2362e2cef09cb761fae` |
| macOS arm64 | `Metona.Ollama.v0.18.36-mac-arm64.zip` | `aad20cdaa942c6348c2142e9c8c46f8fc77da91f1f4da4e68efff5dbff075e2d` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 重试仍会删除目标用户消息之后的旧回复；失败后不会自动恢复被删除的内容。
- 中止只保存已生成的可见内容与工具记录，不恢复未完成的工具执行。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.36 覆盖 0.18.35。
2. 无需修改设置；重试链路的会话归属与中止处理自动生效。
