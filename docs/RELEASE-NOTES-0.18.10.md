# Metona Ollama Desktop 0.18.10 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（Harness 运行时验证闭环）  
> 基线：0.18.9（功能提交 `f787422`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 修改后必须验证（运行时约束）

0.18.9 已在系统提示词中要求“修改后必须验证”，但模型仍可能写完文件/执行命令后直接结束。0.18.10 增加运行时验证闭环：

- 最后一次成功修改/命令之后没有成功验证时，注入一次提醒，要求先用 `read_file` / `diff` / 测试命令确认。
- 只提醒一次，避免无限循环。
- 提醒消息标记为 `ephemeral`，不进入持久会话。
- 已读文件、diff、目录/文件搜索、只读 git、测试/构建/检查命令都算验证。
- 失败的修改不算修改；失败的验证不算验证。

### 识别规则

- **修改**：write_file、edit_file、delete_file、file_transfer、download_file、compress、非只读 git、非验证命令。
- **验证**：read_file、diff、search_files、list_directory、git status/diff/log、npm/pnpm/yarn/bun test/build/lint/typecheck/check、vitest/jest/pytest/cargo test/go test/tsc/eslint/prettier --check。
- 不按模型名或工具能力推断。

---

## 2. 测试

- `tests/agent-harness-policy.test.ts`：修改/验证识别、最后一次修改后的验证、失败验证。
- `tests/agent-states.test.ts`：未验证提醒、已验证结束、失败修改不提醒、空响应单次提醒。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.10.exe` | `9f349ed41918dd868131ba5e72adc78de2248cd5f580937aee89ede6197eb00c` |
| Linux x64 | `Metona.Ollama.v0.18.10-x86_64.AppImage` | `cdfd140dc8f25bdea40ded15f8e351b19766bfe60eb7f09ea4ad5eab31bcfa37` |
| Linux x64 | `metona-ollama_0.18.10_amd64.deb` | `c710a5c05be8e247a77ab7371b91398a782a7cf9d10e2acb7147843c5150cfc7` |
| macOS x64 | `Metona.Ollama.v0.18.10-mac-x64.zip` | `4d828205266e3098622c54552b6da7d99d4d0fa32336c9f014d27ed2d54803d3` |
| macOS arm64 | `Metona.Ollama.v0.18.10-mac-arm64.zip` | `402aefdf5608535ed11cc05188c718a65a2511cf721c267bbf7e6dc326f6cb7f` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 验证提醒依赖对命令模式的识别；自定义测试命令如果不在识别列表内，可能仍被要求再验证一次。
- 提醒只出现一次；模型选择忽略时仍会正常结束，用户可在最终答复中看到“未验证”标注。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.10 覆盖 0.18.9。
2. 无需修改设置；验证提醒自动生效。
