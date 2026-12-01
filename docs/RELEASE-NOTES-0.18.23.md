# Metona Ollama Desktop 0.18.23 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（工具执行耗时记录修复）  
> 基线：0.18.22（功能提交 `9ccd61b`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 工具耗时几乎恒为 0

`ToolCallRecord.timestamp` 在工具执行完成时才写入，但结果头、Agent metrics 和工具审计都用：

```ts
Date.now() - record.timestamp
```

计算耗时，导致显示和落库的 `duration_ms` 几乎恒为 0。

0.18.23 在工具实际执行/重试路径记录 `durationMs`：

- 成功、失败、中止、重试耗尽都带真实耗时；
- 工具结果头显示真实 `耗时:Nms`；
- Agent metrics 与 `saveToolAudit.duration_ms` 使用真实耗时。

### 历史消息不再使用时间差

历史构建原先用 `Date.now() - tc.timestamp`，会把“调用距离现在的时间”当成执行耗时，可能显示几个小时。

现在：

- 有 `durationMs` → `耗时:123ms`；
- 旧数据没有 `durationMs` → `耗时:未知`。

---

## 2. 测试

- `tests/agent-engine-flow.test.ts`：写工具审计 `duration_ms` 覆盖真实执行延迟（>=10ms）。
- `tests/history-builder.test.ts`：历史记录使用 `durationMs`；旧记录显示“未知”。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.23.exe` | `c8c88e3f3a05298e37fb0690d248f0a55d42b808b1ec8c8719f1e986d11570e2` |
| Linux x64 | `Metona.Ollama.v0.18.23-x86_64.AppImage` | `a4eabc419f93b71a86241a972f25487757e8707c4cadf9c5b5c04ccdd9ece8cb` |
| Linux x64 | `metona-ollama_0.18.23_amd64.deb` | `bfc0e0e4bd898268d0bd68eb28ffbce3cf394e495ced552bd2764050d761d0d9` |
| macOS x64 | `Metona.Ollama.v0.18.23-mac-x64.zip` | `ddfe94e26fe878bd2f4418233925ad88e3e975f419834ffbb9bcc4a9c405db57` |
| macOS arm64 | `Metona.Ollama.v0.18.23-mac-arm64.zip` | `36f10e8ba0b1a40eda14f099df778cc90b0aead7c045c5c79897343ad4c80542` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 旧会话的工具记录没有 `durationMs`，历史头显示“未知”。
- 耗时包含同一次工具调用内的自动重试与退避，不拆分单次尝试。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.23 覆盖 0.18.22。
2. 无需修改设置；耗时记录自动生效。
