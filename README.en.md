<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg">
  <img alt="Metona Ollama — local-first desktop AI agent" src="docs/assets/banner-light.svg" width="100%">
</picture>

# Metona Ollama Desktop

**A local-first desktop AI agent: local/remote/Cloud Ollama plus OpenAI and Anthropic compatible APIs — with 18 built-in tools and your data kept on your machine.**

[English](README.en.md) · [简体中文](README.md)

[![Release](https://img.shields.io/github/v/release/ThzxxArt/metona-ollama-desktop?style=flat-square&color=E8734A)](https://github.com/ThzxxArt/metona-ollama-desktop/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/ThzxxArt/metona-ollama-desktop/ci.yml?style=flat-square&label=CI)](https://github.com/ThzxxArt/metona-ollama-desktop/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/ThzxxArt/metona-ollama-desktop?style=flat-square&color=2E7D32)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Ollama](https://img.shields.io/badge/Ollama-0.40%2B-000000?style=flat-square)](https://ollama.com/)
[![Platform](https://img.shields.io/badge/Windows%20%7C%20Linux%20%7C%20macOS-3C3C3C?style=flat-square)](#download)

</div>

---

## Why Metona

| 🏠 Local-first | 🔐 Keys stay in main | 🧰 18 built-in tools | 🧠 Long-term memory |
|---|---|---|---|
| Defaults to `127.0.0.1:11434`; no account, no chat upload | Remote API keys are encrypted with `safeStorage`; the renderer only sees `hasApiKey` | Files, commands, Git, search, browser, sub-agents | Workspace `MEMORY.md` + optional embedding retrieval |
| Works offline; models and history stay local | Ollama API keys never appear in logs, SQLite, or `.metona` backups | Tool panel is generated from the real registry | Keyword/IDF + `/api/embed` cosine similarity |

## Highlights

- **Five connection modes**: local Ollama, self-hosted remote, Ollama Cloud, OpenAI Chat Completions compatible, and Anthropic Messages compatible.
- **Third-party LLM providers**: custom Base URL, model name, and API key; streaming, tool calling, image input, and usage metrics are translated in the main process, including OpenCode Go's `x-opencode-session` header.
- **Isolated encrypted keys**: Ollama, OpenAI, and Anthropic keys are stored separately with `safeStorage`; the renderer only sees whether a key is configured.
- **Main-process proxy**: the renderer no longer calls any LLM directly; CORS is gone, `sandbox: true` and CSP are enabled.
- **18 built-in tools**: duplicate capabilities merged to reduce model noise and schema tokens.
- **Plan Mode removed**: no `plan_track`, no plan dialog, no `Ctrl+P`, no hidden branch. The 8-state Agent Loop remains.
- **Manual context length**: default 128K, range 1K–4M; the setting is sent as-is, and the reported model limit is advisory only.
- **Configurable max output tokens**: default 4096, range 256–131072; mapped to Ollama `num_predict`, OpenAI-compatible `max_tokens` (falling back to `max_completion_tokens` only when the server explicitly requires it), and Anthropic-compatible `max_tokens`.
- **Remote model unloading**: self-hosted remote unloads on new session/exit by default; Ollama Cloud is skipped; manual unload is available.
- **Ollama 0.40 features**: `done_reason` truncation notice, cached-token metrics, cloud badges, Think levels, structured outputs.
- **Web search & fetching**: SearXNG JSON / HTML modes (Bearer token / Basic `user:password`, 5-minute local JSON result cache) plus four built-in engines; automatic fallback to built-in engines with a 60-second cooldown when SearXNG upstream engines are all unavailable or the instance errors out (reason shown in results and logs); 5-minute auto-fetch detail cache; `web_fetch` with header/meta charset and UTF-16 BOM decoding, Markdown extraction and browser fallback; safe-http end-to-end with manual redirects, DNS pinning, cross-origin auth stripping and hardened IPv6 SSRF checks.
- **Memory System 2.0**: CJK bigram + keyword/IDF + tags/fuzzy + embedding cosine hybrid retrieval with per-entry embedding invalidation and up to 4 concurrent missing-vector generations; token-budgeted context injection; idempotent TTL decay with pinning; session-fingerprinted auto-extraction; a management panel with search/filter/sort/edit/pin/tag-aware add; shared format validation and atomic main-process writes.
- **`.metona` v3 backups**: optional password with PBKDF2 + AES-256-GCM. v1/v2 backups are rejected.
- **Read aloud**: Web Speech API, with an Ollama speech adapter reserved.
- **Update check**: async GitHub Release check; notification only, no silent install.

> [!WARNING]
> **0.18.0 is a breaking release.** It does not read the v0.17.2 `metona.db`, does not import old `.metona` backups, and does not accept old settings keys or old tool names. Back up your original database and sessions before upgrading; you will need to reconfigure the connection.
>
> **0.18.1** keeps the 0.18.0 database and settings format, so it can be installed over 0.18.0. Behavior files now load as a single file: workspace `SOUL.md` first, then `AGENTS.md`, then the built-in `SOUL.md`. The old `AGENT.md` is no longer read; rename it to `AGENTS.md` or `SOUL.md`.
>
> **0.18.2** adds OpenAI / Anthropic compatible APIs and third-party provider settings while keeping the 0.18.x database and settings format.
>
> **0.18.3** fixes OpenCode `MissingSessionID`, enables image/reasoning for third-party providers, allows context length above the reported model limit, and adds max output tokens plus Think `max`.
>
> **0.18.4** removes hardcoded model names, passes Think `max` through to OpenAI-compatible services, and automatically falls back from `max_tokens` to `max_completion_tokens` when required.
>
> **0.18.5** is a full root-cause patch for Agent abort/retry/session races, command and path security boundaries, SSRF and archive traversal, third-party structured output and streaming usage, backup completeness and future-schema protection, plus responsive layout and accessibility. No database migration; upgrades in place from 0.18.4.
>
> **0.18.6** completes the remaining 0.18.5 P2 items: memory TTL importance decay, global memory injection for image-only messages, compressed-summary exclusion from token rounds, tool-execution trace auditing, startup `/models` request coalescing, concurrent cached model capability probing, and removal of the ineffective semantic tool filter. Upgrades in place from 0.18.5.
>
> **0.18.7** fixes the safe transport layer not decompressing gzip/deflate/br, which broke SearXNG JSON and produced garbled fetched pages, and decodes GBK/Big5 pages by response charset. Upgrades in place from 0.18.6.
>
> **0.18.8** fixes SearXNG returning empty results under narrow filters such as `language=zh-CN`: language defaults to auto-detect, and an empty first page retries once without language/engine/time filters. Upgrades in place from 0.18.7.
>
> **0.18.9** unifies the Agent Loop and built-in prompts around a Harness contract: explicit execution protocol, runtime state, single security boundary, centralized compression/memory/sub-agent prompts, one-shot empty-response nudge, and a rewritten SOUL behavior guide. Upgrades in place from 0.18.8.
>
> **0.18.10** adds the Harness runtime verification loop: after a successful mutation/command without verification, it nudges once to read the file/diff/run tests before finishing. Upgrades in place from 0.18.9.
>
> **0.18.11** governs Harness context budgets: tool-message limits, truncation thresholds, and archive/diagnostics/checkpoint intervals now live in `harness-budget`, and OBSERVING refreshes the pressure snapshot after pruning instead of reusing the stale one. Upgrades in place from 0.18.10.
>
> **0.18.12** closes the Harness failure-recovery loop: after the same tool + same arguments fail twice in a row, it nudges once to change arguments/approach or state the blocker. Upgrades in place from 0.18.11.
>
> **0.18.13** fixes tool-cache consistency: workspace mutations immediately invalidate read/list/search/diff caches, so a read after a write no longer returns stale content. Upgrades in place from 0.18.12.
>
> **0.18.14** fixes third-party tool-message pairing: orphan tool messages and tool_calls with missing results are removed before sending, avoiding OpenAI / Anthropic 400 errors. Upgrades in place from 0.18.13.
>
> **0.18.15** fixes sub-agent tool-call integrity: multiple same-name calls in one turn are executed per index, sparse indexes are filtered, and aborts during tool execution report “aborted” instead of max loops. Upgrades in place from 0.18.14.
>
> **0.18.16** hardens tool-result envelopes: forged boundary markers in file/web/command output are escaped, and the main agent, history builder, and sub-agent share one envelope implementation. Upgrades in place from 0.18.15.
>
> **0.18.17** fixes historical tool pairing: only tool_calls with results are kept, calls with missing results are removed, and empty assistant messages no longer enter history. Upgrades in place from 0.18.16.
>
> **0.18.18** adds a sub-agent context budget: trims the oldest tool round-trips at 80% of num_ctx, preserving system, initial task, and the latest two groups so small contexts do not lose the system prompt. Upgrades in place from 0.18.17.
>
> **0.18.19** governs the spawn_task lifecycle: the tool-level timeout follows the sub-agent timeout with a 15s margin, results are no longer cached, and a successful sub-agent invalidates the main agent's path cache. Upgrades in place from 0.18.18.
>
> **0.18.20** closes sub-agent write verification: a successful spawn_task with limited_write/full_write enters the Harness verification loop, while readonly sub-agents do not trigger it. Upgrades in place from 0.18.19.
>
> **0.18.21** fixes tool-message pruning pairing: when only some results are pruned, only the matching tool_calls are removed, so no orphan tool messages remain. Upgrades in place from 0.18.20.
>
> **0.18.22** improves sub-agent failure output: failed run_command/git keep stdout/stderr/exitCode and share the 8000-char truncation path. Upgrades in place from 0.18.21.
>
> **0.18.23** fixes tool execution duration: a real durationMs is recorded and used by result headers, agent metrics, and tool audits; old history data no longer treats call age as duration. Upgrades in place from 0.18.22.
>
> **0.18.24** hardens failure teardown: stream errors and watchdog termination no longer save session summaries, and pending memory timers are cleared immediately. Upgrades in place from 0.18.23.
>
> **0.18.25** unifies the metrics history cap: memory, localStorage, and backup restore keep only the latest 100 entries, and repeated load calls no longer duplicate entries. Upgrades in place from 0.18.24.
>
> **0.18.26** fixes metrics backup restore: tool call names, status, and duration are preserved, so the tool heatmap and success rate no longer lose data. Upgrades in place from 0.18.25.
>
> **0.18.27** fixes session-goal tracking: runAgentLoop records the current user goal, so summaries and checkpoints no longer reuse the first historical user message. Upgrades in place from 0.18.26.
>
> **0.18.28** adds tolerant session reads: corrupted images/tool_calls JSON degrades to undefined instead of failing the whole session load. Upgrades in place from 0.18.27.
>
> **0.18.29** hardens tool-envelope names: quotes, newlines, and angle brackets in MCP tool names are sanitized instead of breaking the name attribute. Upgrades in place from 0.18.28.
>
> **0.18.30** isolates session goals: the goal lives in LoopContext.userGoal, so an old run's summary and checkpoints no longer read a newer run's global goal. Upgrades in place from 0.18.29.
>
> **0.18.31** fixes three issues: tool-result truncation no longer mutates the original object; max-turn/final-empty runs no longer save summaries; summaries fall back to the latest non-empty assistant. Upgrades in place from 0.18.30.
>
> **0.18.32** fixes tool-result archive/truncation boundaries: archived content is re-wrapped in a full envelope, head/tail truncation repairs missing boundaries, and archive detection is idempotent. Upgrades in place from 0.18.31.
>
> **0.18.33** fixes concurrent same-turn tool association: agent callbacks use the original call object, workspace cards match by name + argument fingerprint, and a lost DOM card re-syncs the in-memory card. Upgrades in place from 0.18.32.
>
> **0.18.34** fixes persistent-read stability: same-millisecond messages use rowid insertion order, and corrupted/non-array/old session summaries degrade safely and stay capped at 10. Upgrades in place from 0.18.33.
>
> **0.18.35** isolates aborted old runs: late tool results no longer write caches, invalidate path caches, update write-dedup fingerprints, or run post_tool hooks, so they cannot pollute a newer run. Upgrades in place from 0.18.34.
>
> **0.18.36** fixes the retry pipeline: a final empty-text reply with tools/thinking/stats is kept, results go back to the original session after switching, aborts are handled as a normal stop with partial saved, and an old retry no longer clears a newer run's streaming state. Upgrades in place from 0.18.35.
>
> **0.18.37** fixes manual compression and undo: sends to the same session are blocked while compressing, an old session's compression no longer rebuilds the new session's DOM, and save failures no longer abort the in-memory compression/undo. Upgrades in place from 0.18.36.
>
> **0.18.38** fixes history and undo races: search/pagination only apply the latest response, rapid session clicks load only the last one, load failures show a clear message, and undo no longer rebuilds a newly active session's DOM after a save. Upgrades in place from 0.18.37.
>
> **0.18.39** fixes callback ownership: agent/retry callbacks no longer append placeholders, streaming text, or tool cards to a newly active session, and stale model-capability responses no longer overwrite the latest selection. Upgrades in place from 0.18.38.
>
> **0.18.40** fixes header status races and escaping: running-model names are escaped, connection/version/running-model responses only apply when latest, and removing the API clears stale state. Upgrades in place from 0.18.39.
>
> **0.18.41** keeps the saved model selectable when it is temporarily absent from the model list instead of clearing the selection, and retains the header status race/escaping fixes. Upgrades in place from 0.18.40.
>
> **0.18.42** hardens async operations: retry continues after a failed pre-save, memory/MCP lists only apply the latest response, memory deletion and history delete/export failures show feedback. Upgrades in place from 0.18.41.
>
> **0.18.43** adds settings failure feedback: MCP load/toggle/delete/add failures show messages, tool-mode save failures still update badges, and SearXNG toggle/save failures roll back or notify. Upgrades in place from 0.18.42.
>
> **0.18.44** hardens settings/model async paths: concurrent `loadModels` only applies the latest list, and clear-history, connection-config read, workspace switch, and SearXNG-open failures notify or recover. Upgrades in place from 0.18.43.
>
> **0.18.45** improves input prompt cache hit rate: date/memory/summaries/workspace/runtime move to the user tail, full history is kept within budget, history cap rises 30→200, and MCP tools are sorted by name. Upgrades in place from 0.18.44.
>
> **0.18.46** fixes memory consistency and timeouts: failed MEMORY.md writes no longer pollute the cache, add/replace clone before persisting, clearAll clears embeddings, hits flush reads the latest cache, and disabled HTTP timeout is honored for video fetch. Upgrades in place from 0.18.45.
>
> **0.18.47** improves core scheduling/backup: relative/absolute and Windows-case path conflicts are detected, same-batch duplicate reads execute once, export failures are caught, declined settings no longer apply backup theme, and text tool args must be objects. Upgrades in place from 0.18.46.
>
> **0.18.48** fixes tool batches, sub-agents, and video attachments: `run_command` runs in its own batch, `diff` paths participate in dependencies, pre-aborted sub-agents skip the model, high-risk commands confirm once, and video frames persist/restore/import. Upgrades in place from 0.18.47.
>
> **0.18.49** improves persistence and scheduling: file contents/API content persist with messages, delete/clear/import reset message tracking, mutating git owns its batch, memory access stats only count returned results, and error-pattern LRU refreshes on hits. Upgrades in place from 0.18.48.
>
> **0.18.50** hardens context statistics and compression: hashing uses full content, message merging preserves images/thinking/tool_name, invalid numCtx is guarded, empty system messages are omitted, and token trends reset per run. Upgrades in place from 0.18.49.
>
> **0.18.51** hardens core runtime paths: invalid num_ctx falls back to default, metrics strictly check runId, trace fallback rebuilds non-array storage, MEMORY.md rejects duplicate IDs and avoids ID collisions, and session-summary restore normalizes entries. Upgrades in place from 0.18.50.
>
> **0.19.0** is the Memory System 2.0 major update: shared MEMORY.md format validation with atomic main-process writes, CJK bigram/IDF/tag/fuzzy + embedding hybrid retrieval, token-budgeted prompt injection, idempotent TTL decay and pinning, a searchable/filterable/editable memory panel, a memory-tool `update` action, session-fingerprinted extraction dedupe, and memory lifecycle settings. It keeps 0.18.x settings and legacy MEMORY.md compatibility, so it upgrades in place from 0.18.51.
>
> **0.19.1** hardens Memory System 2.0: blank queries no longer call embeddings, extraction ignores null/non-object entries without dropping valid ones, query matches keep result slots when many global memories exist, same-batch memory mutations are no longer deduplicated, editing old entries no longer reapplies historical TTL decay, BOM/CRLF MEMORY.md files are accepted without data loss, unsafe tag separators are sanitized, cancelling the memory-panel importance prompt no longer adds the entry, and imported memory settings refresh UI/state. Same-millisecond MEMORY.md backups get unique paths. Upgrades in place from 0.19.0.
>
> **0.19.2** optimizes and hardens Memory System 2.0: embedding caches are now invalidated per entry (adding entries or non-content updates keep vectors; content edits, removals and TTL evictions delete only affected IDs) and missing vectors generate with up to 4 concurrent `/api/embed` calls. Workspace switches and backup restores clear the global embedding cache to prevent stale vectors across workspaces or reused IDs. Rules/preferences pinned entries beyond the top-10 auto-injection are keyword-searchable, tags are security-scanned and consistently fall back to `untagged`, the memory panel add dialog accepts tags, memory-tool search limit is clamped to 1-50, and a batch `db:deleteMemoryEmbeddings` IPC is available. Upgrades in place from 0.19.1.
>
> **0.19.3** deeply hardens web search and fetching: SearXNG Basic/Bearer auth normalization, `/search` suffix and engine-list cleanup, auth-failure hints, result entity/Unicode cleanup, unsafe URL filtering, host/path-case-aware URL dedup, unresponsive-engine diagnostics, malformed payload tolerance and sparse pagination; `web_fetch` and built-in engines now all use safe-http (full-body timeout, 4 MB limit, charset decoding) with case-insensitive Content-Type, HTML sniffing and BOM stripping; safe-http strips Authorization/Cookie on cross-origin redirects and hardens IPv6/IPv4-mapped/NAT64 SSRF checks; HTML numeric entities decode full Unicode code points; the SearXNG save dialog normalizes URLs and warns when a key was not persisted. Upgrades in place from 0.19.2.
>
> **0.19.4** optimizes web search and fetching: SearXNG JSON results get a 5-minute LRU cache keyed by instance/query/engines/language/safesearch/time range/max results (cache hits keep engine stats); the default language is now truly auto-detect instead of implicitly `zh-CN`; Markdown extraction uses placeholders for `pre/code` blocks to avoid double backticks and preserve indentation; `computeRelevance` supports single-CJK-character and numeric tokens; `extract_mode` is case-insensitive; successful SearXNG saves show a toast; safe-http regressions cover body stalls after headers and aborts during body reads. Upgrades in place from 0.19.3.
>
> **0.19.5** further hardens web search and fetching: auto-fetched detail pages get a 5-minute LRU content cache (cached searches no longer refetch the same result pages); `web_fetch` fails fast without retry or browser fallback on post-redirect private-address/SSRF errors; browser fallback failures preserve the last error (HTTP 403/timeout/network); short blocked pages only try browser fallback once; sniffed HTML without Content-Type reports `text/html`; legacy plaintext SearXNG keys are cleared from SQLite only when secure persistence succeeds (main process and settings loader), otherwise kept for a later retry. Upgrades in place from 0.19.4.
>
> **0.19.6** fixes web search and fetching defects: when a SearXNG instance's default engines are all rate-limited/rejected and `web_search` would fail outright, JSON mode now auto-falls back to the four built-in engines if the page returns 0 results with unavailable engines (or on HTTP 5xx/network failure), marking the reason in results and logs; the failed instance enters a 60-second cooldown during which later queries go straight to built-in engines (cleared immediately on config change, retried after expiry); deterministic search/fetch errors (no results, auth failure, bad URL/parameters) are no longer retried as unknown errors; `web_fetch`/`decodeResponseText` sniff GBK/GB2312 and other charsets from HTML `<meta>`/XML declarations and decode UTF-16 BOM; empty Content-Type HTML sniffing covers `<h1>`/`<main>` and leading comments; browser-fallback `retries` now reports the actual retry count. Upgrades in place from 0.19.5.

## Screenshots

> The images below are SVG UI illustrations; the running app is the source of truth.

<div align="center">

| Main (light) | Main (dark) |
|---|---|
| <img src="docs/assets/screenshots/main-light.svg" alt="Main light" width="100%"> | <img src="docs/assets/screenshots/main-dark.svg" alt="Main dark" width="100%"> |

| Remote settings | 18 tools |
|---|---|
| <img src="docs/assets/screenshots/settings-remote.svg" alt="Remote settings" width="100%"> | <img src="docs/assets/screenshots/tools.svg" alt="Tools" width="100%"> |

</div>

## Download

Get the latest packages from [Releases](https://github.com/ThzxxArt/metona-ollama-desktop/releases/latest):

| Platform | Artifact | Notes |
|---|---|---|
| Windows x64 | `Metona.Ollama.Setup.v0.19.6.exe` | NSIS; unsigned, SmartScreen may warn |
| Linux x64 | `Metona.Ollama.v0.19.6-x86_64.AppImage` | Portable; `chmod +x` then run |
| Linux x64 | `metona-ollama_0.19.6_amd64.deb` | Debian / Ubuntu |
| macOS x64 | `Metona.Ollama.v0.19.6-mac-x64.zip` | Unsigned, not notarized |
| macOS arm64 | `Metona.Ollama.v0.19.6-mac-arm64.zip` | Apple Silicon |

Each release includes `SHA256SUMS.txt`. On macOS, if Gatekeeper blocks the app:

```bash
xattr -dr com.apple.quarantine "/Applications/Metona Ollama.app"
```

## Quick start

### Local Ollama

```bash
ollama serve
ollama pull qwen3:8b
```

Open Metona → **Settings → LLM connection → Ollama → Local → `http://127.0.0.1:11434`**. No API key is needed.

### Self-hosted remote

```bash
OLLAMA_HOST=0.0.0.0:11434 ollama serve
```

1. **Settings → LLM connection**, provider **Ollama**.
2. Select **Remote**, enter `https://ollama.example.com`.
3. Add an API key if the server requires authentication; leave it empty to send no `Authorization` header.
4. Choose **Self-hosted** and keep “release remote models on new session / exit” if desired.

> Plain `http://` is not encrypted. Prefer HTTPS via a reverse proxy. Unload requests carry the API key and are bounded by a 5-second timeout on exit.

### Ollama Cloud

1. Create an API key at [ollama.com](https://ollama.com).
2. In Metona, select **Remote**, `https://ollama.com`, type **Ollama Cloud**.
3. Enter the key and click **Test connection**.

Cloud models are managed by the server: automatic and manual unloading are both disabled.

### OpenAI / Anthropic compatible APIs

1. Open **Settings → LLM connection**.
2. Choose **OpenAI compatible** or **Anthropic compatible**.
3. Enter a Base URL such as `https://api.openai.com`, `https://api.deepseek.com`, `https://openrouter.ai/api/v1`, or `https://api.anthropic.com`.
4. Enter the API key and click **Test connection**.
5. If the provider does not implement `/v1/models`, enter the model under **Model name (third-party provider)** and click **Use**.

Compatibility:

- OpenAI: `/v1/chat/completions`, `/v1/models`, `/v1/embeddings`; SSE, tools, images, and usage are supported.
- Anthropic: `/v1/messages`, `/v1/models`; SSE, `tool_use`, thinking, and usage are supported. Embeddings are not available, so semantic memory falls back to keywords.
- All third-party requests go through the main process; the renderer and Agent Loop only consume normalized chunks.

## API keys

- Ollama, OpenAI, and Anthropic keys live in the main process and are encrypted separately with Electron `safeStorage`.
- The renderer, DevTools, logs, SQLite, and `.metona` backups never contain the plaintext key.
- No key → no auth header. Ollama and OpenAI use `Authorization: Bearer`; Anthropic uses `x-api-key` (and also accepts Bearer gateways).
- When a key is already saved, leaving the field empty keeps it; only **Clear** deletes the current provider's key.
- If secure storage is unavailable, the key is session-only and the UI says so.

## 18 built-in tools

<details>
<summary><strong>Expand the full tool matrix</strong></summary>

| # | Tool | Description |
|---:|---|---|
| 1 | `read_file` | Single file or `paths` batch (up to 50) |
| 2 | `write_file` | Write/append; creates parent directories |
| 3 | `list_directory` | `format: list \| tree` |
| 4 | `search_files` | Filename/content search, regex supported |
| 5 | `edit_file` | Literal or regex replacement |
| 6 | `delete_file` | Single or batch delete |
| 7 | `file_transfer` | `operation: copy \| move` |
| 8 | `download_file` | Download a URL to disk |
| 9 | `compress` | zip / tar.gz create and extract |
| 10 | `diff` | File vs file / content / git HEAD |
| 11 | `run_command` | Shell command with streaming output |
| 12 | `web_search` | SearXNG / multi-engine search |
| 13 | `web_fetch` | Readable text extraction with browser fallback |
| 14 | `browser` | `action: open/extract/screenshot/click/type/scroll/wait/evaluate/close` |
| 15 | `git` | 17 subcommands |
| 16 | `memory` | search/add/replace/update/remove/remove_batch/read_all |
| 17 | `session` | `action: list \| read` |
| 18 | `spawn_task` | Sub-agent delegation |

</details>

Removed and no longer accepted: `read_multiple_files`, `create_directory`, `tree`, `copy_file`, `move_file`, all `browser_*` tools, `session_list`, `session_read`, `calculator`, `plan_track`.

## Architecture

```mermaid
flowchart LR
  subgraph Renderer["Renderer（sandbox + CSP）"]
    UI[DOM components]
    Agent[Agent Loop / 18 tools]
    Ctx[Context manager]
    UI --> Agent --> Ctx
  end

  subgraph Preload["Preload（whitelist bridge）"]
    Bridge[metonaDesktop / ollama]
  end

  subgraph Main["Main process"]
    Ollama[OllamaService<br/>key / stream / unload]
    DB[(node:sqlite<br/>WAL)]
    Tool[ToolService]
    Secret[SecretStore<br/>safeStorage]
  end

  Agent --> Bridge --> Ollama
  Ollama -->|Bearer key| Remote[(local / self-hosted / cloud)]
  UI --> Bridge --> DB
  Bridge --> Tool
  Ollama --- Secret
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details.

## Security

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- CSP with `default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`.
- CORS allowlist removed; the renderer no longer accesses Ollama directly.
- Non-`http/https` `window.open` calls are denied.
- Path sandbox, dangerous-command blocking, SSRF protection, and log redaction.
- `.metona` backups exclude Ollama and SearXNG keys.

See [docs/SECURITY.md](docs/SECURITY.md).

## Development

Requires **Node.js 24+** and npm 12+.

```bash
git clone https://github.com/ThzxxArt/metona-ollama-desktop.git
cd metona-ollama-desktop
npm ci
npm run typecheck
npm test
npm run build
npm start
```

| Command | Purpose |
|---|---|
| `npm run lint` | ESLint |
| `npm run format:check` | Prettier |
| `npm run check:no-temperature` | Guard against sampler regression |
| `npm run test:coverage` | Full-repo coverage (all four ≥85%) |
| `npm run test:e2e` | Playwright Electron E2E |
| `npm run test:e2e:coverage` | Collect E2E V8 coverage |
| `npm run coverage:merge` | Merge unit + E2E coverage and re-check thresholds |
| `npm run dist:win` / `dist:linux` / `dist:mac` | Local packaging |

Stack: Electron 45 · TypeScript 6.0 · Vite 8 · Vitest 5 · `node:sqlite` · zod 4.

## Release

```bash
git tag v0.19.6
git push origin v0.19.6
```

GitHub Actions builds Windows / Linux / macOS artifacts, writes `SHA256SUMS.txt`, and creates the release.

## FAQ

<details>
<summary><strong>Connection errors / 401 / 403</strong></summary>

- 401/403: check the API key and model permissions.
- 404: model missing or wrong path; do not append `/api` (Metona normalizes it).
- 429: rate limited; retry later.
- TLS: check the certificate chain.
- Network: check host, port, firewall, and proxy.
</details>

<details>
<summary><strong>Do I still need OLLAMA_ORIGINS?</strong></summary>

No. All LLM requests go through the main process; the CORS allowlist was removed.
</details>

<details>
<summary><strong>Why did my sessions disappear after upgrading?</strong></summary>

0.18.0 is breaking and does not read the v0.17.2 `metona.db`. Back up the original database before upgrading; the new version creates a fresh database.
</details>

<details>
<summary><strong>Where is Plan Mode?</strong></summary>

Plan Mode, `plan_track`, the plan dialog, and `Ctrl+P` were fully removed in 0.18.0. The 8-state Agent Loop remains.
</details>

## License

[MIT](LICENSE) © 2026 **ThzxxArt**

<div align="center">
  <sub>Made with ❤️ by <a href="https://github.com/ThzxxArt">ThzxxArt</a></sub>
</div>
