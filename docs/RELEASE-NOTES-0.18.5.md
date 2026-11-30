# Metona Ollama Desktop 0.18.5 发布说明

> 发布日期：2026-11-30  
> 类型：Patch（稳定性 / 安全 / 兼容性 / 可访问性）  
> 基线：0.18.4（`39c7066`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 兼容性

- **SQLite schema 保持 `user_version = 180`**：0.18.5 不新增表/列，不执行 schema 迁移。
- **设置格式保持 0.18.x**：已有连接、模型、超时、子代理、SearXNG 配置继续有效。
- **`.metona` 文件头保持 `METONA3\0`**：旧 v3 备份可直接导入；0.18.5 导出增加 `backupVersion: 4`、非敏感设置与 `MEMORY.md`，旧版本会忽略新增字段。
- **未来版本数据库保护**：`user_version > 180` 的数据库会先完整备份为 `metona.db.newer-<version>-<ts>`，绝不删除。
- **无模型名能力表/参数表**：不按模型名推断上下文、输出 Token 或推理参数；不发送 `temperature`。

---

## 2. 重点修复

### Agent 运行时

- 流式重试退避（1s/2s/4s/8s/16s）期间点击停止会立即中止，不再继续发起请求。
- 新增 `runId/sessionId/AbortController` 所有权：旧会话的 finally、快照、metrics、子代理确认回调不再影响新会话。
- 新建会话立即切换 UI 并后台释放模型；旧回答写入旧会话，不串台。
- `Ctrl+Enter` 只发送一次。
- 工具失败改为**结果级 + 异常级**统一重试：非副作用工具的瞬态错误按指数退避重试；副作用工具不自动重试。
- `run_command` 失败保留 `stdout/stderr/exitCode`；输出上限 5MB（保留头 60% + 尾 40%）；默认不设工具级超时，可通过“命令执行超时”设置。
- 子代理继承主 Agent Think 档位；同名工具分片按 index/id 合并；子代理重试同样可中止。

### 安全边界

- 新增共享 `command-policy`：按 shell 分隔符和真实命令词判断，`npm run format`、`git log --format`、`git commit -m "format"` 不再误杀；`rm -rf ~`、`rm -rf /`、`format D:`、`del /f`、`mkfs` 等硬拦截。
- 新增共享 `path-policy`：按路径分段比较，修复 `/ws-evil` 前缀绕过；覆盖 `path`、`paths[]`、`source`、`destination`、`path1/path2`、`cwd`。
- 新增 `safe-http`：手动重定向 + DNS 解析后 pin 公网 IP + 流式大小/超时限制；覆盖 IPv4-mapped IPv6、CGNAT、保留地址、组播地址。
- `web_fetch`、`download_file`、搜索可达性预检、`browser` 请求统一走安全校验；浏览器最终 URL 与子资源请求均校验。
- zip/tar 解压前列出条目，拒绝绝对路径、盘符、`..`、超过 10000 条；tar 解压禁止覆盖目录/保留所有者。
- 保存对话框选中的路径获得 5 分钟一次性写授权；未授权路径仍受白名单限制。
- 切换工作空间会移除旧工作空间豁免；SearXNG Key 迁移到 safeStorage 加密槽，不再明文写 SQLite。
- Agent 命令环境变量剔除密钥/凭据类变量。

### 第三方 LLM

- OpenAI：`format` 映射为 `response_format`（json_schema → json_object → 不传，仅明确拒绝时回退）；流式发送 `stream_options.include_usage`；`reasoning_effort` 仅明确拒绝时移除后重试，不静默改值；保留工具调用 ID。
- Anthropic：无业务 tools 时用强制内部工具实现结构化输出；有业务 tools 时回退提示词约束；`anthropicAuthMode` 支持 `x-api-key` / `bearer` / `both`，默认 `x-api-key`；`tool_use.id` 与 `tool_result` 真实配对。
- 第三方 `showModel` 不再把用户设置伪造成模型上下文上限；无真实值显示未知。

### 数据可靠性

- 新增数据库迁移框架：旧库/未来版本库/损坏库先备份再新建；WAL/SHM 一并复制。
- `.metona` 备份包含会话、摘要、metrics、trace、主题、非敏感设置与 `MEMORY.md`；排除所有 Key/secret；导入设置二次确认，MCP 配置不静默注册。
- `deleteMessages` 返回实际删除行数；`ChatDB.saveSession` 对已存在消息执行差量 upsert，编辑内容与 Token 统计可持久化。
- 度量历史持久化工具调用明细，重载后热力图不再为空。

### UI / 可访问性

