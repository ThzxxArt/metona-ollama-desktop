# Metona Ollama Desktop 0.18.24 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（失败收尾治理）  
> 基线：0.18.23（功能提交 `7454130`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 失败 run 仍写入会话摘要

非中止的流式异常会走 `handleThinking` 的“异常完成”路径，正常返回到外层循环，`loopFailed` 保持 false。`finally` 仍会生成并保存会话摘要，把失败 run 当成正常会话供下一轮参考。

看门狗强制终止也没有标记失败。

0.18.24 增加 `LoopContext.loopFailed`：

- 流式异常重试耗尽 → `ctx.loopFailed = true`
- 看门狗终止 → `ctx.loopFailed = true`
- `finally` 使用 `loopFailed || ctx.loopFailed` 判断失败
- 失败 run 跳过会话摘要，并立即清理记忆提取 timer

正常完成仍按原逻辑保存摘要。

---

## 2. 测试

- `tests/agent-engine-flow.test.ts`：流式异常、看门狗终止不保存摘要；正常完成仍保存。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.24.exe` | `95f8511d00f154006b22f31618d8bc3334b12aa92f64343fa88966ba668cd3d3` |
| Linux x64 | `Metona.Ollama.v0.18.24-x86_64.AppImage` | `012ff11afe55d5cd76fcca093ca1700cf7776cae4d9c03e1f229643b2f3f86c8` |
| Linux x64 | `metona-ollama_0.18.24_amd64.deb` | `daf2d3b7e4bc886e15f5ddeee82bac85b32bf4e1bcb0bf5bb48e868762cb0f13` |
| macOS x64 | `Metona.Ollama.v0.18.24-mac-x64.zip` | `fa7a087b6d6ef0671ca3b0ee0833d8203bb86ca98cd987ef825c298c1b7d2aec` |
| macOS arm64 | `Metona.Ollama.v0.18.24-mac-arm64.zip` | `819ebdcc57fe7275bc5960dd5d053eaf03d854ef3d1794378fe5435c026f7e75` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 达到最大轮次仍视为部分完成，会保存摘要；如不希望保留可手动清理历史会话摘要。
- Agent metrics 仍记录失败 run，用于诊断；只有会话摘要被跳过。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.24 覆盖 0.18.23。
2. 无需修改设置；失败收尾策略自动生效。
