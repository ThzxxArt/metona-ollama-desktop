# Metona Ollama Desktop 0.18.42 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（异步列表与操作失败降级）  
> 基线：0.18.41（功能提交 `78fe973`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 个问题：

### ① `/retry` 预保存失败导致重试不启动

`/retry` 在删除目标消息后先 `await db.saveSession`。若保存失败，异常直接抛出，Agent Loop 不会启动，界面也没有说明。

现在预保存失败只记录日志，重试继续；后续保存会再次尝试持久化。

### ② 记忆列表旧响应覆盖新列表

打开记忆面板、添加、删除都可能并发触发 `loadAllEntries`。旧请求后返回时，会用旧数据覆盖刚刷新出的列表。

现在 `renderList` 使用递增序列号，只允许最新请求更新列表与底部统计。

### ③ 记忆删除失败无提示

删除按钮的 `removeEntryById` 没有 `try/catch`，失败会产生未处理拒绝，列表也不刷新。

现在失败显示“删除记忆失败: …”，并保留当前列表。

### ④ MCP 服务器列表旧响应覆盖新列表

打开设置、启用/禁用、删除、添加都会刷新 MCP 列表；并发时旧响应可能覆盖新状态。

现在使用独立序列号，只有最新请求能更新列表。

### ⑤ 历史会话删除/导出失败无提示

历史列表的删除、导出、加载操作没有统一异常处理。数据库读取/删除失败时会产生未处理拒绝。

现在统一捕获并提示“操作失败: …”，同时记录警告日志。

---

## 2. 测试

- `tests/ui-components-chat.test.ts`：重试预保存失败继续、历史删除失败提示。
- `tests/ui-components-panels.test.ts`：记忆删除失败、记忆列表竞态、MCP 列表竞态。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.42.exe` | `a2f2a0fcb091cc3c2df696de0602e4a9e5e45fef49eb56511d72ffb73f0998f6` |
| Linux x64 | `Metona.Ollama.v0.18.42-x86_64.AppImage` | `ade366bd03314ec85fd942ade70cda328ff8ee6a5ec5170baf6127a28bcb23ed` |
| Linux x64 | `metona-ollama_0.18.42_amd64.deb` | `185900817417433c997434b84f76babf9ff42d4e8c37d1b4bc37bd0960b9984f` |
| macOS x64 | `Metona.Ollama.v0.18.42-mac-x64.zip` | `fb548f6b1ecd30807fa3619d3e74774858343051881f2b9ac1811abaeed449d1` |
| macOS arm64 | `Metona.Ollama.v0.18.42-mac-arm64.zip` | `5e29d12d0c241de8fbb7bebbba6afe600e826126d3fbb738124de05f01d5f4ce` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 预保存失败时重试结果只保存在内存，直到后续保存成功。
- 序列号只保证渲染顺序，不取消已发出的 IPC 请求。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.42 覆盖 0.18.41。
2. 无需修改设置；异步列表与失败提示自动生效。
