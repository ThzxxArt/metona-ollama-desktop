# Metona Ollama Desktop 0.18.43 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（设置面板失败反馈）  
> 基线：0.18.42（功能提交 `47e2d95`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 7 个问题：

### ① MCP 列表加载失败无提示

读取 MCP 服务器/状态失败时会产生未处理拒绝，面板保持旧内容。

现在捕获失败，列表显示“加载 MCP 服务器失败，请稍后重试。”，并记录错误日志。

### ② MCP 启用/禁用失败无提示

切换按钮的 `toggleMCPServer` 没有异常处理。

现在失败显示“切换 MCP 服务器失败: …”，保留当前列表。

### ③ MCP 删除失败无提示

删除按钮的 `removeMCPServer` 没有异常处理。

现在失败显示“删除 MCP 服务器失败: …”。

### ④ MCP 添加失败无提示

添加流程失败会产生未处理拒绝。

现在失败显示“添加 MCP 服务器失败: …”，并保留输入框内容，便于修正后重试。

### ⑤ 工具模式保存失败徽章不更新

`saveSetting` 失败会中断 change 回调，徽章保持旧状态。

现在失败只记录日志，内存模式、徽章与提示继续更新，并提示“工具执行模式已切换，但保存失败”。

### ⑥ SearXNG 开关保存失败状态不一致

开关先改内存/UI，再写数据库；写入失败时内存显示已启用，但重启后恢复旧值。

现在失败时回滚 `searxngConfig.enabled`、checkbox 与 badge，并提示错误。

### ⑦ SearXNG 配置保存失败无提示

`saveSettingsBatch` 失败会产生未处理拒绝。

现在显示“保存 SearXNG 配置失败: …”，不再进入成功路径。

---

## 2. 测试

- `tests/ui-components-panels.test.ts`：MCP 加载/切换/删除/添加失败、SearXNG 开关/配置保存失败。
- `tests/ui-components.test.ts`：工具模式保存失败仍更新徽章。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.43.exe` | `69dcff875e4ac9247f9d6bb61320564c2a8307262f4a21f7955e5b2a5c105cb0` |
| Linux x64 | `Metona.Ollama.v0.18.43-x86_64.AppImage` | `1b34844681eb665a53dc4344856b5342d3bb9abd2abe9c17ab5223ed88e34fa3` |
| Linux x64 | `metona-ollama_0.18.43_amd64.deb` | `15efdb0f7a7d65149159a39a0413957787b1669acd502233cb99de5ebf5c6260` |
| macOS x64 | `Metona.Ollama.v0.18.43-mac-x64.zip` | `4875b54aedb7c1308cbdaf758a0322165f3455f4e541970696bf01a83f968a37` |
| macOS arm64 | `Metona.Ollama.v0.18.43-mac-arm64.zip` | `88096191ebbdeab0d714576936f9ba3b75e9c511847a6c0edb09d93a0f20e725` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 工具模式保存失败后改动仅存在于本次运行，重启会恢复数据库中的旧值。
- MCP 操作失败后不会自动重试，需用户再次点击。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.43 覆盖 0.18.42。
2. 无需修改设置；设置面板的失败反馈与回滚自动生效。
