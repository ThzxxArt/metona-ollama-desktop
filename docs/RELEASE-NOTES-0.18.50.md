# Metona Ollama Desktop 0.18.50 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（上下文统计与压缩安全）  
> 基线：0.18.49（功能提交 `97a0b0e`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 个问题：

### ① 压缩哈希只看前 200 字符

`computeMessagesHash` 截断到每条前 200 字符。两批消息前缀相同、后缀不同，会被误判为“已压缩”而跳过压缩。

现在使用完整 content，并计入 images 与 tool_calls 数量。

### ② 连续消息合并丢失字段

`mergeConsecutiveMessages` 只保留第一条消息对象，第二条的 `images`、`thinking`、`reasoning_content`、`tool_name` 会被丢弃。

现在这些字段存在时不再合并。

### ③ `numCtx <= 0` 时预测溢出

`predictContextOverflow` 直接除以 `numCtx`，非法值会产生 Infinity/NaN。

现在非有限或 `<=0` 的 numCtx 返回 safe 预测。

### ④ 压缩生成空 system 消息

输入没有 system 消息时，`compressWithLLM` 仍构造 `{ role: 'system', content: '' }`。

现在仅当合并后的 system 内容非空时才插入。

### ⑤ token 使用趋势跨 run 残留

每次 Agent 启动只调用 `resetTokenBudget`，没有重置 `_tokenUsageTrend`；上一 run 的趋势会参与新 run 的溢出预测/压缩决策。

现在 `handleInit` 同时调用 `resetTokenUsageTrend()`。

---

## 2. 测试

- `tests/context-branches.test.ts`：哈希完整性、合并保真、非法 numCtx 防护。
- `tests/context-modules.test.ts`：无 system 输入不生成 system。
- `tests/agent-states.test.ts`：init 重置 token 趋势。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.50.exe` | `4ccc7f057e9079c2c644367e34d07c064cbf6422fd6a0278df79ebcf6f355e2d` |
| Linux x64 | `Metona.Ollama.v0.18.50-x86_64.AppImage` | `6e03fcd0eb7a75a9b1f55311b8e13a436c27aedebdb57703dc9b1c1ba0d08d14` |
| Linux x64 | `metona-ollama_0.18.50_amd64.deb` | `f6e564e111c76b4ffc8454c890f3bcbe604d48f046126c2e87fa894271e86f10` |
| macOS x64 | `Metona.Ollama.v0.18.50-mac-x64.zip` | `58780e630a892dd9e6816e7ce05fcc54b2e39ee2dad537b6f287628d0fd060c2` |
| macOS arm64 | `Metona.Ollama.v0.18.50-mac-arm64.zip` | `4636a8db61f83e5a748b163b0974dc1b8d08a7a4d807ec3ed9563ada4cfc2c46` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 完整内容哈希在超长消息批次上会多遍历一次字符串，但仅在压缩时执行。
- 非法 numCtx 返回 safe 预测，不进行压缩建议；正常配置不会触发。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.50 覆盖 0.18.49。
2. 无需修改设置；压缩与统计修复自动生效。
