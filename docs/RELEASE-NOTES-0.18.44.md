# Metona Ollama Desktop 0.18.44 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（设置/模型异步稳定性）  
> 基线：0.18.43（功能提交 `e3b27d6`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 5 个问题：

### ① 并发加载模型时旧列表覆盖新列表

切换提供商、手动刷新或启动期间可能同时触发多次 `loadModels`。旧请求后返回时会重建下拉框，覆盖新列表；旧的后台探测还可能移除新列表中的选项。

现在 `loadModels` 使用递增序列号：

- 只有最新请求可以重建选项；
- `filterEmbedModels` 接收请求 ID，旧请求不再移除选项或更新图标；
- 旧请求的探测结果仍可写入能力缓存，但不修改当前 DOM。

### ② 清空全部历史失败无提示

`db.clearAll()` 失败会产生未处理拒绝，且后续“新建会话”不会执行或状态不明确。

现在失败显示“清空历史记录失败: …”，保留当前会话与历史，不再继续新建。

### ③ 释放显存读取连接配置失败

连接状态缺失时会读取 `getConfig`，该调用在 `try` 外，失败会产生未处理拒绝。

现在失败显示“读取连接配置失败: …”，不调用卸载。

### ④ 工作空间目录切换抛错

`workspace.setDir` 抛错时没有提示，输入框停留在失败值。

现在显示“设置失败: …”，并尝试恢复旧目录；恢复读取也失败时保留输入便于重试。

### ⑤ SearXNG 打开加载失败阻止面板

打开 SearXNG 面板前会 `await loadSearxngConfig`；读取失败会中断，面板不显示。

现在失败记录日志并提示，但仍打开面板并同步当前缓存配置。

---

## 2. 测试

- `tests/ui-components.test.ts`：并发模型列表只应用最新。
- `tests/ui-components-panels.test.ts`：清空历史失败、显存配置读取失败、工作空间切换抛错、SearXNG 打开加载失败。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.44.exe` | `d86663781ea554d234c11456b58b6b4263f1ef1c81e6beb251f4da635612925c` |
| Linux x64 | `Metona.Ollama.v0.18.44-x86_64.AppImage` | `fbf45d819a3d3c32a6bf9337e60a253dc44f31c9473ad412f5b80e579cad975e` |
| Linux x64 | `metona-ollama_0.18.44_amd64.deb` | `0a52b395c932e9727cf52759ecbf655514041269a01f5fa94898590e3df2f2b0` |
| macOS x64 | `Metona.Ollama.v0.18.44-mac-x64.zip` | `cbb5e1264ae955f5db28b2ba1a30f729ca9f2c556a6415fe3a83fe3674932196` |
| macOS arm64 | `Metona.Ollama.v0.18.44-mac-arm64.zip` | `a5cf246810e61ebd935f25ce946c0d1e9c5de6030dbe8d65ab6e5dc2ccf9fb3f` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 旧模型探测结果仍会写入能力缓存，可能提前填充缓存。
- 工作空间旧目录恢复依赖 `getDir` 成功；失败时保留用户输入。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.44 覆盖 0.18.43。
2. 无需修改设置；模型列表与设置失败路径自动生效。
