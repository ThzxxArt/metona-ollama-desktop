/**
 * SubAgent - 子代理委派系统 (v0.10.3 增强版)
 * 子代理拥有受限工具集（只读），可独立完成调研/搜索/分析类任务
 * 主 Agent 通过 spawn_task 工具并行委派多个子代理
 */

import { state, KEYS } from '../state/state.js';
import { OllamaAPI } from '../api/ollama.js';
import { logInfo, logWarn, logError } from './log-service.js';
import { checkCommandSafety, snapshotSafetyState, restoreSafetyState, resetAllSafetyState, classifyError } from './agent-safety.js';
import { getWorkspaceDirPath } from './workspace-state.js';
import { validateToolPathArgs, setToolPathArg } from '../../shared/security/path-policy.js';
import { LLM_RETRY_POLICY, createAbortError, isAbortError, runWithRetry } from './agent/request-supervisor.js';
import { getThinkLevel } from './agent/prompt.js';
import { buildSubAgentSystemPrompt } from './agent/prompt-registry.js';
import { buildToolResultEnvelope as toolResultEnvelope } from './tool-result-envelope.js';
import { trimSubAgentMessages, type SubAgentMessage } from './sub-agent-context.js';
import type { ToolResult, ToolCall, ToolDefinition, OllamaStreamChunk } from '../types.js';

const SUB_AGENT_MAX_LOOPS = 10;    // 子代理最多 10 轮
const SUB_AGENT_TIMEOUT = 300000;  // 5 分钟超时
const SUB_AGENT_MAX_RESULT_LEN = 8000; // 工具结果截断上限（字符）

/** 子代理权限级别 */
export type SubAgentPermission = 'readonly' | 'limited_write' | 'full_write';

/** 只读工具白名单 */
const READONLY_TOOLS = new Set([
  'read_file', 'list_directory', 'search_files', 'diff',
  'web_search', 'web_fetch',
  'memory',
  'session',
]);

/** 有限写权限工具（不含 delete_file、run_command）*/
const LIMITED_WRITE_TOOLS = new Set([
  ...READONLY_TOOLS,
  'write_file', 'edit_file', 'file_transfer', 'compress',
  // browser 含 click/type 等交互动作，归入写权限
  'browser',
]);

/** 全写权限工具（含 run_command、delete_file、git）*/
const FULL_WRITE_TOOLS = new Set([
  ...LIMITED_WRITE_TOOLS,
  'delete_file', 'run_command', 'git', 'download_file',
]);

/** 根据权限级别获取工具白名单 */
function getToolsForPermission(permission: SubAgentPermission): Set<string> {
  switch (permission) {
    case 'readonly': return READONLY_TOOLS;
    case 'limited_write': return LIMITED_WRITE_TOOLS;
    case 'full_write': return FULL_WRITE_TOOLS;
    default: return READONLY_TOOLS;
  }
}

/** 根据权限级别获取可用工具定义
 * C3: 以全局已启用工具为基线（含 MCP 动态工具），
 * 再叠加权限白名单，确保被用户禁用的工具不会喂给子代理 LLM。 */
function getSubAgentTools(
  permission: SubAgentPermission = 'readonly',
  allTools: ToolDefinition[] = [],
): ToolDefinition[] {
  const allowed = getToolsForPermission(permission);
  return allTools.filter((d) => allowed.has(d.function.name));
}

export interface SubAgentOptions {
  maxLoops?: number;
  timeout?: number;
  model?: string;
  permission?: SubAgentPermission;
  /** 工具确认回调（继承主 Agent 的确认管线，防止子代理绕过确认机制） */
  confirmHandler?: (call: ToolCall) => Promise<boolean>;
  /** 主 Agent 当前启用的工具定义（由 tool-registry 注入，避免反向依赖） */
  tools?: ToolDefinition[];
  /** 主 Agent 的确认判定函数（由 tool-registry 注入，避免反向依赖） */
  needsConfirmation?: (toolName: string) => boolean;
  /** 工具执行器（由 tool-registry 注入，避免子代理反向 import） */
  executeTool?: (toolName: string, args: Record<string, unknown>) => Promise<ToolResult>;
}

/** 子代理文件路径参数校验统一委托 shared/security/path-policy。 */

