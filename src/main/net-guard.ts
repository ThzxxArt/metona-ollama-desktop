/**
 * Net Guard — 内网地址访问防护（SSRF 防御）。
 *
 * 0.18.5 起把 IP 范围、URL 校验与 DNS 解析统一收敛到 net/safe-http.ts，
 * 这里只保留兼容入口，避免出现第二份 IP 规则。
 */

import { isPrivateIp, resolvePublicAddress, validateSafeUrl } from './net/safe-http.js';

export { isPrivateIp };

/**
 * 校验 URL 是否可被工具访问：
 * - 仅允许 http/https
 * - 拒绝 URL 内嵌账号密码
 * - 拒绝 localhost 及本地域名后缀
 * - 拒绝字面量内网 IP
 * - 域名需 DNS 解析后确认不指向内网地址
 */
export async function checkPublicHttpUrl(rawUrl: string): Promise<{ ok: boolean; reason?: string }> {
  const validation = validateSafeUrl(rawUrl);
  if (!validation.ok) return { ok: false, reason: validation.reason };
  const host = validation.url!.hostname;
  try {
    await resolvePublicAddress(host);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}
