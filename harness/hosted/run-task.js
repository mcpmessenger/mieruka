/**
 * run-task.js — one visitor task on one built-in stack, on the runner box (as the runner user).
 *
 *   node harness/hosted/run-task.js <job.json> <out.json>     (the model API key arrives on stdin)
 *
 * job.json: { jobId, stack: "playwright"|"glazyr"|"axtree", url, goal, expected: { text?, url? },
 *             provider, model, caps: { tokens, wallClockMs, maxTurns } }   (no key)
 * The key is read from stdin into memory, used for the model calls, and never written anywhere:
 * every string this process writes passes through redact().
 */
import fs from 'fs';
import { createCounter, freeEncoder } from '../counter.js';
import { getPresets } from '../registry/presets.js';
import { connectStack } from '../registry/connect.js';
import { createVerbSession } from '../registry/verbs.js';
import { runTaskAgent, MAX_RESULT_CHARS } from './agent.js';
import { verifyEndState } from './verify-task.js';
import { redact } from './providers.js';

export const TASK_STACKS = ['playwright', 'glazyr', 'axtree'];

/** A counter the session records into, switchable to a second counter for the verification read. */
export function switchableCounter(main) {
  let target = main;
  return {
    recordMcp: (...a) => target.recordMcp(...a),
    recordCdp: (...a) => target.recordCdp(...a),
    getActions: () => target.getActions(),
    getTotals: () => target.getTotals(),
    use(c) { target = c; },
  };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8').trim();
}

export async function runTask(job, apiKey) {
  const startedMs = Date.now();
  const served = createCounter({ cap: job.caps.tokens * 2 });   // hard backstop; the agent stops at caps.tokens first
  const verification = createCounter({ cap: null });
  const sw = switchableCounter(served);
  let agent = null, finalRead = '', setupError = null;

  const drive = async session => {
    agent = await runTaskAgent({ session, counter: sw, provider: job.provider, model: job.model, apiKey, goal: job.goal, startUrl: job.url, caps: job.caps });
    sw.use(verification);                                        // the verifier's own read is not the run's tokens
    try { finalRead = await session.read(); } catch (e) { finalRead = ''; agent.verifyReadError = e.message; }
    sw.use(served);
  };

  try {
    if (!TASK_STACKS.includes(job.stack)) throw new Error(`stack ${job.stack} is not available for tasks (available: ${TASK_STACKS.join(', ')})`);
    if (job.stack === 'axtree') {
      const { runAxtreeSession } = await import('../adapters/axtree.js');
      await runAxtreeSession({ counter: sw, run: drive });
    } else {
      const stack = getPresets().find(p => p.id === job.stack);
      const client = await connectStack(stack, { connectTimeoutMs: 120_000, callTimeoutMs: 120_000 });
      try { await drive(createVerbSession({ stack, client, counter: sw })); } finally { await client.close().catch(() => {}); }
    }
  } catch (e) { setupError = e.message; }

  const verdict = finalRead ? verifyEndState({ finalRead, expected: job.expected }) : { verdict: 'FAIL', reason: setupError ? `the run did not complete: ${setupError}` : 'the final page could not be read', evidence: { finalUrl: null, checks: [] } };
  const stoppedBy = agent?.stoppedBy ?? null;
  const { tokensIn, tokensOut, tokensTotal } = served.getTotals();
  const result = {
    runId: job.jobId, scenarioId: 'task', stack: job.stack, model: job.model,
    tokensIn, tokensOut, tokensTotal, actions: served.getActions(),
    success: verdict.verdict === 'PASS' && !stoppedBy && !setupError && !agent?.error,
    latencyMs: Date.now() - startedMs,
  };
  const out = {
    result,
    task: { url: job.url, goal: job.goal, expected: job.expected },
    agent: { provider: job.provider, model: job.model, turns: agent?.turns ?? 0, modelUsage: agent?.modelUsage ?? { input: 0, output: 0 }, claim: agent?.agentClaim ?? null, steps: agent?.steps ?? [], error: agent?.error ?? setupError ?? null, resultCharLimit: MAX_RESULT_CHARS },
    verifier: { ...verdict, method: 'deterministic comparison of a fresh read of the final page (taken by the harness, not the agent) with the expected end-state', verificationReadTokens: verification.getTotals().tokensTotal },
    stoppedBy,
  };
  return JSON.parse(redact(JSON.stringify(out), apiKey));
}

if (process.argv[1] && process.argv[1].endsWith('run-task.js')) {
  const [jobFile, outFile] = process.argv.slice(2);
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  const key = await readStdin();
  let out;
  try { out = await runTask(job, key); }
  catch (e) { out = { error: redact(e.message, key) }; }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  freeEncoder();
  process.exit(0);
}
