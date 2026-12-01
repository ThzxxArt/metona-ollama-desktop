# Metona Ollama Desktop 0.18.19 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（spawn_task 生命周期治理）  
> 基线：0.18.18（功能提交 `a69e57b`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 工具层超时提前终止子代理

子代理自身默认 5 分钟超时，但 `spawn_task` 未进工具超时表，工具层使用 60 秒默认超时，正常子任务可能在 1 分钟时被强制终止。

0.18.19 让 `spawn_task` 跟随子代理超时：

- 子代理超时 300s → 工具层 315s（15 秒回传余量）
- 子代理超时 0（禁用）→ 工具层不设超时
- 子代理先返回 `partial` 结果，工具层只做兜底

### 重复委派命中旧缓存

`spawn_task` 原先不在 `SIDE_EFFECT_TOOLS`，结果会被缓存。相同任务在后续轮次可能直接返回旧结果。

现在 `spawn_task` 属于副作用工具：

- 不写入工具结果缓存
- 不做同轮重复调用去重
- 每次委派都会重新执行

### 子代理写文件后主 Agent 缓存不失效

子代理可能以 `limited_write` / `full_write` 修改文件，但 `affectsWorkspace` 不包含 `spawn_task`，主 Agent 的 read/list/search/diff 缓存不会失效。

现在 `spawn_task` 成功后立即清理路径缓存。

---

## 2. 测试

- `tests/agent-tool-planning.test.ts`：超时跟随、副作用集合、工作区失效识别。
- `tests/agent-engine-flow.test.ts`：跨轮重复 `spawn_task` 再次执行，不命中缓存。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.19.exe` | `b96a73e533edb97bc8e93ceaa2f19e09f6fd6110969e6f0cfb67ae77ae6f3b6b` |
| Linux x64 | `Metona.Ollama.v0.18.19-x86_64.AppImage` | `09c4f4a4822a862c5bff5b58c565f7a085cedc627c33582cefbabe191aa7eda7` |
| Linux x64 | `metona-ollama_0.18.19_amd64.deb` | `fefd35408aee63fed5f588b8dfb681d98546934a3646fa52d728aafd9187a50d` |
| macOS x64 | `Metona.Ollama.v0.18.19-mac-x64.zip` | `150cfd3bf6566315a2f51ec3ad495a836e32ad822ccea0c1930692ca1b117d6a` |
| macOS arm64 | `Metona.Ollama.v0.18.19-mac-arm64.zip` | `83ef23f0e2676cfe8e372b69eedf815d0a24c63efabe97733990c166a2f45b45` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 子代理超时为 0 时完全依赖子代理自身与 Agent 看门狗，工具层不再兜底。
- `spawn_task` 始终视为可能修改工作区，即使权限为 `readonly` 也会清理一次路径缓存，属于保守策略。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.19 覆盖 0.18.18。
2. 无需修改设置；`spawn_task` 超时与缓存策略自动生效。
