# Metona Ollama Desktop 0.19.2 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（Memory System 2.0 优化增强与缺陷修复）  
> 基线：0.19.1（功能提交 `b7c896d`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 变更内容

### ① embedding 缓存按条目增量失效

- 新增 SQLite `deleteMemoryEmbeddings(entryIds)` 与 main/preload/renderer 链路 `db:deleteMemoryEmbeddings`（校验 1–1000 项 ID）。
- 新增条目或仅修改 importance / tags / pinned / type 时不再清空全部向量，已有 embedding 缓存保留。
- 正文更新、替换、单条/批量删除只删除受影响条目的 ID；TTL 衰减仅删除被淘汰条目 ID，单纯 importance/decayStep 变化不触发向量清理。
- 缺少按 ID 删除能力或删除返回失败/抛错时自动回退 `clearMemoryEmbeddings()`，保证旧向量不残留。
- `clearAll` 使用全量清理。

### ② 语义检索并发优化

- 缺失向量最多 4 路并发调用 `/api/embed`（单次仍最多生成 50 条），替代逐条串行，显著缩短首次语义检索与工具等待时间。
- 单条 embedding 失败不影响其他条目；embedding epoch 继续阻止内容变更后的旧向量写回。

### ③ 工作空间/备份向量一致性

- `memory_embeddings` 表无工作空间列：工作空间切换调用 `initMemoryFile({ resetEmbeddings: true })` 清空全局向量，避免不同工作空间相同 ID 命中旧向量。
- `memory:init` 检测到文件格式非法重建（`recreated`）时清空向量缓存。
- 备份恢复 `writeMemoryFromBackup` 成功后清空向量缓存，避免恢复文件复用旧 ID 但内容不同时命中旧向量。

### ④ 检索增强

- 第 11 条之后的 `rule / preference / pinned` 不再被评分循环跳过，可通过关键词命中；自动全局注入上限仍为 10。
- `formatMemoryContext` 按 ID 去重并跳过空白正文。
- `documentTokens` 去重并限制模糊匹配词长 2–10，减少无意义编辑距离计算。
- memory 工具 `search` 的 `limit` 钳制为 1–50（schema 描述同步）。

### ⑤ 标签安全与一致性

- 新增/更新标签均参与 prompt injection / 敏感信息 / 不可见字符安全扫描。
- 显式标签与自动提取均为空时统一回退为 `untagged`，缓存与磁盘一致；替换/编辑正文时若旧标签仅 `untagged` 会重新提取标签。

### ⑥ 面板与鲁棒性

- 记忆面板添加对话框新增标签输入（逗号分隔，可留空自动提取，取消不会保存）。
- `getMemoryStats` 容忍缺失 tags 的旧条目。
- 帮助面板同步“添加（支持标签）”。

---

## 2. 测试

新增 10 项深度回归，并扩展既有测试：

- `tests/memory-v2-deep.test.ts`：embedding 按需清理、回退清空、TTL 精准删除 ID、并发向量生成、标签安全与 untagged 回退、init/备份清向量、>10 全局记忆命中、上下文去重跳过空白、统计缺失 tags。
- `tests/memory-service-io.test.ts`：12 条规则查询命中不被 Top10 截断，无关查询仍注入 10 条。
- `tests/ui-components-panels.test.ts`：添加标签输入、取消标签不保存、工作空间切换传 `resetEmbeddings: true`。
- `tests/agent-tool-registry.test.ts`：search limit 钳制 50。
- `tests/ipc-db.test.ts`、`tests/db-sqlite.test.ts`、`tests/main-preload.test.ts`、`tests/renderer-boot.test.ts`：批量删除 embedding IPC/DB/preload。

验证基线：

- 单元测试：96 个文件，2201 passed / 2 skipped
- 单元覆盖率：statements 94.39% / branches 85.49% / functions 95.32% / lines 95.78%
- E2E：12 passed
- 合并覆盖率：statements 97.95% / branches 86.71% / functions 95.94% / lines 98.27%
- `format:check`、`lint`、`typecheck`、`check:no-temperature`、build 全部通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.2.exe` | `c9059eedcfd6f23995eb4ef70f668dd7cbef9a1c5b79ee9b48cc9b3002838e05` |
| Linux x64 | `Metona.Ollama.v0.19.2-x86_64.AppImage` | `6479c6e97eec54bec2b5d85ad9d819be7fb574777e1c2f0dba3d6aa91c6f2f0d` |
| Linux x64 | `metona-ollama_0.19.2_amd64.deb` | `327d970a02a0316b459a9d18ba49a863588aa5c2e9fb23f979f66a657ec1e5cf` |
| macOS x64 | `Metona.Ollama.v0.19.2-mac-x64.zip` | `e11eebe1125da5ed6498e993ebd38a12d483382fd4cbb0fc80e52602881388ee` |
| macOS arm64 | `Metona.Ollama.v0.19.2-mac-arm64.zip` | `0954b214b5e9650b39149ffe91facdc02d30057520cac7409467c64373e20d03` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 0.18.x / 0.19.x 设置格式兼容，无新增设置键。
- `.metona` 文件头保持 `METONA3\0`，payload 仍为 `backupVersion: 4`；旧 v3 备份可导入。
- `db.deleteMemoryEmbeddings` 在类型上可选，旧 bridge 自动回退全量清理。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。

---

## 5. 已知限制

- 单日记忆 ID 上限 1000 条，达到后需清理旧记忆。
- 单条记忆正文上限 4000 字符，单文件上限 500 条。
- 语义检索单次最多新生成 50 条缺失向量（并发 4）；超过部分在后续检索中继续补齐。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.19.2 覆盖 0.19.1。
2. 首次升级后旧 embedding 缓存格式仍兼容；工作空间切换/备份恢复会自动清理全局向量缓存。
3. 建议首次升级前备份工作空间 `MEMORY.md`（`.metona` 导出也会包含它）。
