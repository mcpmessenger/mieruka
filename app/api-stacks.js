/**
 * api-stacks.js — bring-your-own-stack endpoints.
 *
 *   POST   /api/stacks          register + validate a stack
 *   GET    /api/stacks          presets first, then user stacks
 *   DELETE /api/stacks/:id      user stacks only
 *   POST   /api/runs            { stackId, scenarioId, model } -> 202 { receiptId }
 *   GET    /api/runs/:id        status (carries the failure reason)
 *   GET    /api/runs            recent registry runs
 *   GET    /api/receipts/:id    the receipt, in the existing receipt shape
 *
 * Registry runs are stored in app/state/receipts.json, never in runs.json, so the
 * built-in History and totals are untouched. Each run is a child process
 * (harness/registry-run.js) with a wall-clock kill.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';
import { loadConfig } from '../harness/reporter.js';
import { STACKS_FILE, loadStacks, loadUserStacks, saveUserStacks, shapeIssues, normalizeInput, StoreError, MAX_USER_STACKS } from '../harness/registry/store.js';
import { PRESET_IDS } from '../harness/registry/presets.js';
import { validateStack } from '../harness/registry/validate.js';
import { scenarioProblem } from '../harness/registry/scenarios.js';
import { chooseEngine } from '../harness/registry-run.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
export const RECEIPTS_FILE = path.join(HERE, 'state', 'receipts.json');
// Expansion baselines (stacks flagged `expansion`) keep their runs in their own file.
export const EXPANSION_FILE = path.join(HERE, 'state', 'expansion-runs.json');
const MAX_KEPT_RUNS = 200;
const KILL_GRACE_MS = 30_000;

const isLoopback = req => {
  const a = req.socket?.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
};

/** Default runner: node harness/registry-run.js in a child process, killed after the timeout. */
export function spawnRunner({ timeoutMs, stacksFile, waitLockMs }) {
  return ({ stackId, scenarioId, model, receiptId }) => new Promise(resolve => {
    const out = path.join(os.tmpdir(), `mieruka-run-${receiptId}.json`);
    const args = ['harness/registry-run.js', '--stack', stackId, '--scenario', scenarioId, '--model', model, '--receipt', receiptId, '--out', out, '--timeout-ms', String(timeoutMs), '--stacks-file', stacksFile];
    if (waitLockMs !== undefined) args.push('--wait-lock-ms', String(waitLockMs));
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', c => { if (stderr.length < 4000) stderr += c.toString(); });
    child.stdout.on('data', () => {});
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs + KILL_GRACE_MS + (waitLockMs ?? 120_000));
    child.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: `could not start the run: ${e.message}` }); });
    child.on('close', code => {
      clearTimeout(timer);
      let doc = null;
      try { doc = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* no output file */ }
      try { fs.unlinkSync(out); } catch { /* ignore */ }
      if (doc?.receipt) return resolve({ ok: true, receipt: doc.receipt, result: doc.results?.[0] ?? null });
      const reason = doc?.error ?? (killed ? `the run was killed after exceeding its time limit` : `the run exited with code ${code}${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`);
      resolve({ ok: false, error: reason });
    });
  });
}

