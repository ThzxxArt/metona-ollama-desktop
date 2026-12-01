# Metona Ollama Desktop 0.18.29 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（工具信封名称转义）  
> 基线：0.18.28（功能提交 `55636db`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### MCP 工具名可能破坏信封结构

`buildToolResultEnvelope` 把 `toolName` 原样插入：

```text
<<<TOOL_RESULT_START name="${toolName}">>>
```

内置工具名是安全标识符，但 MCP 工具名来自外部服务器，可能包含引号、换行或 `>`，破坏 `name` 属性结构，影响模型解析工具结果。

0.18.29 在写入信封前清理工具名：

- `"`、`'`、`<`、`>`、空白 → `_`
- 最长 120 字符
- 清理后为空 → `unknown`

结果内容与 header 的边界转义保持不变。

---

## 2. 测试

- `tests/tool-result-envelope.test.ts`：普通名称不变、恶意名称不破坏属性、清理后无引号/尖括号/空白。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.29.exe` | `待 Release workflow 生成后回填` |
| Linux x64 | `Metona.Ollama.v0.18.29-x86_64.AppImage` | `待 Release workflow 生成后回填` |
| Linux x64 | `metona-ollama_0.18.29_amd64.deb` | `待 Release workflow 生成后回填` |
| macOS x64 | `Metona.Ollama.v0.18.29-mac-x64.zip` | `待 Release workflow 生成后回填` |
| macOS arm64 | `Metona.Ollama.v0.18.29-mac-arm64.zip` | `待 Release workflow 生成后回填` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 工具名会被清理后展示，可能与 MCP 服务器原始名称略有差异。
- 结果内容与 header 的边界转义仍按 0.18.16 规则。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.29 覆盖 0.18.28。
2. 无需修改设置；信封名称清理自动生效。
