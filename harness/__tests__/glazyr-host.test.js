/**
 * glazyr-host.test.js — the Glazyr launch path is chosen by MIERUKA_GLAZYR_MODE.
 * The default (WSL) path must be byte-identical to the command the Kiroween fixture was measured with.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { glazyrHost, glazyrLaunch, PINNED_INSTALL, PINNED_HOME } from '../adapters/glazyr-host.js';
import { getPresets } from '../registry/presets.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// The command harness/adapters/glazyr.js used before the native path existed (commit 1a7c9d3 and earlier).
const FIXTURE_COMMAND = 'wsl.exe';
const FIXTURE_ARGS = ['-d', 'glazyr-internal', '-u', 'root', '--', 'env', 'GLAZYR_HOME=/root/mieruka-glazyr-home', 'node', '/root/mieruka-glazyr-install/node_modules/@glazyr/mcp/launcher.js'];

describe('default (WSL) path: unchanged', () => {
  test('no variable set: the exact pre-change command and arguments', () => {
    const l = glazyrLaunch({});
    expect(l.mode).toBe('wsl');
    expect(l.command).toBe(FIXTURE_COMMAND);
    expect(l.args).toEqual(FIXTURE_ARGS);
  });
  test('MIERUKA_GLAZYR_MODE=wsl is the same as unset', () => {
    expect(glazyrLaunch({ MIERUKA_GLAZYR_MODE: 'wsl' })).toEqual(glazyrLaunch({}));
  });
  test('the WSL path ignores the native install variables', () => {
    expect(glazyrLaunch({ MIERUKA_GLAZYR_INSTALL: '/x', MIERUKA_GLAZYR_HOME: '/y' }).args).toEqual(FIXTURE_ARGS);
  });
  test('the pinned 0.3.3 locations are unchanged', () => {
    expect([PINNED_INSTALL, PINNED_HOME]).toEqual(['/root/mieruka-glazyr-install', '/root/mieruka-glazyr-home']);
  });
  test('the Glazyr preset (default env) still equals the committed stacks.json entry', () => {
    const committed = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'app', 'state', 'stacks.json'), 'utf8')).stacks.find(s => s.id === 'glazyr');
    const preset = getPresets().find(s => s.id === 'glazyr');
    if (process.env.MIERUKA_GLAZYR_MODE === 'native') return;   // the committed file records the default path
    expect([preset.command, preset.args]).toEqual([committed.command, committed.args]);
    expect(preset.args).toEqual(FIXTURE_ARGS);
  });
});

describe('native (Linux host) path', () => {
  const env = { MIERUKA_GLAZYR_MODE: 'native', MIERUKA_GLAZYR_INSTALL: '/opt/mieruka/glazyr', MIERUKA_GLAZYR_HOME: '/var/lib/mieruka/glazyr-home' };
  test('runs launcher.js directly under this node, with GLAZYR_HOME set, and no wsl.exe', () => {
    const l = glazyrLaunch(env);
    expect(l.mode).toBe('native');
    expect(l.command).toBe('env');
    expect(l.args).toEqual(['GLAZYR_HOME=/var/lib/mieruka/glazyr-home', process.execPath, '/opt/mieruka/glazyr/node_modules/@glazyr/mcp/launcher.js']);
    expect(JSON.stringify(l)).not.toMatch(/wsl/);
  });
  test('missing install or home is refused with the variable names', () => {
    expect(() => glazyrHost({ MIERUKA_GLAZYR_MODE: 'native', MIERUKA_GLAZYR_HOME: '/h' })).toThrow(/MIERUKA_GLAZYR_INSTALL and MIERUKA_GLAZYR_HOME/);
    expect(() => glazyrHost({ MIERUKA_GLAZYR_MODE: 'native', MIERUKA_GLAZYR_INSTALL: '/i' })).toThrow(/MIERUKA_GLAZYR_INSTALL and MIERUKA_GLAZYR_HOME/);
  });
  test('an unknown mode is refused, not silently treated as the default', () => {
    expect(() => glazyrHost({ MIERUKA_GLAZYR_MODE: 'docker' })).toThrow(/must be "wsl" or "native"/);
  });
});

describe('the adapters go through glazyr-host', () => {
  test('glazyr.js and glazyr-process.js no longer hard-code wsl.exe', () => {
    for (const f of ['glazyr.js', 'glazyr-process.js']) {
      const src = fs.readFileSync(path.join(HERE, '..', 'adapters', f), 'utf8');
      expect(src).not.toMatch(/'wsl\.exe'/);
    }
    expect(fs.readFileSync(path.join(HERE, '..', 'adapters', 'glazyr.js'), 'utf8')).toMatch(/glazyrLaunch\(\)/);
  });
});
