# Metona Ollama Desktop 0.18.38 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（历史面板异步竞态与撤销 DOM 归属）  
> 基线：0.18.37（功能提交 `f85934a`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 旧搜索响应覆盖新结果

历史搜索经过 250ms 防抖后发起 IPC 查询。连续输入时，先发出的查询可能后返回，把新查询结果覆盖成旧内容。

现在每次 `loadHistory` 都分配递增序列号，查询完成后只有最新请求可以更新列表；搜索、翻页、清除、删除后的刷新共用同一序列。

### 快速点击会话被慢响应覆盖

连续点击多个历史会话时，先点击的 `getSession` 若后返回，会把用户刚选的新会话替换掉。

现在 `loadHistorySession` 使用独立序列号，只允许最后一次点击生效；打开/关闭历史面板也会使在途加载失效。

### 历史加载失败无提示

`listSessionSummaries` / `searchSessions` 失败会产生未处理拒绝，列表保持旧内容；`getSession` 失败也没有反馈。

现在：

- 列表或搜索失败：记录警告，显示“加载历史记录失败”，清空分页；
- 会话加载失败：记录警告，保持当前会话不变。

### 撤销保存期间切换会话被重建 DOM

`/undo` 在等待 `saveSession` 时用户可能切换会话并开始新 run。保存完成后原逻辑仍执行 `clearMessagesDOM()` + `renderMessages()`，会清掉新会话的流式输出。

现在只有撤销目标仍是当前会话时才重建 DOM；已切换时只保存旧会话。

---

## 2. 测试

- `tests/ui-components-chat.test.ts`：搜索竞态、会话点击竞态、列表/会话加载失败降级、撤销 DOM 归属。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.38.exe` | `aa3a887756ae05f7b5557db00fb53723dae9f4de563583bdc7820c186150bb4c` |
| Linux x64 | `Metona.Ollama.v0.18.38-x86_64.AppImage` | `f9c2d3e93c92d7070043ec796408e99ba7b856de5553ad16d433fced3f93a41b` |
| Linux x64 | `metona-ollama_0.18.38_amd64.deb` | `a745af15d9ed792c3fd2c63ff92f3737bba8370544067a6b9cb0d847ba4d6bc2` |
| macOS x64 | `Metona.Ollama.v0.18.38-mac-x64.zip` | `c9911c6d78c5d70e4d06177a9521bcaa32cdabdd34c77d2cdebd6a1b718605da` |
| macOS arm64 | `Metona.Ollama.v0.18.38-mac-arm64.zip` | `92b3b72584b37df8670275c37a5fd6c998269682e8c0571f43cd49838b823bba` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 历史列表仍按 `updated_at` 排序，不提供自定义排序。
- 请求序列只保证渲染顺序，不取消已发出的 IPC 查询。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.38 覆盖 0.18.37。
2. 无需修改设置；历史竞态保护与撤销 DOM 归属自动生效。
