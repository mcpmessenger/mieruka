/**
 * box-units.test.js — the runner box's systemd units. The first box never ran its supervisor: the unit
 * was ordered after cloud-final.service (an ordering cycle with multi-user.target, so systemd dropped the
 * job) and SuccessAction/FailureAction sat in [Service], where systemd ignores them.
 */
import fs from 'fs';

const read = f => fs.readFileSync(new URL(`../infra/box/${f}`, import.meta.url), 'utf8');
function sections(text) {
  const out = {}; let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const s = line.match(/^\[(.+)\]$/);
    if (s) { cur = s[1]; out[cur] ??= {}; continue; }
    const [k, ...v] = line.split('=');
    (out[cur][k] ??= []).push(v.join('='));
  }
  return out;
}

describe('mieruka-runner.service', () => {
  const u = sections(read('mieruka-runner.service'));
  test('powers the box off on success and on failure, from the [Unit] section', () => {
    expect(u.Unit.SuccessAction).toEqual(['poweroff']);
    expect(u.Unit.FailureAction).toEqual(['poweroff']);
    expect(u.Service.SuccessAction).toBeUndefined();
    expect(u.Service.FailureAction).toBeUndefined();
  });
  test('is wanted by multi-user.target and is not ordered after anything that runs after it', () => {
    expect(u.Install.WantedBy).toEqual(['multi-user.target']);
    const after = u.Unit.After.join(' ').split(/\s+/);
    for (const late of ['cloud-final.service', 'multi-user.target', 'graphical.target']) expect(after).not.toContain(late);
    expect(after).toContain('cloud-init.service');     // the stage that writes /etc/mieruka/box.json
  });
  test('runs the supervisor once', () => {
    expect(u.Service.Type).toEqual(['oneshot']);
    expect(u.Service.ExecStart).toEqual(['/usr/local/bin/node /opt/mieruka/box/supervisor.mjs']);
  });
});

describe('hard stop', () => {
  test('a timer 30 minutes after boot forces power off (the backstop for every per-run cap)', () => {
    const t = sections(read('mieruka-hardstop.timer'));
    expect(t.Timer.OnBootSec).toEqual(['30min']);
    expect(t.Install.WantedBy).toEqual(['timers.target']);
    expect(sections(read('mieruka-hardstop.service')).Service.ExecStart).toEqual(['/usr/bin/systemctl poweroff --force']);
  });
});
