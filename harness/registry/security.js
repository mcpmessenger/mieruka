/**
 * security.js — endpoint policy for registry stacks.
 *
 * Blocks cloud-metadata and link-local destinations, URL credentials and key-like
 * strings. The same checks run at registration AND again immediately before every
 * connection and request (guardedFetch), because a hostname's address can change.
 *
 * Residual risk (documented, not closed): the address a hostname resolves to can
 * change between our check and the socket connect (DNS rebinding).
 */

import dns from 'dns/promises';
import net from 'net';

export class StackSecurityError extends Error {
  /** @param {string} code  bad-url | bad-scheme | credentials-in-url | secret-in-url | blocked-host | blocked-address | unresolvable | redirect-blocked | raw-secret */
  constructor(code, message) {
    super(message);
    this.name = 'StackSecurityError';
    this.code = code;
  }
}

/** Cloud metadata service hostnames (lower-case, no trailing dot). */
export const BLOCKED_HOSTNAMES = [
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
  'metadata.tencentyun.com',
  'metadata.platformequinix.com',
];

const SENSITIVE_PARAM = /(^|[_-])(token|key|secret|password|passwd|auth|apikey|access[_-]?token)$/i;

function v4ToNumber(ip) {
  const p = ip.split('.').map(Number);
  return ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
}

function v4InCidr(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xFFFFFFFF << (32 - bits)) >>> 0;
  return ((v4ToNumber(ip) & mask) >>> 0) === ((v4ToNumber(base) & mask) >>> 0);
}

/** Expand an IPv6 literal to eight 16-bit groups, or null. */
function expandV6(raw) {
  const ip = raw.split('%')[0];
  const [head, tail = ''] = ip.split('::');
  const hasGap = ip.includes('::');
  const split = s => (s === '' ? [] : s.split(':'));
  const embed = arr => arr.flatMap(g => {
    if (!g.includes('.')) return [g];
    const n = v4ToNumber(g);
    return [Math.floor(n / 65536).toString(16), (n % 65536).toString(16)];
  });
  const h = embed(split(head));
  const t = hasGap ? embed(split(tail)) : [];
  const fill = hasGap ? 8 - h.length - t.length : 0;
  if (fill < 0) return null;
  const groups = [...h, ...Array(fill).fill('0'), ...t].map(g => parseInt(g || '0', 16));
  return groups.length === 8 && groups.every(Number.isFinite) ? groups : null;
}

/** Why an IP literal is blocked, or null if it is allowed. */
export function blockedAddressReason(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) {
    if (v4InCidr(ip, '169.254.0.0', 16)) return '169.254.0.0/16 is link-local / cloud metadata';
    if (ip === '100.100.100.200') return '100.100.100.200 is the Alibaba Cloud metadata address';
    return null;
  }
  if (kind === 6) {
    const g = expandV6(ip);
    if (!g) return 'unparseable IPv6 address';
    if ((g[0] & 0xffc0) === 0xfe80) return 'fe80::/10 is link-local';
    if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every(x => x === 0) && g[7] === 0x0254) return 'fd00:ec2::254 is the AWS IPv6 metadata address';
    const embedsV4 = g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff;          // ::ffff:a.b.c.d
    const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0); // 64:ff9b::a.b.c.d
    if (embedsV4 || nat64) {
      const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
      const why = blockedAddressReason(v4);
      if (why) return `${why} (embedded in ${ip})`;
    }
  }
  return null;
}

/**
 * Throws StackSecurityError unless the URL is an allowed endpoint. Hostnames are
 * resolved and every returned address is checked. Loopback and private ranges are
 * allowed (local servers are the main use case).
 * @returns {Promise<{ host: string, addresses: string[] }>}
 */
export async function assertUrlAllowed(rawUrl, { lookup = dns.lookup } = {}) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new StackSecurityError('bad-url', `not a valid URL: ${String(rawUrl).slice(0, 80)}`); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new StackSecurityError('bad-scheme', `scheme "${u.protocol}" is not allowed (http or https only)`);
  if (u.username || u.password) throw new StackSecurityError('credentials-in-url', 'URL must not contain credentials; reference a header secret by environment variable name instead');
  for (const [k, v] of u.searchParams) {
    if (v && SENSITIVE_PARAM.test(k)) throw new StackSecurityError('secret-in-url', `query parameter "${k}" looks like a secret; reference a header secret by environment variable name instead`);
  }

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (BLOCKED_HOSTNAMES.includes(host)) throw new StackSecurityError('blocked-host', `host "${host}" is a cloud metadata hostname and is not allowed`);

  if (net.isIP(host)) {
    const why = blockedAddressReason(host);
    if (why) throw new StackSecurityError('blocked-address', `address ${host} is not allowed: ${why}`);
    return { host, addresses: [host] };
  }

  let addrs;
  try { addrs = await lookup(host, { all: true }); } catch (e) { throw new StackSecurityError('unresolvable', `host "${host}" does not resolve (${e.code ?? e.message})`); }
  for (const { address } of addrs) {
    const why = blockedAddressReason(address);
    if (why) throw new StackSecurityError('blocked-address', `host "${host}" resolves to ${address}, which is not allowed: ${why}`);
  }
  return { host, addresses: addrs.map(a => a.address) };
}

// ── key-like strings ──────────────────────────────────────────────────────────

const SECRET_PATTERNS = [
  ['Anthropic-style key', /sk-ant-[A-Za-z0-9_-]{10,}/],
  ['API key (sk-...)', /\bsk-[A-Za-z0-9]{20,}/],
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/],
  ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{20,}/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{30,}/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['bearer token value', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
];

/** Name of the key-like pattern a string matches, or null. */
export function looksLikeSecret(str) {
  if (typeof str !== 'string') return null;
  for (const [name, re] of SECRET_PATTERNS) if (re.test(str)) return name;
  return null;
}

/** First key-like string anywhere in a JSON-able value: { path, kind } or null. */
export function findSecret(value, path = '') {
  if (typeof value === 'string') {
    const kind = looksLikeSecret(value);
    return kind ? { path: path || '(root)', kind } : null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) { const r = findSecret(value[i], `${path}[${i}]`); if (r) return r; }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) { const r = findSecret(v, path ? `${path}.${k}` : k); if (r) return r; }
  }
  return null;
}

// ── guarded fetch ─────────────────────────────────────────────────────────────

/**
 * A fetch that re-checks the destination of every request and refuses redirects
 * (a redirect could point at a metadata address).
 */
export function guardedFetch(baseFetch = globalThis.fetch, { lookup } = {}) {
  return async (input, init = {}) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
    await assertUrlAllowed(url, { lookup });
    const res = await baseFetch(input, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      throw new StackSecurityError('redirect-blocked', `server answered ${res.status} with a redirect (${res.headers.get('location') ?? 'no location'}); redirects are not followed`);
    }
    return res;
  };
}
