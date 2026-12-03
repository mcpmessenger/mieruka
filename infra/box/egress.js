/**
 * egress.js — the runner box's outbound rules (nftables), one ruleset per box (one run per box).
 *
 *   runner user (the harness, the browsers, the MCP servers):
 *     loopback only for its own processes (the stub resolver 127.0.0.53 is refused: no DNS at all);
 *     TCP 80/443 to the resolved addresses of the run's allowed hosts (the target host, and the
 *     model API host when the run uses one); everything else dropped. Names are provided through
 *     /etc/hosts, written by the supervisor from the same resolution.
 *   root (the supervisor) and system daemons:
 *     the instance metadata service and the Amazon Time Sync address, the VPC (resolver and the
 *     SQS/KMS interface endpoints) and S3 (through the gateway endpoint, by its published ranges);
 *     everything else dropped.
 *
 * Public egress is therefore the model API and the target host only; AWS service traffic stays on
 * the VPC endpoints.
 */
import net from 'net';

const isV4 = a => net.isIPv4(a);

/**
 * @param {{ runnerUid: number, allow: { host: string, addresses: string[] }[], vpcCidr: string, s3Cidrs: string[] }} p
 * @returns {string} an nft script (nft -f)
 */
export function egressRuleset({ runnerUid, allow, vpcCidr, s3Cidrs }) {
  if (!Number.isInteger(runnerUid) || runnerUid <= 0) throw new Error('runnerUid must be a positive integer (never root)');
  const v4 = [...new Set(allow.flatMap(a => a.addresses).filter(isV4))];
  for (const ip of allow.flatMap(a => a.addresses)) if (!isV4(ip)) { /* IPv6 answers are not allowed through; the box has no IPv6 route */ }
  if (!v4.length) throw new Error('no IPv4 address to allow: the run would have no reachable target');
  const s3 = s3Cidrs.filter(c => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(c));
  const lines = [
    'flush ruleset',
    'table inet mieruka {',
    `  set run_allow4 { type ipv4_addr; elements = { ${v4.join(', ')} } }`,
    s3.length ? `  set s3_ranges { type ipv4_addr; flags interval; elements = { ${s3.join(', ')} } }` : '  set s3_ranges { type ipv4_addr; flags interval; }',
    '  chain output {',
    '    type filter hook output priority 0; policy drop;',
    '    ct state established,related accept',
    // runner: no DNS (not even through the local stub), loopback for its own processes, the allowed hosts
    `    meta skuid ${runnerUid} ip daddr 127.0.0.53 counter reject`,
    `    meta skuid ${runnerUid} oifname "lo" accept`,
    `    meta skuid ${runnerUid} ip daddr @run_allow4 tcp dport { 80, 443 } accept`,
    // reject, not drop: a refused connection must fail at once (with drop, npx and Playwright MCP waited
    // on TCP retries until their start-up timed out: acceptance run 1)
    // every refusal is logged (rate-limited) so a failed run's record names what it tried to reach
    `    meta skuid ${runnerUid} limit rate 20/second log prefix "mieruka-reject " level info`,
    `    meta skuid ${runnerUid} meta l4proto tcp counter reject with tcp reset`,
    `    meta skuid ${runnerUid} counter reject`,
    // everyone else on the box: loopback, metadata + time sync, the VPC, S3 via its gateway
    '    oifname "lo" accept',
    '    ip daddr { 169.254.169.254, 169.254.169.123 } accept',
    `    ip daddr ${vpcCidr} accept`,
    '    ip daddr @s3_ranges tcp dport 443 accept',
    '    counter drop',
    '  }',
    '}',
    '',
  ];
  return lines.join('\n');
}

/** /etc/hosts lines for the allowed hosts (IPv4 only). */
export function hostsLines(allow) {
  return allow.flatMap(a => a.addresses.filter(isV4).map(ip => `${ip} ${a.host}`)).join('\n') + '\n';
}
