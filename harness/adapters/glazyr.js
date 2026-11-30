/**
 * glazyr.js — Glazyr MCP adapter.
 *
 * Connects to the pinned @glazyr/mcp@0.3.3 install (/root/mieruka-glazyr-install,
 * GLAZYR_HOME=/root/mieruka-glazyr-home) via the WSL launcher defined in
 * .kiro/settings/mcp.json. Glazyr is consumed as-is; no modifications.
 * Every result records which bridge served it (_glazyrDiag.servedBy.version).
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

import { execFileSync } from 'child_process';
import { createMcpClient } from './mcp-client.js';
import { createCounter } from '../counter.js';
import { launcherPids, residentPids, killPid } from './glazyr-process.js';

// WSL launcher config — mirrors .kiro/settings/mcp.json: the PINNED 0.3.3
// install with its own GLAZYR_HOME, so its resident bridge is the 0.3.3 one.
// (The default install at /root/.glazyr is 0.3.4; resume-01 uses that one on
// purpose, through its own config in harness/resume-01/task.mjs.)
export const PINNED_INSTALL = '/root/mieruka-glazyr-install';
export const PINNED_HOME    = '/root/mieruka-glazyr-home';
const GLAZYR_COMMAND = 'wsl.exe';
const GLAZYR_ARGS    = [
  '-d', 'glazyr-internal',
  '-u', 'root',
  '--',
  'env', `GLAZYR_HOME=${PINNED_HOME}`,
  'node', `${PINNED_INSTALL}/node_modules/@glazyr/mcp/launcher.js`,
];

/**
 * Which bridge actually served this session, from glazyr_status's bridge pid:
 * its command line, install directory and that install's package.json version.
 * (The launcher is only a client; the resident bridge decides the version.)
 */
function servedBy(statusText, toolNames) {
  const pid = Number((String(statusText).match(/bridge_mode: resident \(pid (\d+)/) || [])[1]) || null;
  const out = { bridgePid: pid, toolCount: toolNames.length, hasTrace: toolNames.includes('glazyr_trace') };
  if (!pid) return out;
  try {
    const wsl = a => execFileSync('wsl.exe', ['-d', 'glazyr-internal', '-u', 'root', '--', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    out.bridgeCmd = wsl(['ps', '-o', 'args=', '-p', String(pid)]);
    out.installDir = (out.bridgeCmd.match(/(\/\S+\/node_modules\/@glazyr\/mcp)\/bridge\//) || [])[1] ?? null;
    if (out.installDir) out.version = JSON.parse(wsl(['cat', `${out.installDir}/package.json`])).version;
  } catch (e) { out.error = e.message; }
  return out;
}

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
    diag.servedBy = servedBy(diag.status, (await client.listTools().catch(() => [])).map(t => t.name));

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
