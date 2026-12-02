# Metona Ollama Desktop 0.18.40 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（连接状态展示的竞态与转义）  
> 基线：0.18.39（功能提交 `f5769d2`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 运行中模型名可注入 HTML

`updateRunningModels` 直接把 `m.name` 拼进 `innerHTML`。模型名来自服务端返回，若包含 HTML，可能被当作标签执行。

现在模型名先经过 `escapeHtml`，只作为文本显示。

### 旧状态响应覆盖新状态

连接状态、服务版本、运行模型列表都由异步请求填充。连续触发时，旧请求可能后返回：

- 旧的 `checkConnection` 失败覆盖刚成功的“已连接”；
- 旧版本号覆盖新提供商/新版本；
- 旧运行列表覆盖刚刷新出的模型。

现在三类查询各自使用递增序列号，只有最新请求能更新 DOM 与日志。

### API 不可用时保留旧状态

之前 API 被清除后，`updateConnectionInfo` / `updateRunningModels` 直接返回，界面继续显示“已连接”或旧模型列表。

现在：

- 连接 badge 显示“✗ 未连接”，版本清空；
- 运行模型显示“无法获取运行信息”；
- 在途旧请求一并失效。

---

## 2. 测试

- `tests/ui-components.test.ts`：模型名转义、运行列表竞态、连接信息竞态、无 API 清理、`checkConnection` 竞态。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.40.exe` | `e556827301b68d00e43c29e7439948bdea4c9e25aa68732dd9c77daaa19ff020` |
| Linux x64 | `Metona.Ollama.v0.18.40-x86_64.AppImage` | `1af1c02c913d68b72d91e41fbcd5d2a02543e26c2f8af0d941f6fc35ca0dadff` |
| Linux x64 | `metona-ollama_0.18.40_amd64.deb` | `8b0d01f3ed8b515caa93d9d8b0771bd4f617d070c88cb83940bc5c13243f1c62` |
| macOS x64 | `Metona.Ollama.v0.18.40-mac-x64.zip` | `2126a399211db2683f81e3d1946c8e2b90184d5c10827af8e93ef95821837411` |
| macOS arm64 | `Metona.Ollama.v0.18.40-mac-arm64.zip` | `2610e51e205ba75fdeb2d548babff4417aefa1e3876e05cd51cadf442b394dc5` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 序列号只保证渲染顺序，不取消已发出的网络请求。
- 运行模型仍按服务端返回顺序展示。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.40 覆盖 0.18.39。
2. 无需修改设置；连接状态与运行列表的竞态保护自动生效。
