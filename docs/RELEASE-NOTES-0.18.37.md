# Metona Ollama Desktop 0.18.37 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（手动压缩与撤销的并发/保存一致性）  
> 基线：0.18.36（功能提交 `dd7220d`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 压缩期间发送消息会被旧快照覆盖

`/compress` 发起 LLM 摘要后，用户仍可继续发送消息。压缩完成时使用开始时的消息快照重建会话，等待期间产生的新消息会被丢弃。

现在压缩开始时记录当前会话 ID：

- 同一会话在压缩期间发送消息会提示“正在压缩上下文，请稍候”；
- 其他会话不受影响，仍可正常发送；
- 压缩成功、空摘要或异常后自动清理标记。

### 旧会话压缩完成打断新会话流式输出

压缩期间切换到新会话并开始生成后，旧会话压缩完成会执行 `clearMessagesDOM()` + `renderMessages()`，清掉新会话的流式 placeholder。

现在只有压缩会话仍是当前会话时才重建 DOM；已切换时只保存旧会话，不触碰当前界面。

### 压缩保存失败被误报为压缩失败

LLM 摘要成功、内存会话已更新后，若 SQLite 保存失败，原逻辑进入异常分支并提示“压缩失败”，但界面未刷新。

现在保存失败只记录日志，内存压缩结果、渲染和“已压缩”提示继续完成。

### 撤销保存失败导致界面不更新

`/undo` 在内存中删除消息后等待 `saveSession`，保存失败会抛错，后续 `renderMessages` 与成功提示都不会执行。

现在保存失败只记录日志，内存撤销与界面刷新继续完成。

---

## 2. 测试

- `tests/ui-components-chat.test.ts`：同会话压缩期间发送拦截、其他会话放行、旧会话压缩不重建新会话 DOM、压缩/撤销保存失败降级。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.37.exe` | `待 Release workflow 生成后回填` |
| Linux x64 | `Metona.Ollama.v0.18.37-x86_64.AppImage` | `待 Release workflow 生成后回填` |
| Linux x64 | `metona-ollama_0.18.37_amd64.deb` | `待 Release workflow 生成后回填` |
| macOS x64 | `Metona.Ollama.v0.18.37-mac-x64.zip` | `待 Release workflow 生成后回填` |
| macOS arm64 | `Metona.Ollama.v0.18.37-mac-arm64.zip` | `待 Release workflow 生成后回填` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 压缩仍是一次非流式的完整 LLM 调用，期间不能中止。
- 保存失败只记录日志，不会自动重试；下次保存会话时会再次持久化。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.37 覆盖 0.18.36。
2. 无需修改设置；手动压缩的并发保护与保存降级自动生效。
