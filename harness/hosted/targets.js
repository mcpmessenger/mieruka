/**
 * targets.js — which hosts a hosted run may reach.
 *
 * Used twice: by the job intake (refuse a task before launch) and on the runner box (re-resolve
 * right before the run, so a name that changed its answer is refused too). A target is allowed only
 * if it is http(s), its host is not a reserved name, and EVERY address it resolves to is a public
 * unicast address. Loopback, private (RFC 1918), shared CGNAT, link-local (including the cloud
 * metadata address 169.254.169.254), unique-local, multicast, documentation and reserved ranges are
 * refused, as are IPv4-mapped / NAT64 forms of them.
 */
import dns from 'dns/promises';
import net from 'net';
import { BLOCKED_HOSTNAMES } from '../registry/security.js';

export class TargetRefused extends Error {
  constructor(reason, detail = {}) { super(reason); this.name = 'TargetRefused'; this.reason = reason; this.detail = detail; }
}

const v4ToInt = a => a.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
const inV4 = (ip, cidr) => { const [base, bits] = cidr.split('/'); const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0; return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask); };

const V4_REFUSED = [
  ['0.0.0.0/8', 'this-network'], ['10.0.0.0/8', 'private'], ['100.64.0.0/10', 'shared address space (CGNAT)'],
  ['127.0.0.0/8', 'loopback'], ['169.254.0.0/16', 'link-local (includes the cloud metadata service 169.254.169.254)'],
  ['172.16.0.0/12', 'private'], ['192.0.0.0/24', 'IETF protocol assignments'], ['192.0.2.0/24', 'documentation'],
  ['192.88.99.0/24', '6to4 relay'], ['192.168.0.0/16', 'private'], ['198.18.0.0/15', 'benchmarking'],
  ['198.51.100.0/24', 'documentation'], ['203.0.113.0/24', 'documentation'], ['224.0.0.0/4', 'multicast'],
  ['240.0.0.0/4', 'reserved'], ['255.255.255.255/32', 'broadcast'],
];

/** Expand an IPv6 address to 8 groups of 16 bits (an embedded dotted IPv4 tail is converted). */
export function expandIPv6(ip) {
  let a = ip.toLowerCase().split('%')[0];
  const dotted = a.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[2].split('.').map(Number);
    a = `${dotted[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = a.includes('::') ? a.split('::') : [a, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === null ? [] : Array(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map(g => parseInt(g || '0', 16));
}
const groupsToV4 = (g6, g7) => [g6 >> 8, g6 & 255, g7 >> 8, g7 & 255].join('.');

/** null if `ip` is a public unicast address, else the reason it is refused. */
export function refusedAddressReason(ip) {
  if (net.isIPv4(ip)) {
    for (const [cidr, why] of V4_REFUSED) if (inV4(ip, cidr)) return `${ip} is ${why} (${cidr})`;
    return null;
  }
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase();
    const g = expandIPv6(a);
    if (g.length === 8 && g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) {
      const r = refusedAddressReason(groupsToV4(g[6], g[7])); return r ? `${ip} maps to ${r}` : null;          // IPv4-mapped
    }
    if (g.length === 8 && g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0)) {
      const r = refusedAddressReason(groupsToV4(g[6], g[7])); return r ? `${ip} (NAT64) maps to ${r}` : null;  // 64:ff9b::/96
    }
    if (a === '::' ) return `${ip} is the unspecified address`;
    if (a === '::1') return `${ip} is loopback`;
    const first = parseInt(a.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return `${ip} is unique-local (fc00::/7)`;
    if ((first & 0xffc0) === 0xfe80) return `${ip} is link-local (fe80::/10)`;
    if ((first & 0xff00) === 0xff00) return `${ip} is multicast (ff00::/8)`;
    if (a.startsWith('2001:db8:') || a.startsWith('2001:0db8:')) return `${ip} is documentation (2001:db8::/32)`;
    if (a.startsWith('fd00:ec2:')) return `${ip} is the cloud metadata service`;
    return null;
  }
  return `${ip} is not an IP address`;
}

/** Shape and name checks that need no network. Returns the parsed URL. */
export function checkTargetUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '')); } catch { throw new TargetRefused('the start URL is not a valid URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new TargetRefused(`the start URL must be http or https, not ${u.protocol.replace(':', '')}`);
  if (u.username || u.password) throw new TargetRefused('the start URL must not contain credentials');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw new TargetRefused('the start URL has no host');
  if (host === 'localhost' || host.endsWith('.localhost')) throw new TargetRefused(`${host} is loopback`);
  if (host.endsWith('.internal') || host.endsWith('.local') || BLOCKED_HOSTNAMES.includes(host)) throw new TargetRefused(`${host} is a private or metadata host name`);
  if (net.isIP(host)) { const r = refusedAddressReason(host); if (r) throw new TargetRefused(r); }
  return { url: u, host };
}

/**
 * Resolve the target's host and refuse unless every address is public.
 * @returns {Promise<{ url: URL, host: string, addresses: string[] }>}
 */
export async function checkTarget(raw, { lookup = (h) => dns.lookup(h, { all: true, verbatim: true }) } = {}) {
  const { url, host } = checkTargetUrl(raw);
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else {
    try { addrs = (await lookup(host)).map(a => a.address); }
    catch (e) { throw new TargetRefused(`${host} does not resolve (${e.code ?? e.message})`); }
  }
  if (!addrs.length) throw new TargetRefused(`${host} does not resolve`);
  for (const ip of addrs) {
    const r = refusedAddressReason(ip);
    if (r) throw new TargetRefused(`${host} resolves to ${r}`, { addresses: addrs });
  }
  return { url, host, addresses: addrs };
}
