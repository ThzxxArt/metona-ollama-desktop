# Metona Ollama Desktop 0.18.11 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（Harness 上下文预算治理）  
> 基线：0.18.10（功能提交 `88cfad5`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 工具消息裁剪后压力快照未刷新

OBSERVING 状态原先只在函数开头读取一次上下文压力。工具消息裁剪后虽然重新计算了统计信息，但后续的“按压力截断长工具结果”和“合并连续消息”仍使用裁剪前的旧压力，可能出现：

- 已经释放上下文，却继续按高压力过度截断；
- 裁剪前低压力、裁剪后压力升高，却没有及时合并/截断。

0.18.11 在裁剪后重新取压力，后续策略统一使用最新值。

### 上下文预算常量集中

新增 `agent/harness-budget.ts`，集中维护：

- 工具消息保留上限：low 80 / medium 60 / high 40 / critical 30。
- 工具结果截断阈值：high 5000 / critical 3000 字符，low/medium 不截断。
- 归档：第 6 轮起每 3 轮，保留尾部 10 条，阈值 1500 字符。
- 诊断：每 15 轮；检查点：每 20 轮。
- 截断：第 11 轮起每 5 轮，保留尾部 15 条。
- ephemeral 清理：第 2 轮起每 10 轮，使用率高于 0.7 时跳过。
- 合并连续消息：仅 medium/high 压力。

行为与 0.18.10 保持一致，便于审计和后续调参。

---

## 2. 测试

- 新增 `tests/agent-harness-budget.test.ts`：压力分级、未知压力回退、截断阈值、生命周期常量。
- 扩展 `tests/agent-states.test.ts`：裁剪前后压力变化时使用最新压力。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.11.exe` | `d1f8e2ecfe4ab38e268c2cd44d0f9393c0e700ffa12c49a4cfc7c4fd8e6fc627` |
| Linux x64 | `Metona.Ollama.v0.18.11-x86_64.AppImage` | `8c3e223ada9f4e6005b04039b4c831c8e0e038eae1b63d113d4e270f0a79b408` |
| Linux x64 | `metona-ollama_0.18.11_amd64.deb` | `c29ab4864920c3fdac801b517d4f1c21ac2d260ebea84f9c1c43dd4812471fc2` |
| macOS x64 | `Metona.Ollama.v0.18.11-mac-x64.zip` | `d21ae49087c71cf3cfe74b1fd9e97292d9838ef28d6e4667d7d2d32dccab91b1` |
| macOS arm64 | `Metona.Ollama.v0.18.11-mac-arm64.zip` | `5bdaab051f76563d47e0fde7315e5da9c8e488da70c2a9cf12ea035b6bc58051` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 工具消息上限与截断阈值仍是固定预算，不根据模型实际上下文窗口自动缩放；用户可通过 `num_ctx` 控制总预算。
- 截断只作用在旧工具结果，最近 15 条消息保持完整。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.11 覆盖 0.18.10。
2. 无需修改设置；上下文预算治理自动生效。
