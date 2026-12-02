# Metona Ollama Desktop 0.18.33 发布说明

> 发布日期：2026-12-02  
> 类型：Patch（同轮并发工具关联）  
> 基线：0.18.32（功能提交 `3ccc615`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 同名同参数调用关联到同一个 call

Agent Loop 原先用名称 + 参数从 `batch` 反查调用。两个完全相同的调用会找到同一个对象，`onToolCallResult` 的 `call` 参数不正确。

现在并行结果携带执行时的原始 `call` 对象，回调直接使用它。

### 工作空间工具卡片可能更新错卡片

同名并发工具只按名称匹配时，后完成的调用可能更新到另一张卡片。

现在：

- 增加参数指纹 `toolArgsKey`；
- `startToolCard` 优先升级同名同参数 pending；
- `updateToolCard` 优先按名称 + 参数匹配；
- `updateToolCardDOM` 优先按 `toolCards` 索引定位；
- 卡片增加 `data-tool-args` 指纹。

### DOM 丢失时内存卡片未同步

`updateToolCardDOM` 在找不到 running 卡片时会追加 DOM，但内存 `toolCards` 没有补上，切换页签重绘后卡片会消失。现在同步追加/更新内存卡片。

---

## 2. 测试

- `tests/agent-engine-flow.test.ts`：同名同参数两次调用收到不同 call 对象。
- `tests/ui-components-workspace.test.ts`：同名不同参数卡片正确更新；DOM 丢失后切页签仍存在。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.33.exe` | `c4df2eac2228054726c9de94080557c0f61f34afb95aad6285d9bf5bbafb3209` |
| Linux x64 | `Metona.Ollama.v0.18.33-x86_64.AppImage` | `4ba3a0e7aa1b79bc103b110f8d31579574f4e3a29214741d2b1593331cdd0df7` |
| Linux x64 | `metona-ollama_0.18.33_amd64.deb` | `3a9b6e19958ba524d1130a30162d83cbc3d2d10b9b17fdda6ea04b110063227c` |
| macOS x64 | `Metona.Ollama.v0.18.33-mac-x64.zip` | `5178be2a39274c5155b0a03a18aacdbe57937d82949c1d26c74e133aa52e5433` |
| macOS arm64 | `Metona.Ollama.v0.18.33-mac-arm64.zip` | `bd4fb7e20c24485624287c51af9d52a1cf612303803403f8d302649f80d7010a` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 参数指纹使用短哈希，极端哈希碰撞时回退到同名最后一张 running/pending 卡片。
- 工具卡片 DOM 与 `toolCards` 索引依赖当前渲染顺序；切换页签会全量重绘校正。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.33 覆盖 0.18.32。
2. 无需修改设置；同轮并发关联自动修复。
