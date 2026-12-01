# Metona Ollama Desktop 0.18.20 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（子代理写入验证闭环）  
> 基线：0.18.19（功能提交 `4d18d7f`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 写权限子代理绕过验证提醒

0.18.19 已让 `spawn_task` 触发工作区缓存失效，但 Harness 验证策略仍只识别直接写入工具。子代理以 `limited_write` / `full_write` 修改文件后，主 Agent 直接结束不会收到验证提醒。

0.18.20 让 `isMutatingRecord` 按权限识别 `spawn_task`：

- `limited_write` / `full_write` → 视为修改；
- `readonly` / 未指定 → 不触发；
- 失败状态不触发（与直接写入工具一致）。

写权限子代理成功后，主 Agent 会收到 `[Harness 验证检查]`，要求先用 read_file / diff / 测试确认结果。

---

## 2. 测试

- `tests/agent-harness-policy.test.ts`：权限识别、验证缺口、只读与失败分支。
- `tests/agent-states.test.ts`：写权限子代理注入验证提示、只读子代理正常结束。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.20.exe` | `待 Release workflow 生成后回填` |
| Linux x64 | `Metona.Ollama.v0.18.20-x86_64.AppImage` | `待 Release workflow 生成后回填` |
| Linux x64 | `metona-ollama_0.18.20_amd64.deb` | `待 Release workflow 生成后回填` |
| macOS x64 | `Metona.Ollama.v0.18.20-mac-x64.zip` | `待 Release workflow 生成后回填` |
| macOS arm64 | `Metona.Ollama.v0.18.20-mac-arm64.zip` | `待 Release workflow 生成后回填` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 写权限子代理即使只做读取，也会被视为可能修改工作区，触发一次验证提醒；这是保守策略。
- 子代理内部实际写入的文件无法从主 Agent 结果中精确获知，验证仍以主 Agent 的 read_file / diff / 测试为准。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.20 覆盖 0.18.19。
2. 无需修改设置；验证策略自动生效。