export async function executeSubAgent(
  task: string,
  context?: string,
  options: SubAgentOptions = {}
): Promise<ToolResult> {
  const api = state.get<OllamaAPI>(KEYS.API);
  const model = options.model || state.get<string>('_defaultModel', '');
  const maxLoops = options.maxLoops ?? state.get<number>('subAgentMaxLoops', SUB_AGENT_MAX_LOOPS);
  const timeout = options.timeout ?? state.get<number>('subAgentTimeout', SUB_AGENT_TIMEOUT);
  const effectiveTimeout = timeout > 0 ? timeout : Infinity; // 0=禁用超时

  if (!api || !model) {
    return { success: false, error: '未选择模型，无法执行子任务' };
  }

  const permission = options.permission ?? 'readonly';
  const tools = getSubAgentTools(permission, options.tools ?? []);
  const toolWhitelist = getToolsForPermission(permission);
  const toolNames = [...toolWhitelist].join(', ');
  logInfo(`子 Agent 启动`, `任务: ${task.slice(0, 80)} | 权限: ${permission} | 工具: ${toolNames} | 模型: ${model}`);

  // 以用户设置为准；模型标称上限可能不准确，不再静默钳制。
  const numCtx = state.get<number>(KEYS.NUM_CTX, 131072);

  const systemPrompt = buildSubAgentSystemPrompt({ permission, toolNames, context });

  const messages: SubAgentMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: task }
  ];

  let loopCount = 0;
  const startTime = Date.now();

  // 创建子代理专属的 AbortController，支持超时和外部中止
  const subAgentAC = new AbortController();
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

  // P1 #3 修复：快照主 Agent 安全状态，子代理在隔离环境中运行
  const safetySnapshot = snapshotSafetyState();
  // 重置安全状态，让子代理从干净状态开始（不受主 Agent 的熔断器/速率限制影响）
  resetAllSafetyState();

  // 监听主 Agent 的中止信号，联动中止子代理
  const mainAC = state.get<AbortController | null>(KEYS.ABORT_CONTROLLER);
  const onMainAbort = () => { subAgentAC.abort(); };
  if (mainAC?.signal.aborted) {
    // 主 Agent 在子代理启动前已中止：立即中止，避免继续发起模型调用。
    subAgentAC.abort();
  } else if (mainAC) {
    mainAC.signal.addEventListener('abort', onMainAbort, { once: true });
  }

  // 设置超时定时器
  if (effectiveTimeout !== Infinity) {
    timeoutTimer = setTimeout(() => {
      logWarn('子 Agent 超时触发', `${effectiveTimeout / 1000}s`);
      subAgentAC.abort();
    }, effectiveTimeout);
  }

  try {
    while (loopCount < maxLoops) {
      loopCount++;

      // 检查中止信号（超时或外部中止）
      if (subAgentAC.signal.aborted) {
        logWarn('子 Agent 已中止', `${loopCount} 轮`);
        return { success: true, content: '子任务执行已中止', loops: loopCount, duration: Date.now() - startTime, partial: true };
      }

      const trimmed = trimSubAgentMessages(messages, numCtx);
      if (trimmed > 0) {
        logWarn('子 Agent 上下文裁剪', `移除 ${trimmed} 条旧消息，剩余 ${messages.length} 条（num_ctx=${numCtx}）`);
      }

      let content = '';
      let toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];

      const appendToolCall = (tc: { index?: number; function?: { name?: string; arguments?: unknown } }): void => {
        if (!tc?.function) return;
        const rawArgs = tc.function.arguments;
        let parsed: Record<string, unknown> = {};
        if (typeof rawArgs === 'string') {
          try {
            parsed = JSON.parse(rawArgs) as Record<string, unknown>;
          } catch {
            parsed = {};
          }
        } else if (rawArgs && typeof rawArgs === 'object') {
          parsed = rawArgs as Record<string, unknown>;
        }

        const index = (tc as { index?: number }).index;
        const name = tc.function.name;
        if (name && !toolWhitelist.has(name)) return;

        // OpenAI / Anthropic 适配器按 index 聚合工具调用；同一轮可以有多个同名工具。
        if (typeof index === 'number') {
          const existing = toolCalls[index];
          if (existing) {
            if (name && !existing.name) existing.name = name;
            Object.assign(existing.arguments, parsed);
            return;
          }
          if (name) {
            toolCalls[index] = { name, arguments: parsed };
            return;
          }
        }

        if (name) {
          // 无 index 时也按新调用处理，不能按名称合并；同名并行调用是合法场景。
          toolCalls.push({ name, arguments: parsed });
          return;
        }

        // 参数分片：合并到最后一个工具调用
        const last = toolCalls[toolCalls.length - 1];
        if (last) Object.assign(last.arguments, parsed);
      };

      try {
        await runWithRetry(
          LLM_RETRY_POLICY,
          subAgentAC.signal,
          async (attemptSignal, attemptIndex) => {
            if (attemptIndex > 0) {
              content = '';
              toolCalls = [];
              logWarn(`子 Agent API 重试 ${attemptIndex}/${LLM_RETRY_POLICY.maxRetries}`, '');
            }

            const attemptAC = new AbortController();
            const onAttemptAbort = (): void => attemptAC.abort();
            if (attemptSignal.aborted) throw createAbortError();
            attemptSignal.addEventListener('abort', onAttemptAbort, { once: true });
            try {
              await api.chatStream(
                {
                  model,
                  messages,
                  stream: true,
                  think: getThinkLevel(),
                  tools,
                  options: { num_ctx: numCtx },
                },
                (chunk: OllamaStreamChunk) => {
                  if (chunk.message?.content) content += chunk.message.content;
                  if (chunk.message?.tool_calls?.length) {
                    for (const tc of chunk.message.tool_calls) appendToolCall(tc);
                  }
                },
                attemptAC,
              );
            } finally {
              attemptSignal.removeEventListener('abort', onAttemptAbort);
            }
          },
          (error) => {
            const message = (error as Error)?.message || String(error);
            const classified = classifyError(message);
            return {
              retryable:
                classified.shouldRetry &&
                !/invalid[_ ]?api[_ ]?key|unauthorized|forbidden|401|403|authentication/i.test(message),
            };
          },
        );
      } catch (err) {
        if (isAbortError(err) || subAgentAC.signal.aborted) {
          logWarn('子 Agent LLM 调用被中止', `${loopCount} 轮`);
          return { success: true, content: '子任务执行已中止', loops: loopCount, duration: Date.now() - startTime, partial: true };
        }
        logError('子 Agent 调用失败（已达最大重试）', (err as Error)?.message || '未知错误');
        const message = (err as Error)?.message || 'LLM 调用失败';
        const classified = classifyError(message);
        return {
          success: false,
          error: classified.shouldRetry ? message : classified.userMessage,
          loops: loopCount,
          duration: Date.now() - startTime,
        };
      }

      // 无工具调用 → 完成
      if (toolCalls.length === 0) {
        logInfo(`子 Agent 完成`, `${loopCount} 轮, ${content.length} 字`);
        return { success: true, content, loops: loopCount, duration: Date.now() - startTime };
      }

      // index 可能稀疏（工具调用按 index 乱序到达），执行前过滤空洞。
      toolCalls = toolCalls.filter((tc) => Boolean(tc));
      if (toolCalls.length === 0) {
        logWarn('子 Agent 未获得有效工具调用', `${loopCount} 轮`);
        return { success: true, content, loops: loopCount, duration: Date.now() - startTime };
      }

      // 执行工具
      messages.push({ role: 'assistant', content, tool_calls: toolCalls.map(tc => ({
        type: 'function' as const,
        function: { name: tc.name, arguments: tc.arguments }
      })) });

      for (const tc of toolCalls) {
        // 工具执行前再次检查中止信号
        if (subAgentAC.signal.aborted) break;

        let highRiskConfirmed = false;
        // 命令安全检查（统一策略）
        if (tc.name === 'run_command') {
          const cmdStr = String(tc.arguments?.command || '');
          if (cmdStr) {
            const cmdSafety = checkCommandSafety(cmdStr);
            if (cmdSafety.riskLevel === 'forbidden') {
              logWarn(`子 Agent 命令安全拦截: ${cmdSafety.reason}`);
              messages.push({
                role: 'tool',
                content: toolResultEnvelope(tc.name, { success: false, error: `禁止执行: ${cmdSafety.reason || '命令被安全规则拦截'}` }),
                tool_name: tc.name
              });
              continue;
            }
            if (cmdSafety.riskLevel === 'high') {
              const callObj: ToolCall = { type: 'function', function: { name: tc.name, arguments: tc.arguments } };
              const confirmed = options.confirmHandler ? await options.confirmHandler(callObj) : false;
              if (!confirmed) {
                messages.push({
                  role: 'tool',
                  content: toolResultEnvelope(tc.name, { success: false, error: `用户取消了高风险操作：${cmdSafety.reason || '高风险命令'}` }),
                  tool_name: tc.name
                });
                continue;
              }
              highRiskConfirmed = true;
              if (subAgentAC.signal.aborted) break;
            }
          }
        }

        // 路径沙箱：校验所有路径参数，并写回规范化路径
        {
          const wsDir = getWorkspaceDirPath();
          const platform = typeof window !== 'undefined' ? window.metonaDesktop?.sys?.platform : undefined;
          const validation = validateToolPathArgs(tc.name, tc.arguments, wsDir, { platform });
          if (!validation.ok) {
            logWarn(`子 Agent 路径沙箱拦截: ${tc.name} — ${validation.reason}`);
            messages.push({
              role: 'tool',
              content: toolResultEnvelope(tc.name, { success: false, error: validation.reason || '路径不在工作空间范围内' }),
              tool_name: tc.name
            });
            continue;
          }
          for (const entry of validation.paths) {
            if (entry.normalized !== entry.value) setToolPathArg(tc.arguments, entry.field, entry.normalized);
          }
        }

        // 权限白名单硬校验：即使模型幻觉出越权工具名，也必须在执行前拒绝
        if (!toolWhitelist.has(tc.name)) {
          logWarn(`子 Agent 越权工具拦截: ${tc.name}（权限: ${permission}）`);
          messages.push({
            role: 'tool',
            content: toolResultEnvelope(tc.name, {
              success: false,
              error: `当前子代理权限（${permission}）不允许使用工具 ${tc.name}`,
            }),
            tool_name: tc.name
          });
          continue;
        }

        // 确认管线：子代理的写类工具与主 Agent 共用确认机制，
        // 防止借道子代理绕过用户确认（无确认回调时默认拒绝）
        if (!highRiskConfirmed && options.needsConfirmation?.(tc.name)) {
          const callObj: ToolCall = { type: 'function', function: { name: tc.name, arguments: tc.arguments } };
          const confirmed = options.confirmHandler ? await options.confirmHandler(callObj) : false;
          if (!confirmed) {
            logWarn(`子 Agent 工具被用户取消: ${tc.name}`);
            messages.push({
              role: 'tool',
              content: toolResultEnvelope(tc.name, { success: false, error: '用户取消了操作' }),
              tool_name: tc.name
            });
            continue;
          }
          // 确认期间用户可能中止了整个 Agent
          if (subAgentAC.signal.aborted) break;
        }

        try {
          if (!options.executeTool) {
            throw new Error('子代理缺少工具执行器');
          }
          const result = await options.executeTool(tc.name, tc.arguments);
          const resultStr = formatResult(tc.name, result);
          messages.push({
            role: 'tool',
            content: toolResultEnvelope(tc.name, resultStr),
            tool_name: tc.name
          });
        } catch (err) {
          messages.push({
            role: 'tool',
            content: toolResultEnvelope(tc.name, { success: false, error: (err as Error).message }),
            tool_name: tc.name
          });
        }
      }

      if (subAgentAC.signal.aborted) break;
    }
  } finally {
    // 清理超时定时器
    if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
    // 移除主 Agent 中止监听器
    if (mainAC) {
      mainAC.signal.removeEventListener('abort', onMainAbort);
    }
    // P1 #3 修复：恢复主 Agent 安全状态
    restoreSafetyState(safetySnapshot);
  }

  if (subAgentAC.signal.aborted) {
    logWarn('子 Agent 已中止', `${loopCount} 轮`);
    return {
      success: true,
      content: '子任务执行已中止',
      loops: loopCount,
      duration: Date.now() - startTime,
      partial: true,
    };
  }

  logWarn('子 Agent 达到最大轮次', `${loopCount} 轮`);
  return { success: true, content: '达到最大轮次限制', loops: loopCount, duration: Date.now() - startTime, partial: true };
}

