# Metona Ollama Desktop 0.18.6 发布说明

> 发布日期：2026-11-30  
> 类型：Patch（遗留 P2 根治）  
> 基线：0.18.5（功能提交 `ecf0ce2`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`；0.18.5 备份可直接导入。
- 不发送 `temperature`，不引入模型名能力表。

---

## 2. 修复内容

### 记忆生命周期

- fact 类型记忆现在真正按 30 天步长衰减 importance（仅 importance < 8 且未被访问保护的条目）。
- 衰减产生变更时即使没有删除条目也会持久化，避免“内存衰减、磁盘不变”。
- rule 永久免疫；preference 仍按 90 天/低重要性清理。
- 图片-only 消息会注入全局 rule/preference 记忆，不再丢失行为规则。

### Token 统计

- 压缩摘要消息不再被当作新的用户轮次；轮次总数、平均值与图表只统计真实用户消息。

### 审计轨迹

- 每次工具执行都会写入一条 trace（会话、轮次、思考、工具名、参数、观察结果、错误模式）。
- 沿用 5 秒缓冲、20 条强制 flush、3 次重试与 localStorage 降级，不阻塞主循环。

### 启动性能

- 主进程 `/api/tags` 增加 2 秒短缓存，合并启动时 `testConnection`、`loadModels` 与设置刷新的重复请求。
- 配置变更会主动失效缓存。
- 模型能力探测改为最大 4 并发，并复用已有能力缓存；单个模型失败不影响其他模型。

### 工具选择

- 删除失效的语义工具过滤层，始终返回全部启用工具，避免关键词误判导致工具缺失。
- 18 个内置工具的完整定义体积可控；MCP 工具仍由用户启用控制。

---

## 3. 测试与覆盖率

- 单元测试：**89 个文件**（新增/扩展 8 个测试文件）
- 单元覆盖率与合并覆盖率以本地/CI 最终结果为准，门槛保持 85% 不降低。
- E2E 保持 12 条，覆盖启动、设置、工具、搜索、历史、最小窗口与三档布局。

---

## 4. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.6.exe` | `待 Release workflow 生成后回填` |
| Linux x64 | `Metona.Ollama.v0.18.6-x86_64.AppImage` | `待 Release workflow 生成后回填` |
| Linux x64 | `metona-ollama_0.18.6_amd64.deb` | `待 Release workflow 生成后回填` |
| macOS x64 | `Metona.Ollama.v0.18.6-mac-x64.zip` | `待 Release workflow 生成后回填` |
| macOS arm64 | `Metona.Ollama.v0.18.6-mac-arm64.zip` | `待 Release workflow 生成后回填` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 5. 已知限制

- `/models` 缓存仅 2 秒；用户刚在服务端拉取新模型时可能需要重新打开模型列表。
- 记忆 importance 衰减只针对旧 fact；已有大量低重要性记忆时，首次搜索可能触发一次写回。
- 图片-only 注入上限 6 条全局 rule/preference，避免系统提示膨胀。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.6 覆盖 0.18.5。
2. 首次搜索记忆时可能执行一次 TTL 衰减写回，属于预期行为。
3. 如需回退，直接安装 0.18.5；数据库与备份格式兼容。
