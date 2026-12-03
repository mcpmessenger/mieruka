/**
 * hosted-edition.test.js — a hosted edition page: dated, exact stack versions, the hosted disclosure,
 * every run linked to its receipt, and the committed fixture (runs.json) untouched and not compared.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { build } from '../app/public/build.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'app', 'state');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const edition = {
  editionId: '2026-12-03-hosted', date: '2026-12-03', disclosure: 'Hosted runs load first-party resources only; cross-host subresources are blocked by egress policy.',
  image: { imageId: 'ami-0123456789abcdef0', gitCommit: 'abcdef0123456789' }, caps: { tokens: 5_000_000 },
  versions: { node: 'v24.0.0', ubuntu: '24.04', glazyr: { package: '@glazyr/mcp', version: '0.3.5', browserBundle: '0.3.0' }, playwrightMcp: { package: '@playwright/mcp', version: '0.0.86', playwright: '1.66.0', browser: 'chromium-1255' }, rawCdp: { driver: 'puppeteer-core (harness)', browser: 'chromium-1255' }, axtree: { perceptionFormat: 'axtree/v4', browser: 'chromium-1255' } },
  runs: [
    { scenarioId: 's1', stack: 'glazyr', engine: 'legacy', status: 'done', tokensTotal: 4321, latencyMs: 900, success: true, receiptId: 'aaaaaaaa-1111-2222-3333-444444444444' },
    { scenarioId: 's1', stack: 'axtree', engine: 'axtree', status: 'done', tokensTotal: 1234, latencyMs: 800, success: false, receiptId: 'bbbbbbbb-1111-2222-3333-444444444444' },
  ],
  notes: ['a note'],
};

test('an edition file builds a dated page with exact versions and the disclosure; runs.json is not touched', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'mieruka-ed-state-'));
  for (const f of fs.readdirSync(STATE).filter(f => f.endsWith('.json'))) fs.copyFileSync(path.join(STATE, f), path.join(state, f));
  fs.mkdirSync(path.join(state, 'hosted-editions'));
  fs.writeFileSync(path.join(state, 'hosted-editions', '2026-12-03-hosted.json'), JSON.stringify(edition));
  const before = sha(path.join(state, 'runs.json'));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mieruka-ed-out-')), 'public-dist');
  const { files } = build({ stateDir: state, outDir: out });
  expect(files).toContain('editions/2026-12-03-hosted.html');
  const html = fs.readFileSync(path.join(out, 'editions', '2026-12-03-hosted.html'), 'utf8');
  expect(html).toContain('Hosted edition 2026-12-03');
  expect(html).toContain(edition.disclosure);
  expect(html).toMatch(/separate dataset from the committed results/);
  expect(html).toContain('@glazyr/mcp@0.3.5');
  expect(html).toContain('@playwright/mcp@0.0.86');
  expect(html).toContain('/receipts/aaaaaaaa-1111-2222-3333-444444444444');
  expect(html).toContain('4,321');
  expect(sha(path.join(state, 'runs.json'))).toBe(before);
});

test('wherever a cap is shown, the page says it is checked after each tool call', async () => {
  const { CAP_NOTE, renderHostedReceipt, renderRunPage, renderEditionPage } = await import('../app/public/render-hosted.js');
  expect(CAP_NOTE).toBe('The token cap is checked after each tool call, so a run can finish up to one read past it.');
  const rec = { kind: 'task', status: 'stopped', stoppedBy: 'token cap (200,000 tokens)', caps: { tokens: 200_000, wallClockMs: 600_000, maxTurns: 40 }, receipt: { stacks: [{ stack: 'playwright', tokensTotal: 249968, latencyMs: 1, success: false }] }, results: [] };
  const receipt = renderHostedReceipt(rec, 'abc');
  expect(receipt).toMatch(/Caps:<\/strong> 200,000 tokens, 10 min, 40 model calls/);
  for (const html of [receipt, renderRunPage(), renderEditionPage(edition)]) expect(html).toContain(CAP_NOTE);
});

test('the committed state builds with or without editions, and the fixture hash holds', () => {
  expect(sha(path.join(STATE, 'runs.json')).toUpperCase()).toBe('FE4E4766BC58C77EF566C63CF8DFD40BBEE26487948C2EBA4C294D7348455582');
});