export function mountStackApi(app, opts = {}) {
  const stacksFile = opts.stacksFile ?? STACKS_FILE;
  const receiptsFile = opts.receiptsFile ?? RECEIPTS_FILE;
  const expansionFile = opts.expansionFile ?? EXPANSION_FILE;
  const config = opts.config ?? loadConfig();
  const timeoutMs = Number(opts.timeoutMs ?? process.env.MIERUKA_RUN_TIMEOUT_MS ?? 300_000);
  const runner = opts.runner ?? spawnRunner({ timeoutMs, stacksFile });
  const validate = opts.validate ?? ((stack) => validateStack(stack, { connectOpts: opts.connectOpts, lookup: opts.lookup }));
  const stdioEnabled = () => (opts.allowStdio ?? process.env.MIERUKA_ALLOW_STDIO_STACKS === '1');
  const storeOpts = { file: stacksFile };

  // ── run stores: receipts.json (registry runs) and expansion-runs.json (expansion baselines) ──
  const readFileRuns = file => {
    if (!fs.existsSync(file)) return [];
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).runs ?? []; } catch { return []; }
  };
  const writeFileRuns = (file, runs) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, runs: runs.slice(-MAX_KEPT_RUNS) }, null, 2));
    fs.renameSync(tmp, file);
  };
  const readRuns = () => [...readFileRuns(receiptsFile), ...readFileRuns(expansionFile)]
    .sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')));
  const upsert = rec => {
    const file = rec.expansion === true ? expansionFile : receiptsFile;
    const runs = readFileRuns(file);
    const i = runs.findIndex(r => r.receiptId === rec.receiptId);
    if (i === -1) runs.push(rec); else runs[i] = rec;
    writeFileRuns(file, runs);
  };
  // A server restart abandons in-flight runs; say so instead of leaving them "running".
  for (const file of [receiptsFile, expansionFile]) {
    const runs = readFileRuns(file);
    let dirty = false;
    for (const r of runs) if (r.status === 'running') { r.status = 'failed'; r.error = 'the server restarted while this run was in progress'; r.finishedAt = new Date().toISOString(); dirty = true; }
    if (dirty) writeFileRuns(file, runs);
  }
  let queue = Promise.resolve();   // one registry run at a time in this process (the machine lock covers other processes)

  const bad = (res, status, error) => res.status(status).json({ error });

  // ── stacks ───────────────────────────────────────────────────────────────────
  app.get('/api/stacks', (_req, res) => {
    try { res.json({ stacks: loadStacks(storeOpts) }); } catch (e) { bad(res, 500, { code: 'store-error', message: e.message }); }
  });

  app.post('/api/stacks', async (req, res) => {
    const body = req.body;
    const allowStdio = stdioEnabled() && isLoopback(req);
    const issues = shapeIssues(body, { allowStdio });
    if (issues.length) return bad(res, 400, { code: issues[0].code, message: issues[0].message, issues });
    const stack = normalizeInput(body);
    let existing;
    try { existing = loadUserStacks(storeOpts); } catch (e) { return bad(res, 500, { code: 'store-error', message: e.message }); }
    if (existing.some(s => s.id === stack.id)) return bad(res, 409, { code: 'id-taken', message: `a stack with id "${stack.id}" already exists` });
    if (existing.length >= MAX_USER_STACKS) return bad(res, 409, { code: 'too-many-stacks', message: `at most ${MAX_USER_STACKS} user stacks` });
    const v = await validate(stack);
    if (!v.ok) return res.status(422).json({ error: v.error, warnings: v.warnings });
    stack.validation = { status: 'valid', checkedAt: new Date().toISOString(), toolCount: v.tools.length, warnings: v.warnings };
    try { saveUserStacks([...existing, stack], storeOpts); } catch (e) {
      return bad(res, e instanceof StoreError ? 400 : 500, { code: 'store-error', message: e.message });
    }
    res.status(201).json({ stack, validation: stack.validation });
  });

  app.delete('/api/stacks/:id', (req, res) => {
    const { id } = req.params;
    if (PRESET_IDS.includes(id)) return bad(res, 403, { code: 'preset', message: `"${id}" is a built-in preset and cannot be deleted` });
    const existing = loadUserStacks(storeOpts);
    if (!existing.some(s => s.id === id)) return bad(res, 404, { code: 'not-found', message: `no stack "${id}"` });
    saveUserStacks(existing.filter(s => s.id !== id), storeOpts);
    res.json({ deleted: id });
  });

  // ── runs ─────────────────────────────────────────────────────────────────────
  app.post('/api/runs', (req, res) => {
    const { stackId, scenarioId } = req.body ?? {};
    const model = req.body?.model ?? config.defaultModel;
    const stack = typeof stackId === 'string' ? loadStacks(storeOpts).find(s => s.id === stackId) : null;
    if (!stack) return bad(res, 404, { code: 'unknown-stack', message: `no stack "${stackId}"` });
    if (typeof model !== 'string' || !(model in config.modelRate)) return bad(res, 400, { code: 'unknown-model', message: `unknown model "${model}"` });
    const chosen = chooseEngine(stack, undefined);
    if (chosen.error) return bad(res, 400, { code: 'bad-engine', message: chosen.error });
    if (chosen.engine === 'verbs' || chosen.engine === 'adapter') {
      const why = scenarioProblem(scenarioId);
      if (why) return bad(res, 400, { code: 'unsupported-scenario', message: why });
    } else if (!['s1', 's2', 's3', 's4'].includes(scenarioId)) {
      return bad(res, 400, { code: 'unknown-scenario', message: `unknown scenario "${scenarioId}"` });
    }
    const receiptId = uuidv4();
    const rec = { receiptId, stackId, scenarioId, model, status: 'running', ...(stack.expansion ? { expansion: true } : {}), startedAt: new Date().toISOString(), finishedAt: null, error: null, receipt: null, result: null };
    upsert(rec);
    queue = queue.then(async () => {
      let out;
      try { out = await runner({ stackId, scenarioId, model, receiptId }); } catch (e) { out = { ok: false, error: e.message }; }
      const done = { ...rec, finishedAt: new Date().toISOString() };
      if (out.ok) {
        const { _scenarioContext, ...slim } = out.result ?? {};   // keep the trace, drop page text
        Object.assign(done, { status: 'done', receipt: out.receipt, result: out.result ? slim : null });
      }
      else Object.assign(done, { status: 'failed', error: out.error });
      upsert(done);
    }).catch(() => {});
    res.status(202).json({ receiptId, status: 'running' });
  });

  app.get('/api/runs', (_req, res) => {
    res.json({ runs: readRuns().slice().reverse().map(({ receipt, result, ...meta }) => ({ ...meta, success: receipt?.stacks?.[0]?.success ?? null, tokensTotal: receipt?.stacks?.[0]?.tokensTotal ?? null })) });
  });

  app.get('/api/runs/:id', (req, res) => {
    const r = readRuns().find(x => x.receiptId === req.params.id);
    if (!r) return bad(res, 404, { code: 'not-found', message: `no run "${req.params.id}"` });
    const { receipt, result, ...meta } = r;
    res.json(meta);
  });

  app.get('/api/receipts/:id', (req, res) => {
    const r = readRuns().find(x => x.receiptId === req.params.id);
    if (!r) return bad(res, 404, { code: 'not-found', message: `no receipt "${req.params.id}"` });
    if (r.status === 'running') return res.status(202).json({ receiptId: r.receiptId, status: 'running' });
    if (!r.receipt) return res.status(422).json({ error: { code: 'run-failed', message: r.error ?? 'the run produced no receipt' }, receiptId: r.receiptId, status: r.status });
    res.json(r.receipt);
  });

  return { readRuns };
}
