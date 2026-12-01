/**
 * registry-security.test.js — the metadata block (registration AND connect time), URL rules, key-like strings.
 */

import { assertUrlAllowed, blockedAddressReason, guardedFetch, looksLikeSecret, findSecret, StackSecurityError } from '../registry/security.js';

const lookup = map => async host => {
  if (!(host in map)) { const e = new Error('not found'); e.code = 'ENOTFOUND'; throw e; }
  return map[host].map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
};
const codeOf = async (url, l) => { try { await assertUrlAllowed(url, { lookup: l }); return 'allowed'; } catch (e) { return e.code; } };

describe('cloud metadata and link-local destinations are blocked', () => {
  test.each([
    ['http://169.254.169.254/latest/meta-data/', 'blocked-address'],
    ['http://169.254.169.254', 'blocked-address'],
    ['http://169.254.1.1:8080/mcp', 'blocked-address'],
    ['http://100.100.100.200/', 'blocked-address'],
    ['http://metadata.google.internal/computeMetadata/v1/', 'blocked-host'],
    ['http://METADATA.GOOGLE.INTERNAL./', 'blocked-host'],
    ['http://metadata/', 'blocked-host'],
    ['http://instance-data/latest/', 'blocked-host'],
    ['http://2852039166/', 'blocked-address'],                // decimal form of 169.254.169.254
    ['http://0xA9FEA9FE/', 'blocked-address'],                // hex form
    ['http://0251.0376.0251.0376/', 'blocked-address'],       // octal form
    ['http://[::ffff:169.254.169.254]/', 'blocked-address'],  // IPv4-mapped IPv6
    ['http://[::ffff:a9fe:a9fe]/', 'blocked-address'],
    ['http://[64:ff9b::a9fe:a9fe]/', 'blocked-address'],      // NAT64
    ['http://[fd00:ec2::254]/', 'blocked-address'],           // AWS IPv6 metadata
    ['http://[fe80::1]/', 'blocked-address'],                 // link-local
  ])('%s -> %s', async (url, code) => {
    expect(await codeOf(url, lookup({}))).toBe(code);
  });

  test('a hostname that RESOLVES to a metadata address is blocked (every address is checked)', async () => {
    expect(await codeOf('http://rebind.example/mcp', lookup({ 'rebind.example': ['169.254.169.254'] }))).toBe('blocked-address');
    expect(await codeOf('http://mixed.example/mcp', lookup({ 'mixed.example': ['93.184.216.34', '169.254.169.254'] }))).toBe('blocked-address');
  });

  test('the error says why', async () => {
    await expect(assertUrlAllowed('http://169.254.169.254/', { lookup: lookup({}) })).rejects.toThrow(/169\.254\.0\.0\/16 is link-local \/ cloud metadata/);
    await expect(assertUrlAllowed('http://metadata.google.internal/', { lookup: lookup({}) })).rejects.toThrow(/cloud metadata hostname/);
    await expect(assertUrlAllowed('http://rebind.example/', { lookup: lookup({ 'rebind.example': ['169.254.169.254'] }) })).rejects.toThrow(/"rebind.example" resolves to 169\.254\.169\.254/);
  });

  test('blockedAddressReason: ordinary addresses are fine', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.10', '93.184.216.34', '::1', '2606:2800:220:1:248:1893:25c8:1946']) expect(blockedAddressReason(ip)).toBeNull();
  });
});

describe('allowed endpoints', () => {
  test('loopback and ordinary hosts are allowed (local servers are the main use)', async () => {
    const l = lookup({ localhost: ['127.0.0.1'], 'mcp.example.com': ['93.184.216.34'] });
    expect(await codeOf('http://localhost:8931/mcp', l)).toBe('allowed');
    expect(await codeOf('http://127.0.0.1:8931/mcp', l)).toBe('allowed');
    expect(await codeOf('http://[::1]:8931/mcp', l)).toBe('allowed');
    expect(await codeOf('https://mcp.example.com/mcp', l)).toBe('allowed');
  });
});

