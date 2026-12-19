# Metona Ollama Desktop 0.19.0 发布说明

> 发布日期：2026-12-19  
> 类型：Major（Memory System 2.0 记忆系统深度改版）  
> 基线：0.18.51（功能提交 `f610406`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 变更内容

### ① Memory v2 共享格式与严格校验

- 新增 `src/shared/memory-format.ts`，渲染进程与主进程共用 MEMORY.md 解析、序列化与严格校验。
- 兼容 0.18 旧条目头；新条目支持可选 `created / updated / pinned / decay` 元数据。
- 严格拒绝重复 ID、畸形标题、未知/重复字段、非法类型/ID/importance/tags、缺失正文、超长正文（4000 字符）、标签过多（>8）或过长（>40 字符）、超过 500 条。
- 主进程 `memory:write` 写入前再次校验并原子替换；非法写入返回失败且不会覆盖现有文件。
- `memory:init` 校验失败时备份为 `MEMORY.md.bak-<ts>` 后重建，不再覆盖旧备份。
- 备份导入先校验 MEMORY.md 格式；恢复成功后使记忆缓存失效。

### ② 混合检索与上下文预算注入

- 中文 bigram + Latin 分词，关键词/IDF + 标签/短语/模糊匹配；rule / preference / pinned 全局注入（去重后最多 10 条）。
- 注入上下文支持 `tokenBudget`（`num_ctx` 8%，300–1400 tokens），按规则→偏好→事实优先级裁剪；清理控制字符并转义伪造工具结果边界。
- 语义检索保持可选 embedding 混合与失败回退关键词；`getGlobalMemories` 也记录访问统计。

### ③ 幂等 TTL 与置顶保护

- fact TTL 衰减使用 `decayStep` 记录已应用步数，重复触发不会重复扣减 importance。
- `pinned` 条目免疫 TTL 衰减与容量清理；rule 继续永久保护。
- 容量清理综合重要性、年龄、访问次数与最近访问；若 500 条全部受保护则明确拒绝新增。
- 新增 `updateEntryById` / `updateEntry` / `setEntryPinned`，支持修改类型、内容、重要性、标签、置顶。

### ④ 自动提取 v2

- 按会话记录对话指纹，避免每次 run 重复调用 LLM；支持 `force` 强制提取。
- 调用前检查中止信号；稳健解析纯 JSON、代码块与夹带文本中的 entries。
- tags/importance 容错清洗，继续过滤泛化/过短/低重要性/rule 条目。
- 新增设置 `memoryAutoExtract`（默认开启）与 `memoryTTLEnabled`（默认开启）。

### ⑤ 存储一致性与缓存

- 记忆缓存按 epoch 失效：工作空间切换或备份恢复后不再写回旧访问统计快照。
- TTL 衰减在写锁内执行，避免与 CRUD 并发覆盖。
- 记忆写操作不命中工具缓存并在成功后清理 memory 工具缓存，避免 read_all/search 返回旧数据。
- memory 工具超时提升至 30s，覆盖语义检索生成 embedding 的耗时。

### ⑥ 记忆管理面板 v2 与工具

- 记忆面板支持搜索（内容/标签/ID）、按类型筛选、按重要性/更新/创建排序、统计条、编辑、置顶、删除。
- memory 工具新增 `update` action（共 7 个 action），可按 id 或 old_text 更新字段。
- 设置面板、帮助面板、README 与架构/安全/测试文档同步更新。

---

## 2. 测试

- `tests/memory-v2.test.ts`：共享格式解析/序列化/严格校验、生命周期、检索与预算格式化、服务更新/置顶/容量/提取去重/备份缓存、TTL 幂等。
- `tests/ipc-memory.test.ts`：主进程拒绝非法/重复 ID 写入、接受 v2 元数据、初始化校验。
- `tests/ui-components-panels.test.ts`：记忆面板搜索/筛选/排序/统计/置顶/编辑与设置开关。
- `tests/agent-tool-registry.test.ts`：memory `update` action。
- `tests/agent-tool-planning.test.ts`：记忆超时、记忆写操作缓存副作用与缓存清理。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。
- 验证基线：95 个单测文件，2156 passed / 2 skipped；单测覆盖率 statements 94.30% / branches 85.27% / functions 95.18% / lines 95.69%；E2E 12 passed；合并覆盖率 97.92% / 86.53% / 95.81% / 98.24%。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.0.exe` | `98dc5ced827ca8a798d2243fd8a5bf421fdab2d15e23f3caafa9cfc70f8eb434` |
| Linux x64 | `Metona.Ollama.v0.19.0-x86_64.AppImage` | `c89f9f75f0394ac88f1169c835a43795e0b5748c51b564022ec19bbb78eec9ed` |
| Linux x64 | `metona-ollama_0.19.0_amd64.deb` | `dadca39d492197996c7b9b694c48d1c7bf31f88f463667abf1a633af080feaa2` |
| macOS x64 | `Metona.Ollama.v0.19.0-mac-x64.zip` | `7bc7547c55c82c4e373b9692c9e1dc00aea235f9280283a360726d90157f7a8c` |
| macOS arm64 | `Metona.Ollama.v0.19.0-mac-arm64.zip` | `ecdfb45933c52f873b8aeb300d2d001c40ceb680ed2ca891ab3ccb7002ec8f17` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变；无需数据库迁移。
- 0.18.x 设置格式兼容；新增两个可选布尔设置 `memoryAutoExtract` / `memoryTTLEnabled`。
- `.metona` 文件头保持 `METONA3\0`，payload 仍为 `backupVersion: 4`；旧 v3 备份可导入。
- 旧 MEMORY.md 可读取；旧条目序列化保持 0.18 格式。新条目新增的元数据在降级到 0.18 时可能无法被旧版本解析，建议保留备份。
- 不发送 `temperature`，不引入模型名能力表；仍为 18 个内置工具。

---

## 5. 已知限制

- 单日记忆 ID 上限 1000 条，达到后需清理旧记忆。
- 单条记忆正文上限 4000 字符，单文件上限 500 条。
- 记忆面板不提供全文替换/批量合并 UI（可通过 memory 工具或直接编辑 MEMORY.md 前先备份）。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.19.0 覆盖 0.18.51。
2. 无需修改设置；旧 MEMORY.md 自动兼容，新功能可直接使用。
3. 建议首次升级前备份工作空间 `MEMORY.md`（`.metona` 导出也会包含它）。
