/**
 * 命令输出与环境变量工具。
 *
 * - BoundedText：把 stdout/stderr 限制在固定字符预算内，超限保留头 60% + 尾 40%。
 * - sanitizeCommandEnv：剔除常见密钥/凭据环境变量，降低 Agent 命令泄漏宿主 secrets 的风险。
 */

export class BoundedText {
  private readonly maxChars: number;
  private head = '';
  private tail = '';
  private tailSize = 0;
  private dropped = 0;

  constructor(maxChars: number) {
    this.maxChars = Math.max(0, maxChars);
  }

  append(chunk: string): void {
    if (!chunk || this.maxChars === 0) return;
    const headBudget = Math.floor(this.maxChars * 0.6);
    const tailBudget = this.maxChars - headBudget;

    if (this.head.length < headBudget) {
      const room = headBudget - this.head.length;
      if (chunk.length <= room) {
        this.head += chunk;
        return;
      }
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }

    this.tail += chunk;
    this.tailSize += chunk.length;
    if (this.tailSize > tailBudget) {
      const overflow = this.tailSize - tailBudget;
      this.dropped += overflow;
      this.tail = this.tail.slice(overflow);
      this.tailSize = tailBudget;
    }
  }

  toString(): string {
    if (this.dropped <= 0) return this.head + this.tail;
    return `${this.head}\n...[输出过长，已省略 ${this.dropped} 字符]...\n${this.tail}`;
  }

  get truncated(): boolean {
    return this.dropped > 0;
  }
}

const SENSITIVE_ENV_PATTERN =
  /(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|AUTH|COOKIE|SESSION|PRIVATE)(_|$)|SSH_AUTH_SOCK|GPG_AGENT_INFO|OPENAI|ANTHROPIC|AWS_|AZURE_|GOOGLE_APPLICATION|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|DOCKER_AUTH/i;

/** 复制环境变量并剔除敏感项；不修改 process.env。 */
export function sanitizeCommandEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_PATTERN.test(key)) continue;
    env[key] = value;
  }
  return env;
}