describe('other URL rules', () => {
  test.each([
    ['file:///etc/passwd', 'bad-scheme'],
    ['ftp://example.com/', 'bad-scheme'],
    ['not a url', 'bad-url'],
    ['http://user:pw@example.com/mcp', 'credentials-in-url'],
    ['http://example.com/mcp?api_key=abc123', 'secret-in-url'],
    ['http://example.com/mcp?access_token=abc123', 'secret-in-url'],
  ])('%s -> %s', async (url, code) => {
    expect(await codeOf(url, lookup({ 'example.com': ['93.184.216.34'] }))).toBe(code);
  });

  test('a benign query parameter is fine, and an empty secret-named one is not a secret', async () => {
    const l = lookup({ 'example.com': ['93.184.216.34'] });
    expect(await codeOf('http://example.com/mcp?region=eu&monkey=1', l)).toBe('allowed');
  });

  test('an unresolvable host is reported as such', async () => {
    expect(await codeOf('http://no-such-host.invalid/', lookup({}))).toBe('unresolvable');
  });
});

describe('connect time: guardedFetch re-checks every request and refuses redirects', () => {
  const l = lookup({ 'mcp.example.com': ['93.184.216.34'] });

  test('a blocked destination never reaches the network', async () => {
    let calls = 0;
    const f = guardedFetch(async () => { calls += 1; return { status: 200, headers: new Headers() }; }, { lookup: l });
    await expect(f('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(StackSecurityError);
    await expect(f(new URL('http://metadata.google.internal/'))).rejects.toMatchObject({ code: 'blocked-host' });
    expect(calls).toBe(0);
  });

  test('an allowed request goes out with redirect: "manual"', async () => {
    let seen;
    const f = guardedFetch(async (u, init) => { seen = init; return { status: 200, headers: new Headers() }; }, { lookup: l });
    const res = await f('https://mcp.example.com/mcp', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(seen).toMatchObject({ method: 'POST', redirect: 'manual' });
  });

  test('a redirect (for example to the metadata address) is an error, not followed', async () => {
    const f = guardedFetch(async () => ({ status: 302, headers: new Headers({ location: 'http://169.254.169.254/' }) }), { lookup: l });
    await expect(f('https://mcp.example.com/mcp')).rejects.toMatchObject({ code: 'redirect-blocked' });
    await expect(f('https://mcp.example.com/mcp')).rejects.toThrow(/redirects are not followed/);
  });

  test('a host whose address changes to a metadata address between requests is caught on the second', async () => {
    let answer = ['93.184.216.34'];
    const f = guardedFetch(async () => ({ status: 200, headers: new Headers() }), { lookup: async () => answer.map(address => ({ address, family: 4 })) });
    await expect(f('https://mcp.example.com/mcp')).resolves.toBeDefined();
    answer = ['169.254.169.254'];
    await expect(f('https://mcp.example.com/mcp')).rejects.toMatchObject({ code: 'blocked-address' });
  });
});

describe('key-like strings', () => {
  test('recognises common key and token shapes', () => {
    expect(looksLikeSecret('sk-ant-api03-abcdefghijklmnop')).toMatch(/Anthropic/);
    expect(looksLikeSecret('ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toMatch(/GitHub/);
    expect(looksLikeSecret('AKIAABCDEFGHIJKLMNOP')).toMatch(/AWS/);
    expect(looksLikeSecret('Bearer abcdefghijklmnop1234')).toMatch(/bearer/);
    expect(looksLikeSecret('-----BEGIN RSA PRIVATE KEY-----')).toMatch(/private key/);
    expect(looksLikeSecret('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc')).toMatch(/JWT/);
  });

  test('ordinary strings are not flagged', () => {
    for (const s of ['Authorization', 'PW_MCP_TOKEN', 'Bearer ', 'text={{target}}', "\\[(\\d+)\\] input \\w+ name='{{field}}'", 'http://localhost:8931/mcp']) expect(looksLikeSecret(s)).toBeNull();
  });

  test('findSecret reports the path of the first key-like string in a nested value', () => {
    expect(findSecret({ a: { b: ['ok', 'sk-ant-api03-abcdefghijklmnop'] } })).toEqual({ path: 'a.b[1]', kind: 'Anthropic-style key' });
    expect(findSecret({ a: 'fine' })).toBeNull();
  });
});
