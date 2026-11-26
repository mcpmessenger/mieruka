/**
 * glazyr-process.js — inspect and kill Glazyr processes inside WSL, for S3's
 * Session Stitch (kill the agent's MCP server mid-task, then restart it).
 *
 * Glazyr's process layout (observed with ps in the glazyr-internal distro):
 *   - launcher.js       one per MCP connection, started by wsl.exe. This is
 *                       the agent-side MCP server process that S3 kills.
 *   - glazyr_mcp.py --resident   long-lived bridge that owns the browser.
 *   - headless_shell --glazyr-producer   the persistent browser.
 * Killing the launcher does not touch the bridge or the browser; whether the
 * page and form state survive is exactly what S3 measures.
 */

import { execFileSync } from 'child_process';

const DISTRO = ['-d', 'glazyr-internal', '-u', 'root', '--'];

function wsl(args) {
  return execFileSync('wsl.exe', [...DISTRO, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function ps() {
  return wsl(['ps', '-eo', 'pid=,etimes=,args='])
    .split('\n')
    .map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, etimes, args]) => ({ pid: Number(pid), etimes: Number(etimes), args }));
}

/** PIDs of all running Glazyr launcher processes. */
export function launcherPids() {
  return ps().filter(p => /launcher\.js/.test(p.args)).map(p => p.pid);
}

/** PIDs of the resident bridge(s) and the producer browser. */
export function residentPids() {
  const all = ps();
  return {
    bridges: all.filter(p => /glazyr_mcp\.py --resident/.test(p.args)).map(p => p.pid),
    browser: all.filter(p => /headless_shell .*--glazyr-producer/.test(p.args)).map(p => p.pid),
  };
}

/** SIGKILL one process and confirm it is gone. */
export function killPid(pid) {
  try { wsl(['kill', '-9', String(pid)]); } catch { /* reported by the check below */ }
  for (let i = 0; i < 20; i++) {
    if (!launcherPids().includes(pid) && !ps().some(p => p.pid === pid)) return { pid, signal: 'SIGKILL', dead: true };
    execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']);
  }
  return { pid, signal: 'SIGKILL', dead: false };
}
