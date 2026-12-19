# Metona Ollama Desktop 0.18.49 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（核心持久化与调度一致性）  
> 基线：0.18.48（功能提交 `2d4889f`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 个问题：

### ① 文件内容与 API 内容未持久化

`ChatDB` 只保存 `files` 元数据，没有保存 `_fileContents` 和 `_apiContent`。重载会话后：

- 历史消息中的文件内容丢失；
- `/retry` 无法重新携带文件内容。

现在 attachments 完整保存/恢复/导入 `fileContents` 与 `apiContent`。

### ② 删除/清空/导入后消息追踪未清理

`ChatDB` 的 `_savedIdsBySession` / `_savedRowsBySession` 在删除会话、清空全部、导入会话后仍保留旧状态，后续保存可能跳过应写入的消息。

现在：

- `deleteSession` 清理对应会话追踪；
- `clearAll` 清理全部追踪；
- `importSessions` 后调用 `resetSavedMsgTracking`。

### ③ 写类 git 操作未独占批次

`git add/commit/checkout` 等写操作未纳入路径依赖检测，可能与文件读取/写入并行。

现在写类 git 与 `run_command` 一样独占批次；只读 `status/diff/log` 仍可并行。

### ④ 记忆访问统计包含未返回条目

`searchMemory` 在 `limit` 截断前就更新所有匹配条目的访问计数，导致模型未看到的记忆也增加访问次数，影响 TTL 衰减。

现在先截断再更新访问统计；`search()` 也在语义合并与最终 limit 后统一记录。

### ⑤ 错误模式 LRU 未刷新

`recordErrorPattern` 命中已有错误时只增加计数，不更新 Map 顺序，FIFO 淘汰可能移除最近仍频繁出现的错误。

现在命中后删除并重新插入到 Map 末尾。

---

## 2. 测试

- `tests/renderer-chat-db.test.ts`：文件内容/API 内容保存、读取、导入；删除/清空/导入清理追踪。
- `tests/agent-tool-planning.test.ts`：写类 git 独占批次、只读 git 可并行。
- `tests/memory-service.test.ts`：limit 只更新返回条目访问统计。
- `tests/agent-safety.test.ts`：错误模式命中刷新 LRU。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.49.exe` | `158f2ec7fdb381b452198827d82f0516cf7277d13ad444c2c13d00bac0a5b348` |
| Linux x64 | `Metona.Ollama.v0.18.49-x86_64.AppImage` | `4f539c7ec7d09e978c5047feb36e29746ef17507c67682011e82bc3421e9f7ed` |
| Linux x64 | `metona-ollama_0.18.49_amd64.deb` | `73b2ba190257c43bdf71517f53e3bb58cd5c7a183baac002cafec03df77eb3f3` |
| macOS x64 | `Metona.Ollama.v0.18.49-mac-x64.zip` | `4ac5176fc060a7b2f459c1d92dfd55a1211bc5467c3622e6eee0465f29f781a8` |
| macOS arm64 | `Metona.Ollama.v0.18.49-mac-arm64.zip` | `3238793b8239351b16cc3d89d7cb0e535a937331b17791cecf7eee4c4abf8505` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 文件内容与 API 内容会随 attachments JSON 存储，附件较多时数据库体积会增加。
- 写类 git 独占批次会减少并发度，但避免工作区读写竞态。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.49 覆盖 0.18.48。
2. 无需修改设置；附件持久化、批次调度与统计修复自动生效。
