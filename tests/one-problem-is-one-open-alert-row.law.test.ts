/**
 * LAW: ONE CONTINUING PROBLEM IS ONE OPEN ALERT ROW (2026-12-25).
 *
 * One refused key stood as 15 firing rows and one refused token as 12, because
 * each producer put the day in its event key. A producer that keeps saying the
 * same thing names the problem in payload.problem_key instead; the store keeps
 * one open row for it (20261225162754). Behaviour is proven on PostgreSQL by
 * scripts/ci/test-one-open-alert-row.py; this law keeps the day out of the
 * producers this repository owns, and keeps the claim step where agents read it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const OPS = 'operations/ops-mac';

/** Lines that record a firing alert under a daily key and name no problem. */
export function dailyFiringKeys(script: string): string[] {
  const daily = new Set(
    [...script.matchAll(/^\s*(\w+)=.*date (?:-u )?\+%Y-?%m-?%d/gm)].map((m) => m[1])
  );
  return script.split('\n').filter((line) => {
    if (!/firing/.test(line) || !/record_(operational_)?alert/.test(line)) return false;
    const usesDay = [...daily].some((name) => new RegExp(`\\$\\{?${name}\\b`).test(line));
    return usesDay;
  });
}

describe('one continuing problem is one open alert row', () => {
  it('catches the two producers as they were', () => {
    const heartbeat = [
      'CD=$(TZ=America/Chicago date +%Y%m%d); CM=x',
      `echo "SELECT public.fn_record_operational_alert('host-heartbeat', :'k', 'X', 'firing', 'warning', 1);" | db.sh -v "k=$CK:$CD"`,
    ].join('\n');
    const guard =
      'day=$(date +%Y-%m-%d)\nrecord_alert firing warning "pack-backlog:$repo:$day" "X"';
    expect(dailyFiringKeys(heartbeat)).toHaveLength(1);
    expect(dailyFiringKeys(guard)).toHaveLength(1);
  });

  it('no Mac producer puts the day in a firing key', () => {
    for (const f of readdirSync(join(ROOT, OPS)).filter((n) => n.endsWith('.sh')))
      expect(dailyFiringKeys(read(`${OPS}/${f}`)), f).toEqual([]);
  });

  it('each repeating Mac alert names its problem', () => {
    const heartbeat = read(`${OPS}/heartbeat.sh`);
    for (const name of [
      'HostEnvCredentialRejected',
      'HostVolumeNotMounted',
      'InstallQueueServiceDown',
    ]) {
      const line = heartbeat.split('\n').find((l) => l.includes(`'${name}', 'firing'`));
      expect(line, name).toContain("'problem_key',:'p'");
    }
    expect(read(`${OPS}/git-maintenance-guard.sh`)).toContain('"problem_key":"pack-backlog:%s"');
  });

  it('the claim step is in the instructions every session reads', () => {
    const agents = read('AGENTS.md');
    expect(agents).toContain('smarter_private.fn_claim_incident_key(');
    expect(agents).toContain('smarter_private.fn_release_incident_key(');
    expect(agents).toContain('`Incident: <key>`');
  });
});
