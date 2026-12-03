/**
 * agent-loop.test.js — the hosted task agent with a fake model and a fake stack session: caps stop a
 * runaway run with the cap named; the verdict comes from the verifier, not the agent; and the key is
 * never part of what the task runner or the supervisor writes.
 */
import fs from 'fs';
import { runTaskAgent } from '../harness/hosted/agent.js';
import { verifyEndState, urlFromRead } from '../harness/hosted/verify-task.js';
import { redact } from '../harness/hosted/providers.js';
import { switchableCounter } from '../harness/hosted/run-task.js';
import { createCounter, freeEncoder } from '../harness/counter.js';

afterAll(() => freeEncoder());
const KEY = 'sk-ant-api03-' + 'Z'.repeat(70);

function fakeSession(counter, pageText = '# url: https://example.test/\n1. RootWebArea "Example"') {
  const rec = (tool, text) => { counter.recordCdp('{}', text, tool, Date.now()); return text; };
  return { navigate: u => rec('navigate', pageText.replace('https://example.test/', u)), read: () => rec('read', pageText), click: t => rec('click', `clicked ${t}`), type: () => rec('type', 'typed'), submit: () => rec('submit', 'submitted') };
}
/** a model that never finishes: reads the page forever */
const loopingModel = ({ inputPerCall = 100 } = {}) => async () => ({ text: '', toolCalls: [{ id: String(Math.random()), name: 'read', input: {} }], usage: { input: inputPerCall, output: 10 }, stop: 'tool_use', assistant: { role: 'assistant', raw: {} } });

describe('caps stop a runaway task', () => {
  test('a goal that loops is stopped by the token cap, named', async () => {
    const counter = createCounter();
    const big = '# url: https://example.test/\n' + 'word '.repeat(4000);     // ~4k served tokens per read
    const r = await runTaskAgent({ session: fakeSession(counter, big), counter, provider: 'anthropic', model: 'm', apiKey: KEY, goal: 'loop', startUrl: 'https://example.test/', caps: { tokens: 50_000, wallClockMs: 600_000, maxTurns: 1000 }, callModelImpl: loopingModel() });
    expect(r.stoppedBy).toBe('token cap (50,000 tokens)');
    expect(counter.getTotals().tokensTotal).toBeGreaterThan(50_000);
    expect(counter.getTotals().tokensTotal).toBeLessThan(50_000 + 5_000);   // stops within one read of the cap
    expect(r.error).toBeNull();
  });
  test('model tokens count against the cap too', async () => {
    const counter = createCounter();
    const r = await runTaskAgent({ session: fakeSession(counter), counter, provider: 'anthropic', model: 'm', apiKey: KEY, goal: 'loop', startUrl: 'https://example.test/', caps: { tokens: 10_000, wallClockMs: 600_000, maxTurns: 1000 }, callModelImpl: loopingModel({ inputPerCall: 3000 }) });
    expect(r.stoppedBy).toBe('token cap (10,000 tokens)');
    expect(r.modelUsage.input + r.modelUsage.output).toBeGreaterThan(10_000);
  });
  test('the wall-clock cap stops it, named', async () => {
    let t = 0;
    const counter = createCounter();
    const r = await runTaskAgent({ session: fakeSession(counter), counter, provider: 'anthropic', model: 'm', apiKey: KEY, goal: 'loop', startUrl: 'https://example.test/', caps: { tokens: 1e9, wallClockMs: 600_000, maxTurns: 1000 }, callModelImpl: loopingModel(), now: () => (t += 60_000) });
    expect(r.stoppedBy).toBe('wall-clock cap (10 min)');
  });
  test('the turn cap stops it, named', async () => {
    const counter = createCounter();
    const r = await runTaskAgent({ session: fakeSession(counter), counter, provider: 'anthropic', model: 'm', apiKey: KEY, goal: 'loop', startUrl: 'https://example.test/', caps: { tokens: 1e9, wallClockMs: 1e9, maxTurns: 5 }, callModelImpl: loopingModel() });
    expect(r.stoppedBy).toBe('turn cap (5 model calls)');
    expect(r.turns).toBe(5);
  });
  test('a finish call ends the run with the agent\'s claim recorded, not judged', async () => {
    const counter = createCounter();
    const model = async () => ({ text: '', toolCalls: [{ id: '1', name: 'finish', input: { summary: 'Done, the order went through.' } }], usage: { input: 10, output: 5 }, stop: 'tool_use', assistant: { role: 'assistant', raw: {} } });
    const r = await runTaskAgent({ session: fakeSession(counter), counter, provider: 'anthropic', model: 'm', apiKey: KEY, goal: 'g', startUrl: 'https://example.test/', caps: { tokens: 1e6, wallClockMs: 1e6, maxTurns: 10 }, callModelImpl: model });
    expect(r).toMatchObject({ stoppedBy: null, agentClaim: 'Done, the order went through.', turns: 1 });
  });
});

