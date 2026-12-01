# Metona Ollama Desktop 0.18.21 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（工具消息裁剪配对修复）  
> 基线：0.18.20（功能提交 `feb8b7e`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 部分裁剪留下孤立 tool 消息

OBSERVING 裁剪旧工具结果时，如果某个 assistant 的多个结果只被删掉一部分，原逻辑会删除整个 `tool_calls`，但保留剩余 tool 消息：

```text
assistant(tool_calls: a, b, c)
tool(a)  ← 被裁掉
tool(b)  ← 保留
tool(c)  ← 保留
```

结果 b/c 变成没有 assistant 调用的孤立消息。第三方协议发送前会修复，但当前 Loop 的上下文已经不一致，Ollama 原生路径也没有同等兜底。

### 修复方式

0.18.21 按位置精简 `tool_calls`：

- 只移除被裁剪结果对应的调用；
- 保留结果仍在的调用；
- 精简后没有调用时才删除 `tool_calls`；
- 内容为空的 assistant 仍会整条删除。

---

## 2. 测试

- `tests/agent-states.test.ts`：整组移除、部分移除、空 assistant 删除、有文本 assistant 保留。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.21.exe` | `7df9f887fbc42d1178c404d3f9693c78e518c2a4eeb9c9b6ddc5c3be7dc6c346` |
| Linux x64 | `Metona.Ollama.v0.18.21-x86_64.AppImage` | `f830145ed66a0323ffa7d60a92353c11b7b545fcad57faff9d52d20e50fba2a2` |
| Linux x64 | `metona-ollama_0.18.21_amd64.deb` | `9455b17d2756f543886e6bf61dc96fbc7058b988ec1f85258e9945e48e41b499` |
| macOS x64 | `Metona.Ollama.v0.18.21-mac-x64.zip` | `0fa5a11b3ebecf55c368db86fb872e895b3b5c60e452c02349657e7719ff3ecb` |
| macOS arm64 | `Metona.Ollama.v0.18.21-mac-arm64.zip` | `57782ab2278182aff38c8e6a55d4ed3f563ec7f0e930582835d3c0cdab31abd9` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 裁剪仍以消息条数为单位，不按 token 精确回收。
- 只处理当前 Loop 的裁剪；历史构建与第三方协议修复保持原有策略。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.21 覆盖 0.18.20。
2. 无需修改设置；裁剪配对修复自动生效。