/** 格式化工具结果给子代理（超长结果智能截断，防止上下文溢出） */
function formatResult(name: string, r: ToolResult): string {
  let str: string;
  if (!r.success) {
    // 命令/Git 失败必须保留 stdout/stderr/exitCode，否则子代理看不到编译或测试错误。
    const failure =
      name === 'run_command' || name === 'git'
        ? {
            success: false,
            error: r.error || '工具执行失败',
            exitCode: r.exitCode,
            stdout: r.stdout,
            stderr: r.stderr,
            command: r.command,
            cwd: r.cwd,
            duration: r.duration,
          }
        : { success: false, error: r.error || '工具执行失败' };
    str = JSON.stringify(failure);
  } else {
    str = JSON.stringify(r);
  }

  if (str.length > SUB_AGENT_MAX_RESULT_LEN) {
    // 智能截断：保留 JSON 结构边界
    const boundary = str.lastIndexOf('}', SUB_AGENT_MAX_RESULT_LEN);
    if (boundary > SUB_AGENT_MAX_RESULT_LEN * 0.5) {
      str = str.slice(0, boundary + 1) + `\n... (${str.length - boundary - 1} 字符已截断)`;
    } else {
      str = str.slice(0, SUB_AGENT_MAX_RESULT_LEN) + `... (${str.length - SUB_AGENT_MAX_RESULT_LEN} 字符已截断)`;
    }
  }
  return str;
}