describe('independent verifier', () => {
  test('the agent claiming success does not make a PASS: only the final page does', () => {
    expect(verifyEndState({ finalRead: '# url: https://httpbin.org/forms/post\nform still empty', expected: { text: 'custname: Ada' } }).verdict).toBe('FAIL');
  });
  test('text and URL expectations, with evidence', () => {
    const v = verifyEndState({ finalRead: '- Page URL: https://shop.example/thanks?id=4\n- text: "Thank you for your order"', expected: { text: 'thank you for your ORDER', url: 'https://shop.example/thanks' } });
    expect(v.verdict).toBe('PASS');
    expect(v.evidence.finalUrl).toBe('https://shop.example/thanks?id=4');
    expect(v.evidence.checks.map(c => c.kind)).toEqual(['text', 'url']);
    expect(v.evidence.checks[0].excerpt).toMatch(/thank you for your order/);
  });
  test('a wrong final URL fails with the reason', () => {
    const v = verifyEndState({ finalRead: '# url: https://shop.example/cart', expected: { url: 'https://shop.example/thanks' } });
    expect(v).toMatchObject({ verdict: 'FAIL' });
    expect(v.reason).toMatch(/final URL is https:\/\/shop.example\/cart/);
  });
  test('URLs are read from each stack\'s header', () => {
    expect(urlFromRead('# url: https://a.test/x\n# title: "t"')).toBe('https://a.test/x');
    expect(urlFromRead('### Page\n- Page URL: https://b.test/y\n')).toBe('https://b.test/y');
  });
  test('the verification read is not the run\'s tokens', () => {
    const main = createCounter(), verification = createCounter();
    const sw = switchableCounter(main);
    sw.recordCdp('{}', 'run '.repeat(100), 'read', Date.now());
    sw.use(verification);
    sw.recordCdp('{}', 'verify '.repeat(100), 'read', Date.now());
    expect(main.getActions()).toHaveLength(1);
    expect(verification.getActions()).toHaveLength(1);
  });
});

describe('key non-persistence on the box', () => {
  test('redact removes the key and any 12-character slice of it', () => {
    const s = `error: invalid x-api-key ${KEY} (prefix ${KEY.slice(6, 30)})`;
    const r = redact(s, KEY);
    expect(r).not.toContain(KEY);
    for (let i = 0; i + 12 <= KEY.length; i += 6) expect(r).not.toContain(KEY.slice(i, i + 12));
  });
  test('the supervisor pipes the key on stdin, zeroes it, and never puts it or its ciphertext in a record', () => {
    const src = fs.readFileSync(new URL('../infra/box/supervisor.mjs', import.meta.url), 'utf8');
    const task = src.slice(src.indexOf('async function jobTask'), src.indexOf('// ── main'));
    expect(task).toMatch(/input: keyBuf/);
    expect(task).toMatch(/keyBuf\.fill\(0\)/);
    expect(task).toMatch(/EncryptionContext: \{ purpose: 'mieruka-visitor-key', jobId: job\.jobId \}/);
    expect(task).not.toMatch(/log\([^)]*key/i);
    const spec = task.slice(task.indexOf('const spec ='), task.indexOf('\n', task.indexOf('const spec =')));
    expect(spec).not.toMatch(/key/i);                                  // the job file the runner reads has no key
    const main = src.slice(src.indexOf('async function main'));
    expect(main).not.toMatch(/keyCiphertext/);                         // the record is built field by field, never from the message
    expect(main).not.toMatch(/\.\.\.job\b/);
  });
  test('the task runner reads the key from stdin only', () => {
    const src = fs.readFileSync(new URL('../harness/hosted/run-task.js', import.meta.url), 'utf8');
    expect(src).toMatch(/const key = await readStdin\(\)/);
    expect(src).not.toMatch(/process\.env\.[A-Z_]*KEY/);
    expect(src).toMatch(/redact\(JSON\.stringify\(out\), apiKey\)/);
  });
});

describe('model request bodies', () => {
  test('no sampling parameters are sent (current models reject temperature)', async () => {
    const { callModel } = await import('../harness/hosted/providers.js');
    for (const provider of ['anthropic', 'openai']) {
      let sent;
      const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, text: async () => JSON.stringify(provider === 'anthropic' ? { content: [], usage: {} } : { choices: [{ message: {} }], usage: {} }) }; };
      await callModel({ provider, model: 'm', apiKey: 'sk-ant-' + 'x'.repeat(30), system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], fetchImpl });
      expect(sent).not.toHaveProperty('temperature');
      expect(sent).not.toHaveProperty('top_p');
    }
  });
});