# Metona Ollama Desktop 0.18.31 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（结果不可变与不完整 run 收尾）  
> 基线：0.18.30（功能提交 `1de1c26`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 工具结果截断修改原始对象

`truncateToolResult` 只做浅拷贝，数组内的对象与原始 `result` 共享。截断内部 `content` / `stderr` 等字段时会反向修改原始工具结果。

0.18.31 改为：

- 数组先按 50 条裁剪；
- 需要截断的内部字段创建对象副本；
- 原始数组元素保持不变；
- 仍记录 `_original_*_count`。

### 不完整 run 仍写会话摘要

达到最大轮次或最终空响应仍会生成并保存会话摘要，污染下一轮历史参考。

现在：

- 最大轮次 → `ctx.loopFailed = true`
- 最终仍无可见内容 → `ctx.loopFailed = true`
- `finally` 跳过摘要并清理记忆 timer

### 摘要只取最后一条 assistant

末尾 assistant 内容为空时，摘要为空。现在从末尾向前找最近一条非空 assistant 内容。

---

## 2. 测试

- `tests/tools-modules.test.ts`：截断不修改原始嵌套对象。
- `tests/agent-engine-flow.test.ts`：最大轮次、最终空响应不保存摘要。
- `tests/context-modules.test.ts`：末尾空 assistant 回退到有效回答。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.31.exe` | `a0eaa9224a78a50c8772d84bf01d129afc57c1f75211289738d0d6389bfd9cd5` |
| Linux x64 | `Metona.Ollama.v0.18.31-x86_64.AppImage` | `8d9ce8e4bb699a6e12a3390b5254587721224a189d58ebbff9f7fd7e27fb965e` |
| Linux x64 | `metona-ollama_0.18.31_amd64.deb` | `29267028a83c6eb30b681d622e9dda1175ebebbefaaf318712c995e23a756c70` |
| macOS x64 | `Metona.Ollama.v0.18.31-mac-x64.zip` | `71aa6dbdfc2fdd01c73b772bd16cf9c91d53343bf0a8e544e8280f669d62d3b1` |
| macOS arm64 | `Metona.Ollama.v0.18.31-mac-arm64.zip` | `ac7a36a4a5151e8ea1e5ff19df38e99a67041a5607fe72b567a7a7724cb27b90` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 工具结果截断阈值与数组条数上限不变。
- 最大轮次现在不写摘要；如需保留部分结果，请查看当轮最终答复与工具记录。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.31 覆盖 0.18.30。
2. 无需修改设置；截断与收尾策略自动生效。
