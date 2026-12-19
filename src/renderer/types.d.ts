// ── Ollama API 类型 ──

export interface OllamaMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  images?: string[];
  thinking?: string;
  reasoning_content?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
  /** 标记此消息为 LLM 压缩摘要生成 */
  compressed?: boolean;
  /** 标记此消息为临时性消息（预算警告等），上下文裁剪时优先丢弃 */
  ephemeral?: boolean;
}

export interface OllamaChatParams {
  model: string;
  messages: OllamaMessage[];
  /** 稳定会话 ID，用于 OpenCode 等需要 x-opencode-session 的兼容接口 */
  sessionId?: string;
  stream?: boolean;
  think?: boolean | 'low' | 'medium' | 'high' | 'max';
  system?: string;
  tools?: ToolDefinition[];
  keep_alive?: number | string;
  format?: unknown;
  options?: {
    num_ctx?: number;
    [key: string]: unknown;
  };
}

export interface OllamaStreamChunk {
  model?: string;
  message?: {
    role: string;
    content?: string;
    thinking?: string;
    reasoning_content?: string;
    tool_calls?: ToolCall[];
  };
  done?: boolean;
  done_reason?: string;
  eval_count?: number;
  prompt_eval_count?: number;
  prompt_eval_cached_count?: number;
  total_duration?: number;
}

export interface OllamaModelInfo {
  name: string;
  size?: number;
  digest?: string;
  modified_at?: string;
  remote_model?: string;
  remote_host?: string;
}

