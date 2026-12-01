# Metona Ollama Desktop 0.18.28 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（会话读取容错）  
> 基线：0.18.27（功能提交 `10d9ea7`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 单条损坏 JSON 导致整个会话加载失败

`ChatDB._rowToMessage` 直接对数据库里的 `images` / `tool_calls` 做 `JSON.parse`。旧版本数据、异常退出或手工编辑造成 JSON 损坏时，`getSession` 会整体 reject，用户可能看到空白会话或加载失败。

0.18.28 增加 `parseJsonSafe`：

- 非字符串/空串 → `undefined`
- JSON 解析失败 → `undefined`
- `images` 与 `tool_calls` 都改用它
- 同会话后续正常消息仍能加载

attachments 原本已有独立容错解析，保持不变。

---

## 2. 测试

- `tests/renderer-chat-db.test.ts`：损坏 `images` / `tool_calls` 不抛错、字段降级、后续消息正常。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.28.exe` | `1ce5632412c8ef6fc0e7efa21416b60ace62bde8211561fc19d68bdc522785d5` |
| Linux x64 | `Metona.Ollama.v0.18.28-x86_64.AppImage` | `f6f4ad29217cc9b4b7d4e97df5dcd4477c558d09077178cc3bf959247650bc06` |
| Linux x64 | `metona-ollama_0.18.28_amd64.deb` | `f66e835e1949106c3ad81516370c4db63c0d0c035d1c03a94d48d9d8abf230ba` |
| macOS x64 | `Metona.Ollama.v0.18.28-mac-x64.zip` | `ba33a86cdf7b15cc2d320eaffdfc913cde99e31c4f275ea139c11f561d5494a1` |
| macOS arm64 | `Metona.Ollama.v0.18.28-mac-arm64.zip` | `0e4829732cfdd74d23905f1db318dc212331e255ce458a737da6e3d36510ea71` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 容错只避免加载失败，不会修复或回填损坏的字段内容。
- `attachments` 仍按原有逻辑容错。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.28 覆盖 0.18.27。
2. 无需修改设置；损坏字段会自动降级。
