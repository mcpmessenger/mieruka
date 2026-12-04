/**
 * privacy.test.js — /privacy carries the owner's text word for word, every page links it in the footer,
 * and the run form says, under the key field, that the key is used in memory only.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { build, vercelConfig } from '../app/public/build.js';
import { renderHostedReceipt, renderHostedPending, renderHostedEnded, renderHostedIndex, renderHostedNotFound, renderEditionPage, renderRunPage } from '../app/public/render-hosted.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEXT = `Privacy Policy

No accounts. You do not sign up or log in to run a task.

Your API key is never saved. You enter your own Anthropic, OpenAI, or Google API key to pay for your run. It is held in memory only, used for that one run, and discarded when the run ends. It is never written to disk, a database, or a log, and it never appears on a receipt.

Receipts are public. Every run produces a public receipt showing the task address and goal you submitted, the stack used, the token counts, and the verdict. Do not put anything private in a task.

Rate limits. To enforce the daily run cap, your IP address is kept only as a salted hash. Your raw IP address is not stored.

No tracking. This site uses no cookies and no trackers. Your browser keeps your run form entries and your receipt links on your own machine so you don't lose them. Your API key is never stored there.

Questions: will@glazyr.com`;
const LINK = '<a href="/privacy">Privacy policy</a>';

let out, files;
beforeAll(() => {
  out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mieruka-privacy-')), 'public-dist');
  ({ files } = build({ stateDir: path.join(ROOT, 'app', 'state'), outDir: out }));
});

test('/privacy has the policy text word for word', () => {
  expect(files).toContain('privacy.html');
  const html = fs.readFileSync(path.join(out, 'privacy.html'), 'utf8');
  const main = html.slice(html.indexOf('<main>') + 6, html.indexOf('<footer'));
  const text = main.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&amp;/g, '&').split('\n').map(l => l.trim()).filter(Boolean).join('\n\n');
  expect(text).toBe(TEXT);
  expect(html).toContain('<a href="mailto:will@glazyr.com">will@glazyr.com</a>');
  expect(vercelConfig(files).overrides['privacy.html']).toEqual({ path: 'privacy', contentType: 'text/html; charset=utf-8' });
});

test('every built page links the privacy policy in its footer', () => {
  const pages = files.filter(f => f.endsWith('.html'));
  expect(pages.length).toBeGreaterThan(5);
  for (const f of pages) {
    const html = fs.readFileSync(path.join(out, f), 'utf8');
    const footer = html.slice(html.lastIndexOf('<footer'));
    expect([f, footer.includes(LINK)]).toEqual([f, true]);
  }
});

test('every hosted page (rendered on request) links it too', () => {
  const rec = { kind: 'task', status: 'done', receipt: { stacks: [{ stack: 'glazyr', tokensTotal: 1, latencyMs: 1, success: true }] }, results: [], verifier: { verdict: 'PASS', reason: 'ok', methodId: 'page-state/v2', evidence: { checks: [] } } };
  const pages = [renderHostedReceipt(rec, 'x1234567'), renderHostedPending({ status: 'queued' }, 'x1234567'), renderHostedEnded({ status: 'failed', error: 'e' }, 'x1234567'), renderHostedIndex([], []), renderHostedNotFound('x1234567'),
    renderEditionPage({ editionId: 'e', date: '2026-12-04', runs: [], versions: null })];
  for (const html of pages) expect(html.slice(html.lastIndexOf('<footer'))).toContain(LINK);
});

test('the run form says, directly under the key field, that the key is used in memory only', () => {
  const html = renderRunPage();
  const field = html.slice(html.indexOf('<input id="key"'), html.indexOf('</div>', html.indexOf('<input id="key"')));
  expect(field).toContain('Used in memory for this run only — never saved. See the <a href="/privacy">privacy policy</a>.');
});
