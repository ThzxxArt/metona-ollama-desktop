# Metona Ollama Desktop 0.18.32 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（工具结果归档/截断边界完整性）  
> 基线：0.18.31（功能提交 `e097baa`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 归档后信封缺少结束边界

`compactOldToolResult` 直接截取前 500 字符：

```text
<<<TOOL_RESULT_START ...>>>
[前 500 字符]
（缺少 <<<TOOL_RESULT_END>>>）
```

现在先剥离信封标记，再取摘要，并用 `buildToolResultEnvelope` 重新封装。

### 归档判断不幂等

归档判断从 `startsWith('[工具结果已归档]')` 改为 `includes`，信封包裹后的归档内容不会再次归档。

### 压力截断切掉单侧边界

`smartTruncateByToolType` 的 `head` / `tail` 策略可能切掉开始或结束边界。现在截断后由 `ensureToolResultEnvelope` 补齐缺失边界。

---

## 2. 测试

- `tests/agent-safety.test.ts`：归档信封完整、幂等。
- `tests/tool-result-envelope.test.ts`：head/tail 截断补齐边界。
- `tests/agent-states.test.ts`：高压力截断信封后仍以结束边界收尾。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.32.exe` | `fcb2e666388cd07db9d4efb88c167b562143ce08b6e530b3024da648269cd2a7` |
| Linux x64 | `Metona.Ollama.v0.18.32-x86_64.AppImage` | `995ee84a5ca538e58b4b438f690a719b4736eff308c6aeb59be8e31b93616f3d` |
| Linux x64 | `metona-ollama_0.18.32_amd64.deb` | `30d5d00a3d3de83c18c05054e4ed255bb6a436ce2ee9e4b2ab26e25a9ae266cf` |
| macOS x64 | `Metona.Ollama.v0.18.32-mac-x64.zip` | `645aa6b878487c59f4220ff28a3344c8a8ddda1c88e73faababc9e03524ec1eb` |
| macOS arm64 | `Metona.Ollama.v0.18.32-mac-arm64.zip` | `d61259ce9326de6bd20d37c3b5085b8a1c3d4f21284524389a16c0970b39c888` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 归档摘要仍只保留前 500 字符，完整内容在离线缓存中。
- 边界补齐只针对已使用信封的工具结果。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.32 覆盖 0.18.31。
2. 无需修改设置；归档/截断边界修复自动生效。
