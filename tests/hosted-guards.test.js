/**
 * hosted-guards.test.js — Phase 1 guards that run without AWS: target refusals (pre-launch and on
 * the box), the box's egress ruleset, and the per-run token cap.
 */
import { checkTarget, checkTargetUrl, refusedAddressReason, TargetRefused } from '../harness/hosted/targets.js';
import { egressRuleset, hostsLines } from '../infra/box/egress.js';
import { createCounter, tokenCapFromEnv, TokenCapError, freeEncoder } from '../harness/counter.js';

afterAll(() => freeEncoder());
const lookupTo = (...addresses) => async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));

describe('target refusals', () => {
  test.each([
    ['http://169.254.169.254/latest/meta-data/', /link-local .*169\.254\.169\.254/],
    ['http://localhost:3000/', /localhost is loopback/],
    ['http://app.localhost/', /loopback/],
    ['http://127.0.0.1/', /loopback/],
    ['http://10.1.2.3/', /private/],
    ['http://172.20.0.5/', /private/],
    ['http://192.168.1.10/', /private/],
    ['http://100.64.0.1/', /CGNAT/],
    ['http://0.0.0.0/', /this-network/],
    ['http://[::1]/', /loopback/],
    ['http://[fe80::1]/', /link-local/],
    ['http://[fd00::5]/', /unique-local/],
    ['http://[::ffff:127.0.0.1]/', /maps to .*loopback/],
    ['http://[fd00:ec2::254]/', /unique-local|metadata/],
    ['http://metadata.google.internal/', /private or metadata host name/],
    ['http://printer.local/', /private or metadata host name/],
  ])('%s is refused', async (url, re) => {
    await expect(checkTarget(url, { lookup: lookupTo('93.184.215.14') })).rejects.toThrow(re);
  });
  test('a public name that resolves to a private address is refused (DNS answer, not just the name)', async () => {
    await expect(checkTarget('https://rebind.example/', { lookup: lookupTo('203.0.113.9', '192.168.0.4') })).rejects.toThrow(/resolves to .*documentation|resolves to .*private/);
    await expect(checkTarget('https://rebind.example/', { lookup: lookupTo('93.184.215.14', '169.254.169.254') })).rejects.toThrow(/resolves to 169\.254\.169\.254 is link-local/);
  });
  test('NAT64 and IPv4-mapped forms of refused addresses are refused, in dotted and hex notation', () => {
    expect(refusedAddressReason('::ffff:7f00:1')).toMatch(/maps to .*loopback/);           // what URL parsing turns ::ffff:127.0.0.1 into
    expect(refusedAddressReason('::ffff:a9fe:a9fe')).toMatch(/maps to .*link-local/);       // ::ffff:169.254.169.254
    expect(refusedAddressReason('64:ff9b::a9fe:a9fe')).toMatch(/NAT64/);
    expect(refusedAddressReason('0:0:0:0:0:ffff:c0a8:0101')).toMatch(/private/);
    expect(refusedAddressReason('::ffff:5db8:d70e')).toBeNull();                              // ::ffff:93.184.215.14 is public
    expect(refusedAddressReason('2606:2800:220:1:248:1893:25c8:1946')).toBeNull();
    expect(refusedAddressReason('64:ff9b::169.254.169.254')).toMatch(/NAT64/);
    expect(refusedAddressReason('::ffff:10.0.0.1')).toMatch(/private/);
  });
  test('a public target passes and reports its addresses', async () => {
    const r = await checkTarget('https://example.com/path?q=1', { lookup: lookupTo('93.184.215.14') });
    expect(r.host).toBe('example.com');
    expect(r.addresses).toEqual(['93.184.215.14']);
  });
  test('non-http schemes, credentials and garbage are refused with a reason', () => {
    expect(() => checkTargetUrl('file:///etc/passwd')).toThrow(/http or https/);
    expect(() => checkTargetUrl('https://user:pw@example.com/')).toThrow(/credentials/);
    expect(() => checkTargetUrl('not a url')).toThrow(TargetRefused);
  });
  test('a name that does not resolve is refused', async () => {
    await expect(checkTarget('https://nx.example/', { lookup: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); } })).rejects.toThrow(/does not resolve \(ENOTFOUND\)/);
  });
});

