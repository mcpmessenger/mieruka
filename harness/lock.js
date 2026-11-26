/**
 * lock.js — machine-wide single-run lock.
 *
 * Every benchmark run on this machine drives the same Glazyr browser (Glazyr's
 * resident bridge owns one browser for all sessions). Two runs at once, from
 * any checkout, would drive the same page and corrupt each other. So the lock
 * lives in one machine-wide place, not inside a checkout:
 *   MIERUKA_LOCK_FILE, or <os tmpdir>/mieruka-run.lock
 *
 * The lock file holds the owner's PID. A lock whose owner is no longer
 * running is stale and is taken over.
 *
 * Users: harness/index.js (every run, incl. dashboard runs and the Kiro hook),
 * the live smoke tests, and the soak loop (which only checks it).
 */

import { readFileSync, writeFileSync, unlinkSync } from 'fs';
import os from 'os';
import path from 'path';

export const LOCK_FILE = process.env.MIERUKA_LOCK_FILE ?? path.join(os.tmpdir(), 'mieruka-run.lock');

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** PID of a live process holding the lock, or null if free or stale. */
export function lockHolder() {
  try {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8'));
    return alive(pid) && pid !== process.pid ? pid : null;
  } catch { return null; }
}

/**
 * Try to take the lock for this process.
 * @returns {{ acquired: true } | { acquired: false, holder: number }}
 */
export function tryAcquireLock() {
  try {
    writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' });
  } catch {
    const holder = lockHolder();
    if (holder) return { acquired: false, holder };
    writeFileSync(LOCK_FILE, String(process.pid));   // stale: take it over
  }
  process.on('exit', releaseLock);
  return { acquired: true };
}

/** Release the lock if this process holds it. */
export function releaseLock() {
  try { if (readFileSync(LOCK_FILE, 'utf8') === String(process.pid)) unlinkSync(LOCK_FILE); } catch { /* already gone */ }
}
