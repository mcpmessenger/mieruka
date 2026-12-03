/**
 * glazyr-host.js — where the Glazyr stack runs, chosen by environment.
 *
 *   MIERUKA_GLAZYR_MODE unset or "wsl"  (default) Windows host: Glazyr runs inside the WSL distro
 *       glazyr-internal, reached with wsl.exe. This is the path the Kiroween fixture was measured
 *       on; its command and arguments are unchanged.
 *   MIERUKA_GLAZYR_MODE "native"        Linux host (the hosted runner box): Glazyr's launcher.js
 *       runs directly under node. Requires
 *         MIERUKA_GLAZYR_INSTALL  directory that holds node_modules/@glazyr/mcp
 *         MIERUKA_GLAZYR_HOME     Glazyr's home (venv, browser bundle, resident socket)
 *
 * Only the launch command and the process-inspection commands differ. The MCP tools, the token
 * counting and the scenarios are the same in both modes.
 */
import { execFileSync } from 'child_process';

export const WSL_DISTRO = 'glazyr-internal';
export const PINNED_INSTALL = '/root/mieruka-glazyr-install';
export const PINNED_HOME    = '/root/mieruka-glazyr-home';

/** @returns {{ mode: 'wsl'|'native', install: string, home: string }} */
export function glazyrHost(env = process.env) {
  const mode = env.MIERUKA_GLAZYR_MODE ?? 'wsl';
  if (mode === 'wsl') return { mode, install: PINNED_INSTALL, home: PINNED_HOME };
  if (mode !== 'native') throw new Error(`MIERUKA_GLAZYR_MODE must be "wsl" or "native", got ${JSON.stringify(mode)}`);
  const install = env.MIERUKA_GLAZYR_INSTALL, home = env.MIERUKA_GLAZYR_HOME;
  if (!install || !home) throw new Error('MIERUKA_GLAZYR_MODE=native needs MIERUKA_GLAZYR_INSTALL and MIERUKA_GLAZYR_HOME');
  return { mode, install, home };
}

/** The MCP server command for the Glazyr stack. */
export function glazyrLaunch(env = process.env) {
  const h = glazyrHost(env);
  const launcher = `${h.install}/node_modules/@glazyr/mcp/launcher.js`;
  if (h.mode === 'wsl') {
    return { ...h, command: 'wsl.exe', args: ['-d', WSL_DISTRO, '-u', 'root', '--', 'env', `GLAZYR_HOME=${h.home}`, 'node', launcher] };
  }
  return { ...h, command: 'env', args: [`GLAZYR_HOME=${h.home}`, process.execPath, launcher] };
}

/** Run a command where Glazyr runs (inside WSL, or directly on a Linux host). */
export function hostExec(args, env = process.env) {
  const h = glazyrHost(env);
  if (h.mode === 'wsl') return execFileSync('wsl.exe', ['-d', WSL_DISTRO, '-u', 'root', '--', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return execFileSync(args[0], args.slice(1), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}
