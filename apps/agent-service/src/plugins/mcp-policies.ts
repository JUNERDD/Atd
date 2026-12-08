import net from 'node:net';
import type { AtdMcpPolicy } from '@atd/plugin-kit';

type IpClass = 'loopback' | 'blocked' | 'public';

const STRICT_HTTP_LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);
const ASCII_DNS_HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function parseIpv4Uint32(host: string): number | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function classifyIpv4(u32: number): IpClass {
  const first = u32 >>> 24;
  if (first === 127) return 'loopback';
  if (first === 0 || first === 10 || first >= 224) return 'blocked';
  if ((u32 & 0xffc00000) >>> 0 === 0x64400000) return 'blocked'; // 100.64.0.0/10 CGNAT
  if ((u32 & 0xffff0000) >>> 0 === 0xa9fe0000) return 'blocked'; // 169.254.0.0/16 link-local
  if ((u32 & 0xfff00000) >>> 0 === 0xac100000) return 'blocked'; // 172.16.0.0/12 private
  if ((u32 & 0xffffff00) >>> 0 === 0xc0000000) return 'blocked'; // 192.0.0.0/24 IETF
  if ((u32 & 0xffffff00) >>> 0 === 0xc0000200) return 'blocked'; // 192.0.2.0/24 TEST-NET-1
  if ((u32 & 0xffff0000) >>> 0 === 0xc0a80000) return 'blocked'; // 192.168.0.0/16 private
  if ((u32 & 0xfffe0000) >>> 0 === 0xc6120000) return 'blocked'; // 198.18.0.0/15 benchmark
  if ((u32 & 0xffffff00) >>> 0 === 0xc6336400) return 'blocked'; // 198.51.100.0/24 TEST-NET-2
  if ((u32 & 0xffffff00) >>> 0 === 0xcb007100) return 'blocked'; // 203.0.113.0/24 TEST-NET-3
  return 'public';
}

function parseIpv6Groups(host: string): Uint16Array | null {
  let normalized = host;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon >= 0 && normalized.includes('.')) {
    const v4 = parseIpv4Uint32(normalized.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const groups: number[] = [];
    for (const token of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
      groups.push(Number.parseInt(token, 16));
    }
    return groups;
  };
  const left = parseSide(halves[0] ?? '');
  const right = halves.length === 2 ? parseSide(halves[1] ?? '') : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  return Uint16Array.from([...left, ...Array.from({ length: missing }, () => 0), ...right]);
}

function classifyIpv6(host: string): IpClass {
  const g = parseIpv6Groups(host);
  if (!g) return 'blocked';
  const g0 = g[0] ?? 0;
  const g1 = g[1] ?? 0;
  const g2 = g[2] ?? 0;
  const g3 = g[3] ?? 0;
  const g4 = g[4] ?? 0;
  const g5 = g[5] ?? 0;
  const g6 = g[6] ?? 0;
  const g7 = g[7] ?? 0;
  const zero0To4 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (zero0To4 && g5 === 0 && g6 === 0) {
    if (g7 === 0) return 'blocked'; // ::
    if (g7 === 1) return 'loopback'; // ::1
  }
  // ::ffff:0:0/96 IPv4-mapped, ::/96 IPv4-compatible, ::ffff:0:0:0/96, or 64:ff9b::/96 NAT64
  const mappedIpv4 =
    (zero0To4 && (g5 === 0xffff || g5 === 0)) ||
    (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) ||
    (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0);
  if (mappedIpv4) {
    return classifyIpv4(((g6 << 16) | g7) >>> 0);
  }
  if ((g0 & 0xfe00) === 0xfc00) return 'blocked'; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return 'blocked'; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return 'blocked'; // fec0::/10 site-local
  if (g0 === 0x2001 && g1 === 0x0db8) return 'blocked'; // 2001:db8::/32 documentation
  if ((g0 & 0xff00) === 0xff00) return 'blocked'; // ff00::/8 multicast
  return 'public';
}

function matchesAllowedSuffix(host: string, suffixes: readonly string[]): boolean {
  for (const raw of suffixes) {
    const suffix = raw.toLowerCase();
    const dotSuffix = suffix.startsWith('.') ? suffix : `.${suffix}`;
    if (!host.endsWith(dotSuffix)) continue;
    const prefix = host.slice(0, host.length - dotSuffix.length);
    if (prefix.length > 0 && !prefix.startsWith('.') && !prefix.endsWith('.')) return true;
  }
  return false;
}

/**
 * Validates a post-substitution `agent-plugins` HTTP MCP URL against its `best.atd.mcpPolicies`
 * entry. Returns a human-readable problem string when rejected, or `null` when allowed.
 */
export function validateMcpHttpPolicy(
  rawUrl: string,
  policy: AtdMcpPolicy | undefined,
): string | null {
  const suffixes = policy?.allowedHostSuffixes ?? [];
  const hasSuffixes = suffixes.length > 0;
  const allowCustom = policy?.allowCustomHttpsHost === true;
  const allowLoopback = policy?.allowLoopback === true;
  if (!policy || (!hasSuffixes && !allowCustom && !allowLoopback)) {
    return 'its templated URL lacks a valid MCP host policy';
  }
  if (rawUrl.includes('#')) return 'its URL must not contain a fragment';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'its URL is invalid';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'its URL must not carry credentials';
  }
  if (parsed.hash !== '') return 'its URL must not contain a fragment';

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost || rawHost.includes('%')) return 'its URL host is invalid';
  const bareHost =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;

  if (parsed.protocol === 'http:') {
    if (!allowLoopback || !STRICT_HTTP_LOOPBACK.has(bareHost)) {
      return 'its URL must use https:// (http:// is allowed only on loopback when allowLoopback is enabled)';
    }
  } else if (parsed.protocol !== 'https:') {
    return 'its URL must use https://';
  }

  if (bareHost === 'localhost') {
    return allowLoopback ? null : 'its URL points to a loopback host';
  }
  if (
    bareHost === 'localhost.' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.localhost.')
  ) {
    return 'its URL points to a loopback host';
  }

  const ipVersion = net.isIP(bareHost);
  if (ipVersion === 4) {
    const u32 = parseIpv4Uint32(bareHost);
    const kind = u32 === null ? 'blocked' : classifyIpv4(u32);
    if (kind === 'blocked') return 'its URL points to a private or reserved IP address';
    if (kind === 'loopback') {
      return allowLoopback ? null : 'its URL points to a loopback IP address';
    }
    return allowCustom && !hasSuffixes ? null : 'its URL host must match an allowed domain suffix';
  }
  if (ipVersion === 6) {
    const kind = classifyIpv6(bareHost);
    if (kind === 'blocked') return 'its URL points to a private or reserved IPv6 address';
    if (kind === 'loopback') {
      return allowLoopback ? null : 'its URL points to a loopback IPv6 address';
    }
    return allowCustom && !hasSuffixes ? null : 'its URL host must match an allowed domain suffix';
  }

  if (!ASCII_DNS_HOSTNAME.test(bareHost)) {
    return 'its URL host is not a valid ASCII domain name';
  }
  if (hasSuffixes) {
    if (matchesAllowedSuffix(bareHost, suffixes)) return null;
    if (!allowCustom) return 'its URL host does not match the allowed domain suffixes';
  }
  return allowCustom ? null : 'its URL host is not permitted by the server policy';
}
