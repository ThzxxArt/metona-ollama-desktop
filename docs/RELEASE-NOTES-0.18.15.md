# Metona Ollama Desktop 0.18.15 发布说明

> 发布日期：2026-12-01  
> 类型：Patch（子代理工具调用完整性）  
> 基线：0.18.14（功能提交 `c1a83c1`）  
> 升级方式：直接覆盖安装，无需迁移数据库或重新配置

---

## 1. 修复内容

### 同轮同名工具调用被错误合并

子代理的工具调用累加器此前按工具名查找已有调用：

```text
第一次 read_file(a.txt) → 创建调用
第二次 read_file(b.txt) → 命中同名调用 → 参数被覆盖
```

结果同一轮只执行一次 `read_file`，另一个文件被漏读。0.18.15 改为：

- 优先按 provider `index` 聚合参数分片；
- 有名称但 index 为空时追加新调用，不再按名称合并；
- 执行前过滤稀疏 index 产生的空槽，避免 `undefined` 调用。

### 工具执行期间中止误报最大轮次

工具执行期间用户中止时，循环 `break` 后会落到“达到最大轮次限制”的返回值。现在会先检查中止信号，返回“子任务执行已中止”，并标记 `partial: true`。

---

## 2. 测试

- `tests/agent-sub-agent.test.ts`：同轮同名调用、稀疏 index、工具执行期间中止。
- 既有权限、确认、超时、重试测试保持通过。
- 全量单测、覆盖率、构建、E2E、合并覆盖率通过。

---

## 3. 产物与 SHA256

| 平台 | 文件 | SHA256 |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.18.15.exe` | `930dc370cef447a337b06b5ce93dac1254db336905bce360030d245053839ccf` |
| Linux x64 | `Metona.Ollama.v0.18.15-x86_64.AppImage` | `f2e41337aaddd2817b54a853f041bf6e9056979f0d14a33ee865330714a6cfb2` |
| Linux x64 | `metona-ollama_0.18.15_amd64.deb` | `320a7c54efb2e4dbca905efee87c0420d34ca2c7aeebea082536fa9cc12761c6` |
| macOS x64 | `Metona.Ollama.v0.18.15-mac-x64.zip` | `5918d6f64311f95042bfe552412841cc5131179c3646023b6e34f3ace81ec61c` |
| macOS arm64 | `Metona.Ollama.v0.18.15-mac-arm64.zip` | `8d8bfc4f855e3775e65fede3fa4a6dff8dd4dd77706c89164357eca7e716f1df` |

官方汇总见 Release 附件 `SHA256SUMS.txt`。

---

## 4. 兼容性

- SQLite `user_version = 180` 不变。
- 0.18.x 设置格式不变。
- `.metona` 文件头保持 `METONA3\0`。
- 不发送 `temperature`，不引入模型名能力表。

---

## 5. 已知限制

- 无 `index` 且参数分片交错到达的极端流式场景仍无法可靠还原顺序；OpenAI / Anthropic 适配器已在主进程聚合，Ollama 原生通常一次返回完整调用。
- 子代理权限、超时与最大轮次策略保持不变。
- macOS 产物未签名/未公证；Windows 安装包未签名，SmartScreen 可能提示。

---

## 6. 升级步骤

1. 直接安装 0.18.15 覆盖 0.18.14。
2. 无需修改设置；子代理工具调用修复自动生效。