- 响应式布局：≥1440 / 1200–1439 / 1024–1199 / <1024 四档；左右面板可折叠并持久化；最小窗口 1024×700；header 不再溢出。
- 建立 `tokens.css` / `layout.css`，补齐亮/暗主题变量；暗色 `pre` 规则收敛，搜索高亮、工具输出、文件预览、lightbox 均有暗色覆盖。
- 统一 `modal.ts`：`role=dialog`、`aria-modal`、焦点陷阱、Esc、关闭恢复焦点、背景 `inert`；所有模态框接入。
- Toast/连接状态/搜索计数 `aria-live`；文件/历史列表支持 Enter/Space；工作空间 Tab 支持方向键；折叠头 `aria-expanded`。
- 搜索高亮修复 `lastIndex` 跨节点漏匹配，清除后保留原文。
- 浏览器截图不再把 base64 写入模型上下文或消息 DOM，改为尺寸摘要卡片。

### 文档与测试

- README/EN、帮助面板、Ollama API/连接文档、测试指南、截图 SVG 与实现同步：Git 16 子命令、18 个工具、`max_tokens` 仅按服务端要求回退、上下文不按模型标称钳制、系统提示词仅首条、流式超时动态、SearXNG 🌐。
- 新增命令/路径策略、safe-http、run-context、request-supervisor、结构化输出、流式 usage、数据库迁移、备份 v4、文档一致性测试。
- E2E 从 5 条提升到 12 条：启动、preload、设置、工具、帮助、命令超时/Anthropic 认证、搜索、历史、最小窗口、三档布局。

---

## 3. 测试与覆盖率

本地全量验证：

```bash
npm run format:check
npm run lint
npm run typecheck
npm run check:no-temperature
TZ=UTC npm test
TZ=UTC npm run test:coverage
METONA_COVERAGE=1 npm run build
xvfb-run -a npm run test:e2e:coverage
npm run coverage:merge
```

结果：

- 单元测试：**89 个文件，1961 passed / 2 skipped（平台条件跳过）**
- 单元覆盖率：statements **94.33%** / branches **85.50%** / functions **94.94%** / lines **95.56%**
- E2E：**12 passed**
- 合并覆盖率：statements **97.81%** / branches **86.62%** / functions **95.60%** / lines **98.12%**
- 覆盖率门槛（85%）全部通过。新增模块使单测 statements/lines 相对 0.18.4 略有下降，但分支覆盖率高于 0.18.4；合并 E2E 覆盖率保持在 97%+。

---

## 4. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.5.exe` | `43990174915003e7ad540fc08d0d1f619056c49fe95b84206c8a6bc70a1e5946` |
| Linux x64 | `Metona.Ollama.v0.18.5-x86_64.AppImage` | `50c9bd3c49f2783174a9de11132cf6437cf3f64fd2275630c84af426044e045c` |
| Linux x64 | `metona-ollama_0.18.5_amd64.deb` | `e58f206fd0d9d2723ad6cf2ca461a742ce27537c96ad67786efd6f93e94ef512` |
| macOS x64 | `Metona.Ollama.v0.18.5-mac-x64.zip` | `d75e0ae1a3d9b22fbffbe48927585c1007df31e302e7ba79620fbcaa771867d6` |
| macOS arm64 | `Metona.Ollama.v0.18.5-mac-arm64.zip` | `c87e235c85792ec349f4243dafb607d3b40f28d31a02bb723687bfcc62d536d6` |

官方 SHA256 汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 5. 已知限制

- 结构化输出降级依赖服务端返回的错误文本；少数网关返回笼统 400 时可能只回退到 `json_object` 或无 `response_format`。
- SearXNG 可与自建内网实例通信（用户显式配置的可信源）；`web_fetch` / `download_file` / `browser` 仍严格禁止内网地址。
- 备份中的 `MEMORY.md` 为原文；若用户手工写入密钥，备份会包含该内容。
- 未来版本数据库会备份后新建空库；用户需保留备份文件以便回退到更高版本。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。
- 单测 statements/lines 较 0.18.4 略低，主要来自新增安全/备份/模态框模块；CI 85% 门槛与合并 E2E 覆盖率均通过。

---

## 6. 升级步骤

1. 直接安装 0.18.5 覆盖 0.18.4；无需卸载，数据库与设置保留。
2. 首次启动会检查数据库版本；旧库/未来版本库/损坏库会先备份到 userData 目录。
3. 如使用旧版 `.metona` 备份，可正常导入；导入设置与 MCP 配置时会弹出确认。
4. 如需回退到 0.18.4，直接安装旧版；0.18.5 的备份文件可保留。

---

## 7. 0.18.6 后续

以下 P2 项未纳入 0.18.5 发布产物，已记录到后续版本：

- 记忆 TTL 的 importance 衰减目前仍以“清理低重要性旧条目”实现，尚未按 30 天步长递减 importance。
- 图片-only 消息仍不会注入全局 rule/preference 记忆。
- Token 仪表盘轮次统计尚未跳过 `compressed` 用户消息。
- `saveTrace` 尚未接入主 Agent 审计链路。
- 启动时 `/models` 请求合并、模型能力探测并发化与语义工具过滤层优化。

这些不影响 0.18.5 的安全与稳定性修复，将在 0.18.6 继续根治。

