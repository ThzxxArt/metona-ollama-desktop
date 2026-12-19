# Metona Ollama Desktop 0.18.45 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（输入提示词前缀缓存命中率）  
> 基线：0.18.44（功能提交 `d75a5b6`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 优化内容

### ① 动态上下文移出 system prompt

此前相关记忆、历史会话摘要、工作空间目录、运行时状态、日期都拼在 system prompt 中。它们每轮都可能变化，一旦变化，后面所有历史消息与当前用户消息都无法命中前缀缓存。

现在 system prompt 只保留跨轮稳定内容：

- SOUL.md / AGENTS.md 行为文件
- 安全规则
- Harness 执行协议
- 环境信息
- USER.md

日期、记忆、摘要、工作空间、运行时状态统一放到当前 user 消息尾部的 `[本轮动态上下文]`。

### ② 日期不再打断稳定前缀

`[日期]` 从稳定 system 前缀中拆出，归入动态尾部。跨天使用时不会再让整个 system + 历史前缀失效。

### ③ 预算内保留完整历史

`buildContext` 在消息数超过窗口时先尝试完整历史：

- 完整历史仍在 `maxTokens` 预算内：保留全部消息，维持 append-only 稳定前缀；
- 只有真正超预算时才回退到摘要 + 滑动窗口。

### ④ 历史上限 30 → 200

`buildHistoryMessages` 默认上限由 30 提升到 200，发送与 `/retry` 路径同步改为 200。30 条之后不再每轮从头部滑出旧消息，前缀得以延续。

### ⑤ MCP 工具按名称排序

`refreshMCPTools` 对 MCP 工具按名称排序。工具定义位于请求前缀，服务端返回顺序变化不再导致工具区缓存失效。

---

## 2. 测试

- `tests/agent-states.test.ts`：动态上下文只在 user 尾部、不同查询 system 前缀一致。
- `tests/build-context.test.ts`：预算内保留全历史、追加消息前缀稳定、超预算仍裁剪。
- `tests/history-builder.test.ts`：默认历史上限提升。
- `tests/agent-tool-registry.test.ts`：MCP 工具稳定排序。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.45.exe` | `待 Release workflow 生成后回填` |
| Linux x64 | `Metona.Ollama.v0.18.45-x86_64.AppImage` | `待 Release workflow 生成后回填` |
| Linux x64 | `metona-ollama_0.18.45_amd64.deb` | `待 Release workflow 生成后回填` |
| macOS x64 | `Metona.Ollama.v0.18.45-mac-x64.zip` | `待 Release workflow 生成后回填` |
| macOS arm64 | `Metona.Ollama.v0.18.45-mac-arm64.zip` | `待 Release workflow 生成后回填` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 超过 token 预算后仍会摘要/裁剪旧消息，此时前缀会发生变化。
- 本轮动态上下文随 user 消息发送，不写回会话历史；下一轮会重新生成。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.45 覆盖 0.18.44。
2. 无需修改设置；前缀缓存优化自动生效。
