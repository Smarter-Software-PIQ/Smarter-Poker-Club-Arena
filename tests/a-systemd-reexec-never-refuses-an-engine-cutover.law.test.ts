/**
 * LAW (2026-12-10): a systemd re-exec never refuses an engine cutover.
 *
 * The 07:00 CST cycle on 2026-12-10 was refused at admission with
 * "foreign runtime ownership is unreadable". At 06:34:36 Ubuntu's
 * apt-daily-upgrade timer (06:00 plus up to 60 minutes of random delay) ran
 * unattended-upgrades, which re-executed systemd at 06:34:41. The release
 * transaction's refuse_foreign_floor_owner read the nine retained requests'
 * unit states at 06:34:42, systemctl answered nothing, and an empty state in
 * the "any" mode is unknown. Production was untouched and kept serving.
 *
 * install-engine-supervisor.sh pins the engine host's apt timers to 02:05 and
 * 02:15 Chicago, outside every release window, never randomized or caught up,
 * writing them only when their bytes differ. (The transaction script itself is
 * pinned by hash across the recovery readers and is unchanged.)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const install = read('server/scripts/install-engine-supervisor.sh');

function fn(source: string, name: string): string {
  const start = source.indexOf(`${name}() {`);
  expect(start, `${name} exists`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('\n}\n', start);
  return source.slice(start, end + 3);
}

describe('LAW: a systemd re-exec never refuses an engine cutover', () => {
  it('the engine host pins its apt timers outside every release window, written only when changed', () => {
    expect(install).toContain('install_apt_window_dropin apt-daily 02:05');
    expect(install).toContain('install_apt_window_dropin apt-daily-upgrade 02:15');
    const body = fn(install, 'install_apt_window_dropin');
    expect(body).toContain('RandomizedDelaySec=0');
    expect(body).toContain('Persistent=false');
    expect(body).toContain('OnCalendar=\nOnCalendar=*-*-* $at America/Chicago');
    // Unchanged bytes are never rewritten (a rewritten calendar fires at the next reload).
    expect(body.indexOf('= "$want" ]')).toBeLessThan(body.indexOf('mv -T'));
    // It runs before the installer's own daemon-reload.
    expect(install.indexOf('install_apt_window_dropin apt-daily-upgrade 02:15')).toBeLessThan(
      install.indexOf("systemctl daemon-reload || retry 'systemd daemon-reload failed'\n")
    );
  });
});
