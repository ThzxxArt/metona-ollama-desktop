# Metona Ollama Desktop 0.18.26 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（度量备份恢复完整性）  
> 基线：0.18.25（功能提交 `4e162b6`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 备份恢复丢失工具调用明细

`getMetricsBackup` 会导出工具调用明细（最多 200 条），但 `restoreMetricsBackup` 重建内存历史时写死：

```ts
toolCalls: []
```

恢复后：

- 度量仪表盘工具热力图没有数据；
- 会话工具成功率按“无工具调用”显示为 100%；
- 备份中的工具耗时/失败信息丢失。

0.18.26 在恢复时保留并规范化工具调用明细：

- 只接受数组；
- 过滤非对象条目；
- 最多 200 条；
- `name` / `status` 缺失时回退 `unknown`；
- 仅保留数值型 `duration`。

`loadMetricsHistory` 与 `restoreMetricsBackup` 共用同一函数。

---

## 2. 测试

- `tests/agent-services.test.ts`：备份恢复保留工具名称、状态与耗时。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.26.exe` | `75dc0b9dcb20605745e4be6aaa4e637512fd4151dff7e76b81f21a022ab0088b` |
| Linux x64 | `Metona.Ollama.v0.18.26-x86_64.AppImage` | `f91ef303fa2e0958f3acf0bf6f6c9b3474514b755ca64beb83a816622d244af3` |
| Linux x64 | `metona-ollama_0.18.26_amd64.deb` | `1b456ecc8281bff493b39bc8ed96adb51a0d9416670bc2dc37acade15956de2e` |
| macOS x64 | `Metona.Ollama.v0.18.26-mac-x64.zip` | `1d2d03cb9ab3bb30431d5644d831d3b9e861532c7b152e3e9c833a71c7b7bb45` |
| macOS arm64 | `Metona.Ollama.v0.18.26-mac-arm64.zip` | `74018772ccc46a54661c46366b6711b9329fd2995264496edbd05422865d0055` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 工具调用明细仍最多保留 200 条。
- 备份恢复只重建最近 100 个会话。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.26 覆盖 0.18.25。
2. 无需修改设置；备份恢复自动保留工具明细。
