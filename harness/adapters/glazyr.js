/**
 * glazyr.js — Glazyr MCP adapter.
 *
 * Connects to @glazyr/mcp@0.3.3 via the WSL launcher defined in
 * .kiro/settings/mcp.json. Glazyr is consumed as-is; no modifications.
 *
 * Token counting: Glazyr embeds token counts in its response text as
 * "tokens_this_read=N". counter.js parses this as tokensOut; tokensIn
 * is counted via tiktoken on the tool name + serialised args.
 *
 * @param {object}  opts
 * @param {string}  opts.scenarioId   - e.g. "s1"
 * @param {function} opts.runScenario - async (callTool) => { answer, ... }
 *   The scenario function receives a wrapped callTool(name, args) that
 *   automatically records tokens and timing.
 * @returns {Promise<import('./types.js').AdapterResult>}
 */

import { createMcpClient } from './mcp-client.js';
import { createCounter } from '../counter.js';
import { launcherPids, residentPids, killPid } from './glazyr-process.js';

// WSL launcher config — mirrors .kiro/settings/mcp.json exactly.
const GLAZYR_COMMAND = 'wsl.exe';
const GLAZYR_ARGS    = [
  '-d', 'glazyr-internal',
  '-u', 'root',
  '--',
  'node', '/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js',
];

/**
 * @param {{ scenarioId: string, runScenario: function, trackProcess?: boolean, killAtEnd?: boolean }} opts
 *   trackProcess — record this session's launcher PID and the resident bridge/browser PIDs
 *   killAtEnd    — SIGKILL this session's launcher process after the scenario instead of
 *                  closing the connection (S3 Session Stitch). Implies trackProcess.
 * @returns {Promise<import('./types.js').AdapterResult>}
 */
export async function runGlazyr({ scenarioId, runScenario, trackProcess = false, killAtEnd = false }) {
  const counter = createCounter();
  const startMs = Date.now();
  const proc = (trackProcess || killAtEnd) ? {} : null;
  let diag = null;

  let client;
  try {
    const before = proc ? launcherPids() : null;
    client = await createMcpClient({ command: GLAZYR_COMMAND, args: GLAZYR_ARGS });
    if (proc) {
      // This session's launcher is the one that appeared while connecting.
      const started = launcherPids().filter(p => !before.includes(p));
      proc.launcherPid = started.length === 1 ? started[0] : null;
      proc.launcherCandidates = started;
      proc.residentAtStart = residentPids();
    }

    /**
     * Wrapped callTool that records tokens for every invocation.
     * Passed to the scenario so it never touches the counter directly.
     */
    async function callTool(name, args = {}) {
      const callStart = Date.now();
      const response  = await client.callTool(name, args);
      counter.recordMcp({ response, tool: name, argsStr: JSON.stringify(args), startMs: callStart });
      return response;
    }

    await runScenario(callTool);

    // Diagnostics, outside the token counter (nothing here is served to the
    // agent): Glazyr's own health view and the browser's page targets, so a
    // failed run records whether Glazyr's state and command channels agreed.
    diag = { status: await client.callTool('glazyr_status', {}).then(r => (r.content ?? []).map(c => c.text).join('\n')).catch(e => `status failed: ${e.message}`) };
    diag.pageTargets = await fetch(`${process.env.GLAZYR_CDP_URL ?? 'http://localhost:9224'}/json`)
      .then(r => r.json()).then(ts => ts.filter(t => t.type === 'page').map(t => t.url)).catch(e => `targets failed: ${e.message}`);

    if (killAtEnd) {
      if (proc.launcherPid) {
        proc.kill = killPid(proc.launcherPid);
      } else {
        // Never guess: another launcher (e.g. the IDE's own Glazyr connection) must not be killed.
        proc.kill = { dead: false, refused: `could not identify this session's launcher (new launcher PIDs: ${JSON.stringify(proc.launcherCandidates)})` };
      }
      proc.residentAfterKill = residentPids();
    }
  } finally {
    if (client) await client.close().catch(() => {});
  }

  const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
  const latencyMs = Date.now() - startMs;

  return {
    ...(proc ? { _process: proc } : {}),
    ...(diag ? { _glazyrDiag: diag } : {}),
    stack:      'glazyr',
    tokensIn,
    tokensOut,
    tokensTotal,
    actions:    counter.getActions(),
    success:    false,   // set by verifier.js
    latencyMs,
    scenarioId,
  };
}
