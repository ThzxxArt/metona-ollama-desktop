# Metona Ollama Desktop 0.18.51 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（核心运行时防护与恢复一致性）  
> 基线：0.18.50（功能提交 `5ac582a`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 组问题：

### ① 非法 `num_ctx` 未回退

`getEffectiveNumCtx` 直接返回 state 值，0、NaN 或负数会让后续上下文统计/压缩计算出错。

现在仅接受有限正数，否则回退默认 131072。

### ② metrics 的 runId 校验可被跳过

`recordToolCall` / `endSessionMetrics` 在 `currentMetricsRunId` 为空时跳过校验，带 runId 的旧调用仍会写入/结束当前指标。

现在只要传入 runId 就必须与当前 run 完全一致。

### ③ 轨迹降级存储遇到非数组崩溃

localStorage 中若是 `{}` 等非数组 JSON，降级写入展开失败，轨迹丢失。

现在解析到非数组时自动重建数组；读取非数组返回空数组。

### ④ 记忆重复 ID 与生成冲突

`validateMemoryMd` 不检查重复 ID；`generateMemoryId` 随机 5 次冲突后的时间后缀兜底也可能碰撞。

现在：

- 校验时记录已见 ID，重复即报错；
- 生成 ID 时顺序扫描 000–999 找空闲值，全部占用时抛明确错误。

### ⑤ 会话摘要恢复未规范化

从备份恢复摘要直接写 localStorage；非法项、缺失字段会进入后续处理。格式化时短文本也追加 `...`。

现在恢复与读取共用规范化逻辑（过滤非法项、补默认值、限制 10 条）；仅截断时追加省略号。

---

## 2. 测试

- `tests/ui-components.test.ts`：非法 NUM_CTX 回退。
- `tests/agent-services.test.ts`：runId 指标隔离；轨迹降级非数组重建。
- `tests/memory-service-io.test.ts`：重复 ID 校验。
- `tests/context-modules.test.ts`：摘要恢复过滤与规范化。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.51.exe` | `22543bba8c63344e88de722f6400d04397cffe794e75b2969a26130fd3866ee5` |
| Linux x64 | `Metona.Ollama.v0.18.51-x86_64.AppImage` | `1cf966fbaac12e073e1d417d9c8bda57e51a8a247a28ca154e2a2c2987eba5e5` |
| Linux x64 | `metona-ollama_0.18.51_amd64.deb` | `c8560962c378ae1e18f0222e4cd6714fbf0500a21cb85f0830943cd5ec544fb3` |
| macOS x64 | `Metona.Ollama.v0.18.51-mac-x64.zip` | `84201e439fc4544967f0a656f16809a4ab11e445aec7919e1eed811a3be4c5a8` |
| macOS arm64 | `Metona.Ollama.v0.18.51-mac-arm64.zip` | `208caf26d4a1e9ac6ead1a9a95e52cd619ee76fca4ce1032b744071cedc3387a` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 单日记忆 ID 上限 1000 条，达到后需清理旧记忆。
- 轨迹降级存储仍受 localStorage 配额限制。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.51 覆盖 0.18.50。
2. 无需修改设置；运行时防护与恢复修复自动生效。
