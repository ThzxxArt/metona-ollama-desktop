# Metona Ollama Desktop 0.18.39 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（Agent 回调与模型能力检测的 UI 所有权）  
> 基线：0.18.38（功能提交 `c2c0d98`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 切换会话后旧 Agent 污染新会话 DOM

0.18.36 已保证消息写入旧会话，但流式 UI 回调仍直接操作全局 DOM：

- `onNewIteration` 向新会话追加 placeholder；
- `onContent` / `onThinking` 把旧 run 文本写进新会话；
- `onDone` / 异常分支重建新会话 DOM；
- 工具卡片显示在新会话工作区。

现在主发送路径增加运行归属守卫：

- 消息与工具记录仍写入旧会话并持久化；
- placeholder、流式文本、工具卡片、系统提示、完成渲染只在该会话仍激活时更新；
- 监控提示也只对原会话显示。

### 重试路径存在同样问题

`/retry` 的 `onNewIteration` / `onContent` / `onDone` 也会无条件操作 DOM。

现在使用独立 `isRetrySessionActive()` 判断，消息仍回写旧会话，DOM 与工具卡片只对原会话生效。

### 旧模型能力响应覆盖新选择

快速切换模型时，先选模型的能力检测可能后返回，覆盖当前模型的 Think/Vision/Tools 徽标和 `modelSupportsTools`。

现在 `checkModelCapability`：

- 入口校验当前选择；
- `showModel` 返回后再次校验；
- 失败回退同样校验；
- 旧响应只写入缓存，不更新 UI。

---

## 2. 测试

- `tests/ui-components-chat.test.ts`：主发送/重试切换会话后的 DOM、流式文本与工具卡片隔离。
- `tests/ui-components.test.ts`：模型能力检测竞态。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.39.exe` | `35ecdb7865aed4281d48bb8816ab25d240ab0d64d8038407dd83ab114b11423b` |
| Linux x64 | `Metona.Ollama.v0.18.39-x86_64.AppImage` | `bb28a9f007ce9b5c78481e8a7d787fabe9ea1f32ddebcd4ef1ed3ecfcc238025` |
| Linux x64 | `metona-ollama_0.18.39_amd64.deb` | `6df58bd5a98f76ffa556584e3dd348b6cc4239e25bdf9ae2e3befa73aa528480` |
| macOS x64 | `Metona.Ollama.v0.18.39-mac-x64.zip` | `2d73b987991250c07a1f9fff071222daabd22268de0ec040abd0c36d351c79ca` |
| macOS arm64 | `Metona.Ollama.v0.18.39-mac-arm64.zip` | `6f3578e3d94d8e7a832ac5c4d957f022ba86ab0b2dcc955f784a9976bc423cf9` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 切换会话后旧 run 仍会继续执行到结束，只是不再更新新会话 UI。
- 模型能力缓存仍按模型名保存，旧响应可能提前填充缓存。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.39 覆盖 0.18.38。
2. 无需修改设置；回调所有权与模型能力校验自动生效。
