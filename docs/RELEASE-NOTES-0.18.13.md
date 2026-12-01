# Metona Ollama Desktop 0.18.13 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（Harness 工具缓存一致性）  
> 基线：0.18.12（功能提交 `f7db723`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 写后读可能命中旧缓存

`read_file` 缓存 TTL 为 30 分钟，但此前只有 INIT 会整体清空缓存。Agent 在同一轮里先读文件、再写文件、随后再读同一文件时，第二次读取可能直接返回写入前的旧内容。

0.18.13 在工具结果处理阶段增加缓存失效：

- `write_file`、`edit_file`、`delete_file`、`file_transfer`、`download_file`、`compress`、`run_command` 执行后清理路径相关缓存。
- `git` 的 `status`/`diff`/`log` 视为只读，不触发；`add`/`commit`/`checkout`/`merge` 等写动作触发。
- 写操作失败也清理，因为可能留下部分写入；`cancelled` 表示未执行，不清理。
- 只清理 `read_file`、`list_directory`、`search_files`、`diff`、`git` 缓存，保留网络/记忆/会话缓存。

### 缓存失效时机

失效发生在工具结果写入 `allToolRecords` 之后、路径结果缓存写入之前；路径依赖批次仍由 `hasPathDependency` 保证写后读串行，因此后续读取会执行真实工具。

---

## 2. 测试

- 扩展 `tests/agent-tool-planning.test.ts`：写工具识别、git 只读动作、路径缓存清理范围、无缓存返回 0。
- 扩展 `tests/agent-engine-flow.test.ts`：写后读不命中旧缓存、写失败后读不命中旧缓存。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.13.exe` | `bb78300850b96422a7f27585ff65e8fab9891c9c67a04d544aefa08cc366381a` |
| Linux x64 | `Metona.Ollama.v0.18.13-x86_64.AppImage` | `7d5eded1d979844bb92ef9ce65040b3238faf1862fa9ad93eb2eeba17ee42635` |
| Linux x64 | `metona-ollama_0.18.13_amd64.deb` | `145495e6c02db386af01314c3a603114c8759154b334bca5c8ab75ab3ffa74ec` |
| macOS x64 | `Metona.Ollama.v0.18.13-mac-x64.zip` | `fb95c834237f282a9c469ad999cd70764bbecd492c07ed54e1793d8ede4518f9` |
| macOS arm64 | `Metona.Ollama.v0.18.13-mac-arm64.zip` | `0aeb4d1648aad77001e9947206b3aabe8dd7e73313b16a58255fbb22bc41ef66` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 只处理 Agent 自身工具调用引起的工作区变化；应用外进程直接修改文件仍由 TTL 兜底。
- `run_command` 无论是否实际修改文件都会触发一次路径缓存清理，属于保守策略。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.13 覆盖 0.18.12。
2. 无需修改设置；缓存失效自动生效。
