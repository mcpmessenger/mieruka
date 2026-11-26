/**
 * lock.test.js — the machine-wide single-run lock (uses a private lock file).
 */

import { spawn } from 'child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'fs';
import os from 'os';
import path from 'path';

const FILE = path.join(os.tmpdir(), `mieruka-lock-test-${process.pid}.lock`);
process.env.MIERUKA_LOCK_FILE = FILE;
const { tryAcquireLock, releaseLock, lockHolder, LOCK_FILE } = await import('../lock.js');

afterEach(() => { try { unlinkSync(FILE); } catch { /* none */ } });

test('uses MIERUKA_LOCK_FILE', () => {
  expect(LOCK_FILE).toBe(FILE);
});

test('acquires a free lock and releases it', () => {
  expect(tryAcquireLock()).toEqual({ acquired: true });
  expect(readFileSync(FILE, 'utf8')).toBe(String(process.pid));
  releaseLock();
  expect(existsSync(FILE)).toBe(false);
});

test('takes over a stale lock (owner no longer running)', () => {
  writeFileSync(FILE, '999999');   // no such process
  expect(lockHolder()).toBeNull();
  expect(tryAcquireLock().acquired).toBe(true);
  releaseLock();
});

test('refuses while another live process holds it', async () => {
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
  await new Promise(r => other.once('spawn', r));
  writeFileSync(FILE, String(other.pid));
  try {
    expect(tryAcquireLock()).toEqual({ acquired: false, holder: other.pid });
    expect(lockHolder()).toBe(other.pid);
  } finally {
    other.kill();
  }
});
