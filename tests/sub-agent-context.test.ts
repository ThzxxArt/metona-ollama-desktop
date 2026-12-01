import { describe, it, expect } from 'vitest';
import {
  SUB_AGENT_CONTEXT_BUDGET_RATIO,
  trimSubAgentMessages,
  type SubAgentMessage,
} from '../src/renderer/services/sub-agent-context.js';

function system(content = 'system'): SubAgentMessage {
  return { role: 'system', content };
}
function user(content = 'task'): SubAgentMessage {
  return { role: 'user', content };
}
function group(index: number, size = 4000): SubAgentMessage[] {
  return [
    {
      role: 'assistant',
      content: `call ${index}`,
      tool_calls: [{ type: 'function', function: { name: 'read_file', arguments: { path: `${index}.txt` } } }],
    },
    { role: 'tool', content: 'x'.repeat(size), tool_name: 'read_file' },
  ];
}

describe('sub-agent-context — 预算裁剪', () => {
  it('预算充足时保持原样', () => {
    const messages: SubAgentMessage[] = [system(), user(), ...group(1), ...group(2)];
    expect(trimSubAgentMessages(messages, 100_000)).toBe(0);
    expect(messages).toHaveLength(6);
  });

  it('超预算时删除最旧组，保留 system、task 与最近两组', () => {
    const messages: SubAgentMessage[] = [system(), user(), ...group(1), ...group(2), ...group(3), ...group(4)];
    const removed = trimSubAgentMessages(messages, 1000);

    expect(removed).toBe(4);
    expect(messages).toHaveLength(6);
    expect(messages[0]).toMatchObject({ role: 'system' });
    expect(messages[1]).toMatchObject({ role: 'user', content: 'task' });
    expect(messages.slice(2).map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant', 'tool']);
    expect(messages[2].content).toBe('call 3');
    expect(messages[4].content).toBe('call 4');
  });

  it('只保留两组时不再裁剪', () => {
    const messages: SubAgentMessage[] = [system(), user(), ...group(1), ...group(2)];
    expect(trimSubAgentMessages(messages, 1000)).toBe(0);
    expect(messages).toHaveLength(6);
  });

  it('裁剪后不产生孤立 tool 消息', () => {
    const messages: SubAgentMessage[] = [system(), user(), ...group(1), ...group(2), ...group(3)];
    trimSubAgentMessages(messages, 1000);

    for (let i = 2; i < messages.length; i++) {
      if (messages[i].role === 'tool') {
        expect(messages[i - 1].role).toBe('assistant');
      }
    }
  });

  it('num_ctx 非法时跳过', () => {
    const messages: SubAgentMessage[] = [system(), user(), ...group(1), ...group(2), ...group(3)];
    expect(trimSubAgentMessages(messages, 0)).toBe(0);
    expect(trimSubAgentMessages(messages, Number.NaN)).toBe(0);
  });

  it('预算比例固定为 80%', () => {
    expect(SUB_AGENT_CONTEXT_BUDGET_RATIO).toBe(0.8);
  });
});
