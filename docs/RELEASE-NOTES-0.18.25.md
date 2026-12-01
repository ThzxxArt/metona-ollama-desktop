# Metona Ollama Desktop 0.18.25 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（度量历史上限一致性）  
> 基线：0.18.24（功能提交 `fc69544`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 内存度量历史无限增长

`endSessionMetrics` 向内存数组无限追加，只有写 localStorage 时才截断 100 条。长时间使用后 UI 内存历史可能超过 100 条，并与持久化数据不一致。

0.18.25 在 end 后同步裁剪内存历史到 100 条。

### load 重复叠加、备份恢复不截断

- `loadMetricsHistory` 原先不清空数组、也不截断；重复调用会叠加。
- `restoreMetricsBackup` 持久化写 100 条，但内存重建使用完整数据。

现在：

- load 前清空，只恢复最近 100 条；
- 备份恢复的持久化与内存都使用最近 100 条。

---

## 2. 测试

- `tests/agent-services.test.ts`：105 个 session 后上限 100；重复 load 不叠加；备份恢复只保留最近 100。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.25.exe` | `3f139bcc22fc51e03fdfe280d2c2e53c02dcc82c51e5b2638f11674e4c17c6b0` |
| Linux x64 | `Metona.Ollama.v0.18.25-x86_64.AppImage` | `f478c530cca5ff47a1466f12f5098510e1bc3d30aea951a989fd8469747f2770` |
| Linux x64 | `metona-ollama_0.18.25_amd64.deb` | `b323d9113de419207155427363c085e084a9d34be0e26de8ca613ac4095513f7` |
| macOS x64 | `Metona.Ollama.v0.18.25-mac-x64.zip` | `070da58ec2820938beb9ad299afe012e15a100f7d21d390d913205018ae040c0` |
| macOS arm64 | `Metona.Ollama.v0.18.25-mac-arm64.zip` | `819e3758a783b54a9faf775457d575518760b7c473f6a495adc3ae76dc88e35d` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 只保留最近 100 个会话的度量；更早数据不会出现在仪表盘或备份中。
- 备份中的工具调用明细仍按 200 条截断。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.25 覆盖 0.18.24。
2. 无需修改设置；度量历史自动按 100 条上限维护。
