/**
 * 工具结果信封：统一边界格式，并转义结果内容中的伪造边界。
 *
 * 工具结果来自文件/网页等不可信来源，可能包含 `<<<TOOL_RESULT_END>>>`
 * 之类的文本。如果原样注入，模型可能把后续内容误认为新的系统/工具消息。
 */

const BOUNDARY_RE = /<<<\s*TOOL_RESULT_(START|END)\b[^>]*>>>/gi;

/** 把内容中的工具结果边界标记替换为不可解析的提示。 */
export function escapeToolResultBoundaries(text: string): string {
  return text.replace(BOUNDARY_RE, (_match, kind: string) => `[[TOOL_RESULT_${kind.toUpperCase()}_ESCAPED]]`);
}

/** 工具名来自内置工具或 MCP 服务器；清理会破坏 name 属性的字符。 */
function sanitizeEnvelopeName(toolName: string): string {
  const safe = toolName.replace(/["'<>\s]/g, '_').slice(0, 120);
  return safe || 'unknown';
}

/**
 * 截断/归档信封内容后补齐可能被切掉的开始/结束边界。
 * 仅当原始内容本身是信封时生效，普通 tool 文本保持原样。
 */
export function ensureToolResultEnvelope(toolName: string, original: string, truncated: string): string {
  if (!original.startsWith('<<<TOOL_RESULT_START')) return truncated;
  const start = truncated.startsWith('<<<TOOL_RESULT_START')
    ? ''
    : `<<<TOOL_RESULT_START name="${sanitizeEnvelopeName(toolName)}">>>\n`;
  const end = truncated.trimEnd().endsWith('<<<TOOL_RESULT_END>>>') ? '' : '\n<<<TOOL_RESULT_END>>>';
  return `${start}${truncated}${end}`;
}

export function buildToolResultEnvelope(toolName: string, payload: unknown, header?: string): string {
  const raw = typeof payload === 'string' ? payload : (JSON.stringify(payload) ?? String(payload));
  const body = escapeToolResultBoundaries(raw);
  const head = header ? `${header}\n` : '';
  return `<<<TOOL_RESULT_START name="${sanitizeEnvelopeName(toolName)}">>>\n${head}${body}\n<<<TOOL_RESULT_END>>>`;
}
