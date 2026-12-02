# Metona Ollama Desktop 0.18.34 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（持久化读取稳定性）  
> 基线：0.18.33（功能提交 `6809e9d`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 同毫秒消息顺序不稳定

SQLite 查询只按 `created_at` 排序。并行工具结果、快速回复可能落在同一毫秒，返回顺序不保证，可能导致工具调用与结果错位。

以下查询增加 `rowid` 第二排序键：

- `getAllSessions`
- `getAllSessionsData`（sessions/messages）
- `getMessagesBySession`
- `getToolAuditsBySession`
- `exportAllSessions`

同一时间戳下按插入顺序返回。

### 会话摘要存储损坏污染读取

`loadSessionSummaries` 只校验 JSON 能否解析。若 localStorage 是 `{}`、非数组或旧字段缺失，后续格式化可能报错或展示异常。

现在：

- 校验 JSON 结果是数组；
- 过滤缺少 `id` / `goal` / `summary` 的条目；
- 最多保留 10 条；
- `createdAt` / `toolsUsed` / `keyFindings` / `tokenUsage` 缺失时给安全默认值。

---

## 2. 测试

- `tests/db-sqlite.test.ts`：同时间戳消息按插入顺序返回，全量导出一致。
- `tests/context-modules.test.ts`：损坏/非数组/旧字段摘要安全读取，最多 10 条。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.34.exe` | `45cb5d4b37c04ec6b488b66026c09e2b6787f7bf7777aaf0c68fe333f9038512` |
| Linux x64 | `Metona.Ollama.v0.18.34-x86_64.AppImage` | `f252df753514dd999c21cd2883084ae078f5efedffbdb83009a1ff4163eacbf5` |
| Linux x64 | `metona-ollama_0.18.34_amd64.deb` | `bc7fe59767df292e45a8332939c2efeba2fa71959c2608f1cf7295a6824e2d47` |
| macOS x64 | `Metona.Ollama.v0.18.34-mac-x64.zip` | `ed680930272aa6bde21e6f75ec121eed78905f4aadbe70bdfca601de8ebe4ed3` |
| macOS arm64 | `Metona.Ollama.v0.18.34-mac-arm64.zip` | `996e9151ef679c4c844819a197533882c93926813efdaf1b5a3beff2e33918cf` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- `rowid` 只保证同一数据库内插入顺序；导入/恢复的旧数据以导入顺序为准。
- 会话摘要仍只保留最近 10 条。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.34 覆盖 0.18.33。
2. 无需修改设置；读取顺序与损坏数据降级自动生效。
