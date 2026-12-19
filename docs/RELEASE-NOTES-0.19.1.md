# Metona Ollama Desktop 0.19.1 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（Memory System 2.0 深度测试与缺陷修复）  
> 基线：0.19.0（功能提交 `6d0f6f5`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版聚焦 Memory v2 深度测试与缺陷修复，共 8 组改动：

### ① 检索与注入

- **空白查询短路**：`search()` 对 trim 后为空的查询直接返回 `[]`，不再触发 TTL 或 `/api/embed` 调用。
- **结果名额平衡**：`searchMemory` 在 `limit > 0` 时至少为查询命中保留一半名额，避免大量 rule/preference/pinned 全局记忆把相关事实挤出结果；查询命中结果按 ID 去重。
- **语义向量一致性**：余弦相似度非有限值归零；新增 embedding epoch，内容写入清理缓存后，并发中的旧语义检索不会再把旧向量写回 DB；写入等待缓存清理完成。
- **注入清理**：伪造 `TOOL_RESULT_START/END` 边界的大小写变体统一转义为大写占位符。

### ② 自动提取

- 模型响应 `entries` 中包含 `null` 或非对象条目时跳过该项并继续保存其余有效条目，不再整批返回 0 或丢失已保存计数。
- 服务层检查 `memoryAutoExtract` 开关，关闭时不调用模型。
- 会话指纹 Map 限制最多 100 个键；响应后检测到中止不写入且不记录指纹；`clearAll` 继续重置指纹。

### ③ 生命周期与编辑

- 编辑内容/重要性时不再清空 `decayStep` 后立即重放历史衰减；改为刷新为当前年龄已应用的 30 天步数基线。
- 关闭 `memoryTTLEnabled` 时不再自动执行容量清理，满载时明确提示并保留全部条目，与设置开关说明一致。
- 拒绝规范化后为空的 `old_text`（如纯空白），防止误匹配并修改/删除单条记忆。
- 空白内容不再被 `isDuplicateEntry` 判为重复。

### ④ MEMORY.md 格式与主进程

- 共享格式模块统一处理 UTF-8 BOM 与 CRLF/CR：BOM 文件不再被 `memory:init` 误判非法而重建，CRLF 正文不再残留 `\r`。
- 严格校验拒绝条目外杂散内容；条目内 `>` 行与空白计入正文长度，与解析保持一致。
- 标签序列化/清洗统一替换 `|`、`,`、换行/制表符/控制字符，限制 40 字符与 8 个，避免生成非法条目头。
- 拒绝 `2026-02-31`、`2023-02-29` 等非法日历日期 ID 与年份 < 1970 的日期回退。
- 同毫秒多次 `memory:backup` / `memory:init` 备份生成唯一路径（`.bak-<ts>`、`.bak-<ts>-1`…），不再覆盖旧备份。

### ⑤ 缓存与恢复一致性

- `initMemoryFile` 在调用桥接初始化前同步丢弃旧缓存，避免工作空间切换初始化期间读取旧工作空间条目。
- `writeMemoryFromBackup` 写入前后均失效记忆缓存并清除待写回访问统计；写入失败时保持缓存失效。
- `memory:init` / `memory:write` 原子写入不残留临时文件（回归验证）。

### ⑥ 记忆面板与设置导入

- 面板添加记忆时取消“重要性”输入不再继续添加。
- 删除记忆检查服务返回 `success:false`，失败提示并保留列表，不再误报删除成功。
- 面板加载失败时清空统计条与页脚旧文案。
- 导入备份中的记忆相关设置后刷新 state 与设置面板开关/模型下拉。

### ⑦ 工具与调度

- 同批重复 `memory add/replace/update/remove/remove_batch` 不再被 `inFlightReads` 当作只读去重，实际执行每次写操作。
- 引擎级回归验证 memory 写操作成功后清理 memory 工具缓存，后续 `read_all/search` 不会命中旧快照。
- memory 工具 `search` 拒绝纯空白 query；`add` 仅接受数组 tags 并映射字符串。

### ⑧ 文档与帮助

- 帮助面板 Tool Calling 描述从 6 个 action 更正为 7 个 action；工具示意 SVG 同步。
- README、架构/开发/安全/测试/Ollama 文档同步至 0.19.1。

---

## 2. 测试

新增 `tests/memory-v2-deep.test.ts`（25 项）并扩展相关测试：

- `tests/memory-v2-deep.test.ts`：BOM/CRLF、条目外杂散内容、危险标签、搜索名额平衡、空白查询、TTL 幂等与编辑基线、提取 null/中止/关闭、并发写、旧语义向量写回、初始化前缓存失效等。
- `tests/ipc-memory.test.ts`：同毫秒备份唯一路径、BOM/CRLF 写入与 init、原子写入无临时文件、杂散内容拒绝。
- `tests/ui-components-panels.test.ts`：取消重要性输入、删除失败保留列表、加载失败清页脚、编辑重复异常提示。
- `tests/agent-tool-registry.test.ts` / `tests/agent-formatters.test.ts`：空白 query、字符串 tags 转换、update 格式化。
- `tests/agent-engine-flow.test.ts`：同批 memory 写不去重、写后清理 memory 工具缓存。
- `tests/settings-features.test.ts` / `tests/backup-v4.test.ts`：导入设置刷新记忆开关、非法 MEMORY 跳过、布尔 allowlist 与 BOM 校验。

验证基线：

- 单元测试：96 个文件，2191 passed / 2 skipped
- 单元覆盖率：statements 94.39% / branches 85.45% / functions 95.24% / lines 95.78%
- E2E：12 passed
- 合并覆盖率：statements 97.94% / branches 86.70% / functions 95.87% / lines 98.26%
- `format:check`、`lint`、`typecheck`、`check:no-temperature`、build 全部通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.1.exe` | `f00f79e2193fd66bf498b4df208f5ca9e9f7620bc5ad7722e7a0b91f194c873a` |
| Linux x64 | `Metona.Ollama.v0.19.1-x86_64.AppImage` | `899902194ab9688164569cbe2288e1b6e77b595b12ebc27a833e8af667e3fc91` |
| Linux x64 | `metona-ollama_0.19.1_amd64.deb` | `82480be49d51a0209986e43118177d214660aab2bba5eed8531f8682b9a2b71b` |
| macOS x64 | `Metona.Ollama.v0.19.1-mac-x64.zip` | `1274ba598bd4a6ac32a41fcfdbabb324ef7864909313ba857f616176eebad95e` |
| macOS arm64 | `Metona.Ollama.v0.19.1-mac-arm64.zip` | `2d4e9c1d986f477da79c5c5a6e54301338c4a3647784f74b0c6786007d767afa` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 0.18.x / 0.19.0 设置格式兼容，无新增设置键。
- `.metona` 文件头保持 `METONA3\0`，payload 仍为 `backupVersion: 4`；旧 v3 备份可导入。
- 旧 `MEMORY.md` 可读取；BOM/CRLF 文件现在可正常校验与解析。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。

---

## 5. 已知限制

- 单日记忆 ID 上限 1000 条，达到后需清理旧记忆。
- 单条记忆正文上限 4000 字符，单文件上限 500 条。
- 关闭记忆生命周期后不会自动清理容量，达到 500 条需手动删除或重新开启开关。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.19.1 覆盖 0.19.0。
2. 无需修改设置；现有 `MEMORY.md`（包括 BOM/CRLF 文件）可直接使用。
3. 建议首次升级前备份工作空间 `MEMORY.md`（`.metona` 导出也会包含它）。