describe('box egress ruleset', () => {
  const allow = [{ host: 'httpbin.org', addresses: ['3.210.94.60', '54.243.101.11'] }, { host: 'api.anthropic.com', addresses: ['160.79.104.10', '2607:6bc0::10'] }];
  const rules = egressRuleset({ runnerUid: 999, allow, vpcCidr: '10.42.0.0/16', s3Cidrs: ['3.5.0.0/19', '52.216.0.0/15'] });
  const lines = rules.split('\n').map(l => l.trim());
  test('default drop; runner reaches only the allowed IPv4 addresses on 80/443', () => {
    expect(rules).toContain('policy drop;');
    expect(rules).toContain('elements = { 3.210.94.60, 54.243.101.11, 160.79.104.10 }');
    expect(rules).not.toContain('2607:6bc0::10');
    expect(lines).toContain('meta skuid 999 ip daddr @run_allow4 tcp dport { 80, 443 } accept');
    expect(lines).toContain('meta skuid 999 meta l4proto tcp counter reject with tcp reset');
    expect(lines).toContain('meta skuid 999 counter reject');
    expect(rules).not.toMatch(/meta skuid 999 .*drop/);   // refusals fail fast, they never hang
    expect(lines).toContain('meta skuid 999 limit rate 20/second log prefix "mieruka-reject " level info');
    expect(lines.indexOf('meta skuid 999 limit rate 20/second log prefix "mieruka-reject " level info')).toBeLessThan(lines.indexOf('meta skuid 999 meta l4proto tcp counter reject with tcp reset'));
  });
  test('runner has no DNS, not even through the local stub: the stub drop comes before loopback accept', () => {
    const stub = lines.indexOf('meta skuid 999 ip daddr 127.0.0.53 counter reject');
    const lo = lines.indexOf('meta skuid 999 oifname "lo" accept');
    expect(stub).toBeGreaterThan(-1);
    expect(stub).toBeLessThan(lo);
  });
  test('runner rules come before the box-wide allowances (metadata, VPC, S3)', () => {
    const runnerDrop = lines.indexOf('meta skuid 999 counter reject');
    for (const l of ['ip daddr { 169.254.169.254, 169.254.169.123 } accept', 'ip daddr 10.42.0.0/16 accept', 'ip daddr @s3_ranges tcp dport 443 accept']) {
      expect(lines.indexOf(l)).toBeGreaterThan(runnerDrop);
    }
  });
  test('refuses root as the runner and a run with nothing to reach', () => {
    expect(() => egressRuleset({ runnerUid: 0, allow, vpcCidr: '10.42.0.0/16', s3Cidrs: [] })).toThrow(/never root/);
    expect(() => egressRuleset({ runnerUid: 999, allow: [{ host: 'x', addresses: ['2607::1'] }], vpcCidr: '10.42.0.0/16', s3Cidrs: [] })).toThrow(/no IPv4 address/);
  });
  test('hosts file lines are IPv4 only', () => {
    expect(hostsLines(allow)).toBe('3.210.94.60 httpbin.org\n54.243.101.11 httpbin.org\n160.79.104.10 api.anthropic.com\n');
  });
});

describe('per-run token cap (MIERUKA_TOKEN_CAP)', () => {
  const usage = (i, o) => ({ usage: { input_tokens: i, output_tokens: o } });
  test('unset: no cap (local and fixture runs are unchanged)', () => {
    expect(tokenCapFromEnv({})).toBeNull();
    const c = createCounter({ cap: null });
    for (let i = 0; i < 5; i++) c.recordMcp({ response: usage(1_000_000, 1_000_000), tool: 't', startMs: Date.now() });
    expect(c.getTotals().tokensTotal).toBe(10_000_000);
  });
  test('reaching the cap exactly is allowed; crossing it stops the run, after recording the crossing call', () => {
    const c = createCounter({ cap: 1000 });
    c.recordMcp({ response: usage(400, 600), tool: 'a', startMs: Date.now() });
    expect(c.getTotals().tokensTotal).toBe(1000);
    expect(() => c.recordMcp({ response: usage(1, 0), tool: 'b', startMs: Date.now() })).toThrow(TokenCapError);
    expect(c.getActions().map(a => a.tool)).toEqual(['a', 'b']);
    expect(c.getTotals().tokensTotal).toBe(1001);
  });
  test('the raw CDP path is capped the same way', () => {
    const c = createCounter({ cap: 5 });
    expect(() => c.recordCdp('x'.repeat(200), 'y'.repeat(200), 'DOM.getDocument', Date.now())).toThrow(/token cap reached/);
  });
  test('the cap is read from the environment and validated', () => {
    expect(tokenCapFromEnv({ MIERUKA_TOKEN_CAP: '5000000' })).toBe(5_000_000);
    expect(() => tokenCapFromEnv({ MIERUKA_TOKEN_CAP: '-1' })).toThrow(/positive integer/);
    expect(() => tokenCapFromEnv({ MIERUKA_TOKEN_CAP: 'lots' })).toThrow(/positive integer/);
  });
});
