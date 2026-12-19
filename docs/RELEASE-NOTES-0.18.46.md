# Metona Ollama Desktop 0.18.46 发布说明

> 发布日期：2026-12-19  
> 类型：Patch（记忆一致性与工具超时修复）  
> 基线：0.18.45（功能提交 `e2e908d`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

本版共修复 6 个问题：

### ① MEMORY.md 写入失败污染缓存

`persistEntries` 原先先把 `_entriesCache` 指向新数组，再写文件。写入失败时内存保留未落盘内容，后续读取与磁盘不一致。

现在先写文件，成功后才更新缓存；失败时调用 `invalidateMemoryCache()`，下次读取从磁盘重建。

### ② addEntry 校验失败污染缓存

`addEntry` 将新条目直接 push 进缓存数组，再进行序列化校验。校验失败时缓存中已经出现未持久化条目。

现在使用 `updatedEntries = [...entries, entry]`，只有校验并写入成功后才替换缓存。

### ③ replaceEntry 失败留下未持久化内容

`replaceEntry` 直接修改目标条目，后续校验或写入失败时缓存已被改写。

现在构造新条目与新数组，只有成功写入后才替换缓存。

### ④ clearAll 失败/embedding 残留

`clearAll` 先把缓存置空再写文件，失败后缓存与文件不一致；同时没有清理 embedding 缓存。

现在统一走 `persistEntries([], ...)`：写文件成功后才更新缓存，并清理 embedding 缓存。

### ⑤ 访问统计写回使用旧快照覆盖新数据

`scheduleHitsFlush` 在拿到写锁前捕获 `_entriesCache`。若已有 CRUD 排队或正在写入，定时写回会用旧快照覆盖新条目。

现在在写锁回调内部读取最新 `_entriesCache`。

### ⑥ 禁用 HTTP 超时时视频抓取仍强制 90s

用户将 `httpTimeout` 设为 0（禁用）时，`web_fetch` 的 YouTube/视频分支仍执行 `Math.max(0, 90_000)`。

现在仅在 `timeout > 0` 时应用 90s 下限，禁用超时保持 0。

---

## 2. 测试

- `tests/memory-service-io.test.ts`：写入失败缓存一致、replace 失败保留旧内容、clearAll 清理 embedding。
- `tests/agent-tool-planning.test.ts`：禁用 HTTP 超时时视频抓取超时为 0。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.46.exe` | `e4e89a7f903c6cc2bc4c9509de2b236abf978b85a592be01eb8cd979a9ad1bcb` |
| Linux x64 | `Metona.Ollama.v0.18.46-x86_64.AppImage` | `32f8e8093ae75749e4621cdf10c6f5c6636587c99e23b8bee05b5031fa982e23` |
| Linux x64 | `metona-ollama_0.18.46_amd64.deb` | `7b9a927d55af87b26175cb4c0b74077eeefd40add33a905ed30aae77f766f2b7` |
| macOS x64 | `Metona.Ollama.v0.18.46-mac-x64.zip` | `7cc50ab2a4cbe58c5a4f2a8335be0fe982cb538f3524c177548d61e7f2a5877a` |
| macOS arm64 | `Metona.Ollama.v0.18.46-mac-arm64.zip` | `6a591fcc3bd8b38349a259c5e66cdfd273b3531612567314b7a22ec1effd4aac` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 记忆写入失败不会自动重试，需要调用方后续重新操作。
- 访问统计仍按 60s 防抖持久化，进程异常退出可能丢失最近一次统计。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.46 覆盖 0.18.45。
2. 无需修改设置；记忆一致性与超时修复自动生效。
