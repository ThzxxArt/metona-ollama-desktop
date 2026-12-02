# Metona Ollama Desktop 0.18.41 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（连接状态与已保存模型选择稳定性）  
> 基线：0.18.40（功能提交 `a830676`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 旧连接/运行状态覆盖新状态

Header 的连接状态、服务版本、运行模型列表都由异步请求填充。连续触发时，旧请求可能后返回并覆盖新状态。

现在三类查询各自使用递增序列号，只有最新请求能更新 DOM 与日志；API 不可用时也会清空旧状态并使在途请求失效。

### 运行中模型名可注入 HTML

`updateRunningModels` 直接把服务端返回的模型名拼进 `innerHTML`，异常名称可能被当作 HTML。

现在模型名先经过 `escapeHtml`，只作为文本显示。

### 已保存模型缺失时选择被清空

启动时恢复 `selectedModel`，如果该模型暂时不在模型列表（服务未启动、模型被卸载），`<select>.value` 会回退为空字符串，change 回调随后把空值写回数据库。

现在 `setSelectedModel` 会先补充一个 `${modelName}（未加载）` 占位选项，再设置选择；模型重新可用后由列表加载替换为正常选项。

---

## 2. 测试

- `tests/ui-components.test.ts`：Header 状态竞态、模型名转义、无 API 清理、已保存模型占位与选择保留。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.41.exe` | `b9676d1166c2b8babd4bdcb02100f176dec773c3cb86e7fd72647d13289059f8` |
| Linux x64 | `Metona.Ollama.v0.18.41-x86_64.AppImage` | `9b3b2b8a62ccefa0f0c34afd3a3423b5f74bea667462cd7763f8616e55d07966` |
| Linux x64 | `metona-ollama_0.18.41_amd64.deb` | `0bd3973a69d8a7085e3d1ab47101055dc90346caf72ac664ba1c4d0f9527eda9` |
| macOS x64 | `Metona.Ollama.v0.18.41-mac-x64.zip` | `45cafbaddf947d5809f558b6f2a735e3bfba79b246cb68944fa71e3f1e75c9b9` |
| macOS arm64 | `Metona.Ollama.v0.18.41-mac-arm64.zip` | `78f7c9c5385cf0b05f9c032f17e7a7cbebd278525af6b8f369b7258b58118509` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 占位选项不会请求模型能力，徽标在模型重新加载前保持当前状态。
- 序列号只保证渲染顺序，不取消已发出的网络请求。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.41 覆盖 0.18.40。
2. 无需修改设置；连接状态与模型选择保护自动生效。
