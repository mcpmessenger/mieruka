/**
 * registry-api.test.js — the /api/stacks, /api/runs and /api/receipts endpoints,
 * on a temp state dir with a fake runner (no browser, no child process).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { mountStackApi } from '../../app/api-stacks.js';
import { computeReceiptFor } from '../registry/receipt.js';
import { loadConfig } from '../reporter.js';
import { getPresets } from '../registry/presets.js';
import { selectorAddressedServer } from '../test-support/fake-mcp.js';

const config = loadConfig();
const playwrightMap = getPresets().find(p => p.id === 'playwright').toolMap;
const body = (over = {}) => ({ name: 'Proof Stack', transport: 'http', url: 'http://127.0.0.1:8931/mcp', toolMap: playwrightMap, ...over });

let server, base, dir, runnerCalls, runnerImpl;
async function boot(extra = {}, seed = null) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mieruka-api-'));
  if (seed) fs.writeFileSync(path.join(dir, 'receipts.json'), JSON.stringify(seed));
  runnerCalls = [];
  runnerImpl = async ({ stackId, scenarioId, model, receiptId }) =>
    ({ ok: true, receipt: computeReceiptFor([{ runId: receiptId, scenarioId, model, stack: stackId, tokensTotal: 1000, success: true, latencyMs: 5 }], config) });
  const app = express();
  app.use(express.json());
  mountStackApi(app, {
    config,
    stacksFile: path.join(dir, 'stacks.json'),
    receiptsFile: path.join(dir, 'receipts.json'),
    expansionFile: path.join(dir, 'expansion-runs.json'),
    runner: async a => { runnerCalls.push(a); return runnerImpl(a); },
    connectOpts: { transportFactory: selectorAddressedServer().transportFactory },
    ...extra,
  });
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
}
const call = async (method, url, json) => {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: json ? JSON.stringify(json) : undefined });
  return { status: r.status, json: await r.json() };
};
const settle = async id => {
  for (let i = 0; i < 100; i++) { const r = await call('GET', `/api/runs/${id}`); if (r.json.status !== 'running') return r.json; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('run never settled');
};
beforeEach(() => boot());
afterEach(() => new Promise(r => server.close(r)));

describe('stacks', () => {
  test('GET lists the built-in presets first', async () => {
    const r = await call('GET', '/api/stacks');
    expect(r.status).toBe(200);
    expect(r.json.stacks.map(s => s.id)).toEqual(['glazyr', 'playwright', 'cdp', 'axtree']);
  });
  test('POST registers a valid stack and GET lists it after the presets', async () => {
    const r = await call('POST', '/api/stacks', body());
    expect(r.status).toBe(201);
    expect(r.json.stack.id).toBe('proof-stack');
    expect(r.json.validation.status).toBe('valid');
    const list = await call('GET', '/api/stacks');
    expect(list.json.stacks.map(s => s.id)).toEqual(['glazyr', 'playwright', 'cdp', 'axtree', 'proof-stack']);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'stacks.json'), 'utf8')).stacks).toHaveLength(5);
  });
  test('duplicate id is 409; preset id is 400', async () => {
    await call('POST', '/api/stacks', body());
    expect((await call('POST', '/api/stacks', body())).status).toBe(409);
    const r = await call('POST', '/api/stacks', body({ id: 'glazyr', name: 'x1' }));
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('id-reserved');
  });
  test('a raw header value is rejected and never stored', async () => {
    const r = await call('POST', '/api/stacks', body({ headers: [{ name: 'Authorization', value: 'abc' }] }));
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('raw-secret');
    expect(fs.existsSync(path.join(dir, 'stacks.json'))).toBe(false);
  });
  test('cloud metadata addresses are rejected at registration, before any connect', async () => {
    for (const url of ['http://169.254.169.254/latest/meta-data', 'http://metadata.google.internal/mcp', 'http://[fd00:ec2::254]/mcp']) {
      const r = await call('POST', '/api/stacks', body({ url }));
      expect(r.status).toBe(422);
      expect(r.json.error.message).toMatch(/metadata|link-local|blocked|not allowed/i);
    }
    expect((await call('GET', '/api/stacks')).json.stacks).toHaveLength(4);
  });
  test('a server missing a mapped tool is rejected with verb and tool', async () => {
    const map = { ...playwrightMap, read: { ...playwrightMap.read, tool: 'no_such_tool' } };
    const r = await call('POST', '/api/stacks', body({ toolMap: map }));
    expect(r.status).toBe(422);
    expect(r.json.error).toMatchObject({ code: 'tool-not-found', verb: 'read', tool: 'no_such_tool' });
  });
  test('stdio is refused by default', async () => {
    const r = await call('POST', '/api/stacks', { name: 'local one', transport: 'stdio', command: 'node', toolMap: playwrightMap });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('stdio-disabled');
  });
  test('DELETE: user stack yes, preset no, unknown 404', async () => {
    await call('POST', '/api/stacks', body());
    expect((await call('DELETE', '/api/stacks/glazyr')).status).toBe(403);
    expect((await call('DELETE', '/api/stacks/nope')).status).toBe(404);
    expect((await call('DELETE', '/api/stacks/proof-stack')).status).toBe(200);
    expect((await call('GET', '/api/stacks')).json.stacks).toHaveLength(4);
  });
});

describe('runs and receipts', () => {
  test('POST /api/runs returns 202 and the receipt appears in the exact built-in shape', async () => {
    await call('POST', '/api/stacks', body());
    const r = await call('POST', '/api/runs', { stackId: 'proof-stack', scenarioId: 's1', model: 'gpt-4o' });
    expect(r.status).toBe(202);
    const id = r.json.receiptId;
    expect(typeof id).toBe('string');
    const done = await settle(id);
    expect(done.status).toBe('done');
    const rc = await call('GET', `/api/receipts/${id}`);
    expect(rc.status).toBe(200);
    expect(Object.keys(rc.json).sort()).toEqual(['generatedAt', 'model', 'runId', 'scenarioId', 'stacks', 'winner']);
    expect(Object.keys(rc.json.stacks[0]).sort()).toEqual(['additionalTasks', 'estimatedCostUSD', 'latencyMs', 'savingsSummary', 'stack', 'success', 'tokensPerCorrectTask', 'tokensTotal']);
    expect(rc.json.runId).toBe(id);
    expect(rc.json.model).toBe('gpt-4o');
    expect(runnerCalls[0]).toMatchObject({ stackId: 'proof-stack', scenarioId: 's1', model: 'gpt-4o' });
  });
  test('an expansion baseline run is stored in expansion-runs.json, never in receipts.json, and its receipt is served', async () => {
    const r = await call('POST', '/api/runs', { stackId: 'axtree', scenarioId: 's4' });
    expect(r.status).toBe(202);
    const st = await settle(r.json.receiptId);
    expect(st.status).toBe('done');
    expect(st.expansion).toBe(true);
    expect(fs.existsSync(path.join(dir, 'receipts.json'))).toBe(false);
    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'expansion-runs.json'), 'utf8')).runs;
    expect(stored.map(x => x.receiptId)).toEqual([r.json.receiptId]);
    const rc = await call('GET', `/api/receipts/${r.json.receiptId}`);
    expect(rc.status).toBe(200);
    expect(rc.json.stacks[0].stack).toBe('axtree');
    // a core preset still goes to receipts.json
    const g = await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1' });
    await settle(g.json.receiptId);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'receipts.json'), 'utf8')).runs).toHaveLength(1);
  });
  test('the AX baseline is limited to the six-verb scenarios', async () => {
    const r = await call('POST', '/api/runs', { stackId: 'axtree', scenarioId: 's3' });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('unsupported-scenario');
  });
  test('model defaults to the configured default', async () => {
    const r = await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1' });
    await settle(r.json.receiptId);
    expect(runnerCalls[0].model).toBe(config.defaultModel);
  });
  test('GET /api/receipts is 202 while running and 404 for unknown ids', async () => {
    let release;
    runnerImpl = () => new Promise(res => { release = () => res({ ok: false, error: 'stopped' }); });
    const r = await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1' });
    const mid = await call('GET', `/api/receipts/${r.json.receiptId}`);
    expect(mid.status).toBe(202);
    release();
    await settle(r.json.receiptId);
    expect((await call('GET', '/api/receipts/does-not-exist')).status).toBe(404);
  });
  test('a failed run fails only itself, with a reason; the next run still works', async () => {
    runnerImpl = async () => ({ ok: false, error: 'connect failed: ECONNREFUSED' });
    const a = await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1' });
    const st = await settle(a.json.receiptId);
    expect(st.status).toBe('failed');
    expect(st.error).toMatch(/ECONNREFUSED/);
    const rc = await call('GET', `/api/receipts/${a.json.receiptId}`);
    expect(rc.status).toBe(422);
    runnerImpl = async () => { throw new Error('runner exploded'); };
    const b = await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1' });
    expect((await settle(b.json.receiptId)).error).toMatch(/runner exploded/);
    runnerImpl = async ({ stackId, scenarioId, model, receiptId }) =>
      ({ ok: true, receipt: computeReceiptFor([{ runId: receiptId, scenarioId, model, stack: stackId, tokensTotal: 9, success: true, latencyMs: 1 }], config) });
    const c = await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1' });
    expect((await settle(c.json.receiptId)).status).toBe('done');
  });
  test('input checks: unknown stack, scenario, model, and verb-unsupported scenarios', async () => {
    await call('POST', '/api/stacks', body());
    expect((await call('POST', '/api/runs', { stackId: 'ghost', scenarioId: 's1' })).status).toBe(404);
    expect((await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's1', model: 'nope' })).status).toBe(400);
    expect((await call('POST', '/api/runs', { stackId: 'glazyr', scenarioId: 's9' })).status).toBe(400);
    const r = await call('POST', '/api/runs', { stackId: 'proof-stack', scenarioId: 's3' });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('unsupported-scenario');
    expect(runnerCalls).toHaveLength(0);
  });
  test('runs are recorded in receipts.json only; runs in flight at a restart are marked failed', async () => {
    await new Promise(r => server.close(r));
    await boot({}, { version: 1, runs: [{ receiptId: 'old', stackId: 'glazyr', scenarioId: 's1', status: 'running' }] });
    const st = await call('GET', '/api/runs/old');
    expect(st.json.status).toBe('failed');
    expect(st.json.error).toMatch(/restarted/);
  });
});