export interface OllamaModelDetail {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ModelCaps {
  think: boolean;
  vision: boolean;
  tools: boolean;
  completion: boolean;
  contextLength: number;
}

export interface OllamaVersionResponse {
  version: string;
  provider?: 'ollama' | 'openai' | 'anthropic';
}

export interface OllamaModelsResponse {
  models: OllamaModelInfo[];
}

export interface OllamaPsResponse {
  models?: Array<{
    name: string;
    size_vram?: number;
    context_length?: number;
    [key: string]: unknown;
  }>;
}

export interface OllamaEmbedResponse {
  embedding?: number[];
  embeddings?: number[][];
}

// ── 会话类型 ──

export interface ChatFile {
  name: string;
  language?: string;
  size?: number;
}

export interface FileContent {
  name: string;
  language: string;
  content: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  model?: string;
  think?: string;
  eval_count?: number;
  prompt_eval_count?: number;
  prompt_eval_cached_count?: number;
  total_duration?: number;
  images?: string[];
  files?: ChatFile[];
  _fileContents?: FileContent[];
  /** 视频帧数据（用于消息卡片渲染，不走 images 缩略图） */
  _videoFrames?: Array<{ name: string; base64: string; timestampSeconds: number }>;
  _videoMeta?: { fileName: string; duration: number; frameCount: number };
  /** 多视频独立指示牌 */
  _videos?: Array<{ fileName: string; frameCount: number; duration: number }>;
  stopped?: boolean;
  interrupted?: boolean;
  toolCalls?: ToolCallRecord[];
  /** 标记此消息为 LLM 压缩摘要生成 */
  compressed?: boolean;
  /** 实际发送给模型的完整系统提示词（调试用） */
  _systemPrompt?: string;
  /** 实际发送给模型的用户消息内容（含文件/图片/视频帧描述，不显示给用户） */
  _apiContent?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  model: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

// ── 桌面 Bridge 类型 ──

export interface WorkspaceFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number | null;
  modified: string;
}

export interface WorkspaceDirResult {
  success: boolean;
  entries?: WorkspaceFileEntry[];
  error?: string;
}

import type { OllamaBridgeAPI } from '../shared/contracts/ollama.js';

export interface MetonaDesktopAPI {
  isDesktop: boolean;
  info: () => Promise<AppInfo>;
  /** 检查 GitHub 最新 Release（只提示，不自动安装） */
  checkUpdate: () => Promise<{ hasUpdate: boolean; current?: string; latest?: string; url?: string; error?: string }>;
  /** 读取应用内置资源（SOUL.md），basename 防路径穿越 */
  readAppResource: (name: string) => Promise<{ success: boolean; content?: string; error?: string }>;
  /** LLM 主进程代理（Ollama / OpenAI 兼容 / Anthropic 兼容） */
  ollama: OllamaBridgeAPI;
  sys: {
    homeDir: string;
    tmpDir: string;
    shell: string;
    arch: string;
    platform: string;
    hostname: string;
    username: string;
  };
  dialog: {
    openFile: (options?: FileFilterOptions) => Promise<string[] | null>;
    saveFile: (options?: SaveFileOptions) => Promise<string | null>;
    openDirectory: () => Promise<string[] | null>;
  };
  fs: {
    readFile: (filePath: string) => Promise<{ success: boolean; content?: string; name?: string; error?: string }>;
    readFileBase64: (
      filePath: string,
    ) => Promise<{ success: boolean; content?: string; size?: number; name?: string; error?: string }>;
    writeFile: (filePath: string, content: string, encoding?: string) => Promise<{ success: boolean; error?: string }>;
  };
  tool: {
    execute: (toolName: string, args: Record<string, unknown>) => Promise<ToolResult>;
    getConfig: () => Promise<{ allowedDirs: string[]; blockedDirs: string[] }>;
    setAllowedDirs: (dirs: string[]) => Promise<void>;
    setTimeouts: (timeouts: { http?: number; mcp?: number }) => Promise<{ success: boolean }>;
  };
  notify: (title: string, body: string) => void;
  window: {
    minimize: () => void;
    maximize: () => void;
    close: () => void;
  };
  openExternal: (url: string) => void;
  onMenuAction: (callback: (action: string) => void) => void;
  onTrayAction: (callback: (action: string) => void) => void;
  onAppQuit: (callback: () => void) => void;
  removeAllListeners: (channel: string) => void;
  onMainLog: (callback: (data: { level: string; message: string; detail?: string }) => void) => void;
  db: DBAPI;
  workspace: {
    getDir: () => Promise<{ dir: string; defaultDir: string }>;
    setDir: (dir: string) => Promise<{ success: boolean; dir?: string; error?: string }>;
    listDir: (dirPath?: string) => Promise<WorkspaceDirResult>;
    readFile: (
      filePath: string,
    ) => Promise<{
      success: boolean;
      content?: string;
      path?: string;
      error?: string;
      truncated?: boolean;
      lines?: number;
    }>;
    exec: (params: { id: string; command: string; cwd?: string }) => void;
    kill: (id: string) => void;
    onOutput: (callback: (data: { id: string; type: 'stdout' | 'stderr'; data: string }) => void) => void;
    onExit: (callback: (data: { id: string; code: number | null }) => void) => void;
    /** 无超时工具命令执行，用于 AI Tool Calling 集成 */
    execTool: (
      command: string,
      cwd?: string,
    ) => Promise<{ success: boolean; stdout: string; stderr: string; exitCode: number | null; duration: number }>;
    /** AI 命令实时输出推送到工作空间终端 */
    onCmdOutput: (callback: (data: { command: string; type: 'stdout' | 'stderr'; data: string }) => void) => void;
    /** AI 命令执行完毕 */
    onCmdDone: (callback: (data: { command: string; exitCode: number | null }) => void) => void;
    /** 终止当前 AI 命令 */
    cmdKill: () => Promise<{ killed: boolean }>;
  };
  mcp: {
    startServer: (config: {
      name: string;
      command: string;
      args: string[];
      enabled: boolean;
      description?: string;
    }) => Promise<{ success: boolean; error?: string }>;
    stopServer: (name: string) => Promise<{ success: boolean }>;
    stopAll: () => Promise<{ success: boolean }>;
    callTool: (
      serverName: string,
      toolName: string,
      args: Record<string, unknown>,
    ) => Promise<{ success: boolean; result?: unknown; error?: string }>;
    getTools: () => Promise<
      Array<{
        serverName: string;
        name: string;
        fullName: string;
        description: string;
        inputSchema: { type: string; properties?: Record<string, unknown>; required?: string[] };
      }>
    >;
    getStatuses: () => Promise<Array<{ name: string; running: boolean; toolCount: number }>>;
    refreshTools: (
      name: string,
    ) => Promise<Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>>;
  };
  video: {
    extractFrames: (
      filePath: string,
      options?: { maxFrames?: number; maxWidth?: number; maxSize?: number },
    ) => Promise<{
      success: boolean;
      frames?: Array<{ name: string; base64: string; timestampSeconds: number }>;
      videoInfo?: { duration: number; width: number; height: number };
      error?: string;
    }>;
    onProgress: (callback: (data: { current: number }) => void) => void;
    removeProgressListener: () => void;
  };
  memoryAccess?: {
    read: () => Promise<{ success: boolean; content?: string; error?: string }>;
    write: (content: string, reason?: string) => Promise<{ success: boolean; error?: string }>;
    init: () => Promise<{
      success: boolean;
      action: string;
      existed: boolean;
      valid: boolean;
      backedUp?: string;
      error?: string;
    }>;
    /** 恢复前把现有 MEMORY.md 复制为 MEMORY.md.bak-<ts>（0.18.5） */
    backup?: () => Promise<{ success: boolean; existed?: boolean; path?: string; error?: string }>;
  };
}

export interface AppInfo {
  version: string;
  platform: string;
  arch: string;
  electronVersion: string;
  userDataPath: string;
}

export interface FileFilterOptions {
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface SaveFileOptions {
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

// ── State Keys ──

export type StateKey =
  | 'db'
  | 'api'
  | 'currentSession'
  | 'isStreaming'
  | 'isHistoryView'
  | 'pendingImages'
  | 'abortController'
  | 'numCtx'
  | 'historyPage'
  | 'historySearchQuery'
  | 'thinkEnabled'
  | 'toolCallingEnabled'
  | 'runCommandMode'
  | '_defaultModel'
  | '_lastSystemPrompt'
  | '_currentEvalCount'
  | '_abortToolRecords'
  | '_loopState'
  | '_loopContext'
  | 'modelSupportsTools'
  | 'maxTurns'
  | 'streamTimeout'
  | 'subAgentMaxLoops'
  | 'subAgentTimeout'
  | 'subAgentModel'
  | 'loopWatchdogMs'
  | 'globalToolMode'
  | 'connection';

// ═══════════════════════════════════════════════════════════
// Tool Calling 类型
// ═══════════════════════════════════════════════════════════

export interface ToolParameterProperty {
  type: string;
  description?: string;
  enum?: string[];
  items?: { type: string };
}

export interface ToolParameters {
  type: 'object';
  required?: string[];
  properties: Record<string, ToolParameterProperty>;
}

export interface ToolFunctionDefinition {
  name: string;
  description: string;
  parameters: ToolParameters;
}

export interface ToolDefinition {
  type: 'function';
  function: ToolFunctionDefinition;
}

export interface ToolCall {
  type: 'function';
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

export interface ToolResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface ToolCallRecord {
  name: string;
  arguments: Record<string, unknown>;
  result: ToolResult | null;
  status: 'pending' | 'running' | 'success' | 'error' | 'cancelled';
  confirmed?: boolean;
  /** 完成时间（用于排序/审计时间点） */
  timestamp: number;
  /** 实际执行耗时（毫秒）；旧数据可能没有 */
  durationMs?: number;
}

export type AgentState = 'idle' | 'sending' | 'accumulating' | 'executing' | 'confirming' | 'done';

// ═══════════════════════════════════════════════════════════
// Harness Engineering: Agent Loop 状态机
// ═══════════════════════════════════════════════════════════

/** Agent Loop 状态枚举 */
export type LoopState =
  | 'INIT' // 构建系统提示词、准备上下文
  | 'THINKING' // 调用 LLM 流式
  | 'PARSING' // 解析输出（tool_calls 提取 + 文本兜底）
  | 'EXECUTING' // 执行工具（按批次并行）
  | 'OBSERVING' // 收集工具结果、格式化
  | 'REFLECTING' // 反思：去重检测、过早停止检测、Final Answer 检测
  | 'COMPRESSING' // 触发上下文压缩
  | 'TERMINATED'; // 终止

/** Agent Loop 上下文（可序列化，支持暂停/恢复） */
export interface LoopContext {
  /** 运行所有权 ID（0.18.5） */
  runId?: string;
  /** 状态机当前状态 */
  state: LoopState;
  /** 会话 ID */
  sessionId: string;
  /** 当前 run 的用户目标（避免旧 run 读取全局最新目标） */
  userGoal?: string;
  /** 当前循环计数 */
  loopCount: number;
  /** 最大循环次数 */
  maxLoops: number;
  /** 当前轮模型输出内容 */
  content: string;
  /** 当前轮思考内容 */
  thinking: string;
  /** 本轮工具调用列表 */
  toolCalls: ToolCall[];
  /** 所有工具调用记录 */
  allToolRecords: ToolCallRecord[];
  /** 消息列表（Ollama 格式） */
  messages: OllamaMessage[];
  /** 累计 eval tokens */
  totalEvalCount: number;
  /** 累计 prompt_eval tokens */
  totalPromptEvalCount: number;
  /** 累计推理时间（纳秒） */
  totalInferenceNs: number;
  /** 本轮 eval tokens */
  loopEvalCount: number;
  /** 本轮 prompt_eval tokens */
  loopPromptEvalCount: number;
  /** 本轮缓存命中 tokens */
  loopCachedCount?: number;
  /** 本轮停止原因（stop / length / ...） */
  doneReason?: string;
  /** 本轮推理时间 */
  loopInferenceNs: number;
  /** 上一轮成功工具调用的缓存键（用于去重） */
  prevLoopSuccessKeys: string[];
  /** 上一轮工具调用（用于 onNewIteration） */
  prevToolCalls: ToolCall[];
  /** 循环开始时间 */
  startTime: number;
  /** 上一轮独立 stats（供 onNewIteration / makeStats 使用，避免累计值导致重复计算） */
  lastLoopStats?: {
    eval_count?: number;
    prompt_eval_count?: number;
    total_duration?: number;
  };
  /** R8 紧急压缩重试计数（防止溢出→压缩→重试无限循环） */
  emergencyCompressCount: number;
  /** 上下文压缩标记 — 防止同一轮重复触发压缩 */
  compressedThisCycle: boolean;
  /** 0.18.9：空响应只补一次提示，避免模型空转 */
  emptyResponseNudged?: boolean;
  /** 0.18.10：修改后未验证只提醒一次 */
  verificationNudged?: boolean;
  /** 0.18.12：相同调用连续失败只提醒一次 */
  failureNudged?: boolean;
  /** 0.18.24：本轮 run 是否失败/中止（用于跳过会话摘要） */
  loopFailed?: boolean;
}

/** System Prompt 分区（支持 LLM Prefix Caching） */
export interface SystemPromptZones {
  /** 静态区：SOUL.md / AGENTS.md + 环境基础 → 利用 LLM Prefix Caching */
  staticZone: string;
  /** 动态区：记忆检索 + 工作空间 + 实时日期 */
  dynamicZone: string;
}

/** Hook 阶段 */
export type HookPhase = 'pre_tool' | 'post_tool' | 'post_iteration' | 'pre_completion';

/** Hook 执行结果 */
export interface HookResult {
  /** 是否通过 */
  passed: boolean;
  /** 消息（通过/失败原因） */
  message: string;
  /** 附加数据 */
  data?: Record<string, unknown>;
}

/** Harness Hook 接口 */
export interface HarnessHook {
  name: string;
  phase: HookPhase;
  priority: number;
  handler: (ctx: LoopContext, data: HookData) => Promise<HookResult>;
  enabled: boolean;
}

/** Hook 上下文数据 */
export interface HookData {
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: ToolResult;
  iterationIndex?: number;
  [key: string]: unknown;
}

/** Agent 度量指标 */
export interface AgentMetrics {
  totalSessions: number;
  avgIterationsPerTask: number;
  toolSuccessRate: number;
  frequentErrors: Array<{ pattern: string; count: number }>;
  tokenEfficiency: number;
  collectedAt: number;
}

// ═══════════════════════════════════════════════════════════
// ReAct Trace 类型 (v4.0)
// ═══════════════════════════════════════════════════════════

export interface TraceEntry {
  id: string;
  sessionId: string;
  stepIndex: number;
  thought: string;
  action: string;
  actionInput: string;
  observation: string;
  loopCount: number;
  errorPattern?: string;
  createdAt: number;
}

// ═══════════════════════════════════════════════════════════
// SQLite DB IPC 接口 (v4.0)
// ═══════════════════════════════════════════════════════════

export interface SessionRow {
  id: string;
  title: string;
  model: string;
  system_prompt: string | null;
  parent_id: string | null;
  status: string;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string | null;
  thinking: string | null;
  images: string | null;
  tool_calls: string | null;
  tool_name: string | null;
  attachments: string | null;
  eval_count: number | null;
  prompt_eval_count: number | null;
  prompt_eval_cached_count: number | null;
  total_duration: number | null;
  created_at: number;
}

/** 会话摘要行（单条 SQL 聚合，列表/搜索不再全量加载消息） */
export interface SessionSummary {
  id: string;
  title: string;
  model: string;
  created_at: number;
  updated_at: number;
  message_count: number;
}

export interface DBAPI {
  saveSession: (session: SessionRow) => Promise<{ success: boolean; id?: string; error?: string }>;
  getSession: (id: string) => Promise<SessionRow | null>;
  getAllSessions: () => Promise<SessionRow[]>;
  /** 会话摘要列表（单条 SQL，历史列表/搜索不再全量加载消息） */
  getSessionSummaries: () => Promise<SessionSummary[]>;
  /** 按标题或消息内容搜索会话 */
  searchSessions: (query: string) => Promise<SessionSummary[]>;
  /** 全量会话+消息行（导出用，一次 IPC 取代 N+1 往返） */
  getAllSessionsData: () => Promise<{ sessions: SessionRow[]; messages: MessageRow[] }>;
  deleteSession: (id: string) => Promise<{ success: boolean; error?: string }>;
  clearAllSessions: () => Promise<{ success: boolean; error?: string }>;
  saveMessage: (msg: MessageRow) => Promise<{ success: boolean; id?: string; error?: string }>;
  saveMessagesBatch: (msgs: MessageRow[]) => Promise<{ success: boolean; count?: number; error?: string }>;
  getMessages: (sessionId: string) => Promise<MessageRow[]>;
  /** 会话全部消息 ID（差量同步基线） */
  getMessageIds: (sessionId: string) => Promise<string[]>;
  /** 删除会话中指定 ID 的消息（/undo、/retry、/compress 裁剪后同步落库） */
  deleteMessages: (sessionId: string, ids: string[]) => Promise<{ success: boolean; deleted?: number; error?: string }>;
  saveSetting: (key: string, value: unknown) => Promise<{ success: boolean; error?: string }>;
  getSetting: <T = unknown>(key: string, defaultValue?: T) => Promise<T>;
  saveSettingsBatch: (entries: Array<{ key: string; value: unknown }>) => Promise<{ success: boolean; error?: string }>;
  saveTrace: (trace: unknown) => Promise<{ success: boolean; id?: string; error?: string }>;
  saveTracesBatch: (traces: unknown[]) => Promise<{ success: boolean; count?: number; error?: string }>;
  getTraces: (sessionId: string) => Promise<TraceEntry[]>;
  exportSessions: () => Promise<unknown>;
  importSessions: (data: unknown) => Promise<{ imported: number; skipped: number }>;

  getAllTokenStats(): Promise<{
    sessions: Array<{
      session_id: string;
      title: string;
      model: string;
      created_at: number;
      total_input: number;
      total_output: number;
      total_duration: number;
      round_count: number;
    }>;
    totals: {
      total_input: number;
      total_output: number;
      total_duration: number;
      total_rounds: number;
      session_count: number;
    };
  } | null>;

  saveToolAudit(audit: unknown): Promise<{ success: boolean; id?: string; error?: string }>;
  getToolAudits(sessionId: string): Promise<{ success: boolean; audits: unknown[]; error?: string }>;
  getAllToolAudits(limit?: number): Promise<{ success: boolean; audits: unknown[]; error?: string }>;
  getMemoryEmbeddings(model: string): Promise<Array<{ entry_id: string; vector: number[] }>>;
  saveMemoryEmbedding(entryId: string, model: string, vector: number[]): Promise<{ success: boolean; error?: string }>;
  deleteMemoryEmbeddings?(entryIds: string[]): Promise<{ success: boolean; error?: string }>;
  clearMemoryEmbeddings(): Promise<{ success: boolean; error?: string }>;
}

// ── Window global 声明 ──

declare global {
  interface Window {
    metonaDesktop?: MetonaDesktopAPI;
  }
}

export {};
