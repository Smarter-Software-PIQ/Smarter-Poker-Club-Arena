import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MaintenanceBreak } from '../../server/src/maintenance/MaintenanceBreak';
import { classifyChangedPaths } from '../../scripts/ci/classify-ci-changes.mjs';

// 2026-12-13 22:00 Chicago: the break announcement tried the global writer
// lane 18 times in 90 s without queueing and lost every time to overlapping
// shared entries, so the cutover never ran. The admission now waits up to
// 250 ms in the lock queue, which makes new entries wait behind it.
const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const migration =
  'supabase/migrations/20261214045424_maintenance_admission_waits_briefly_instead_of_starving.sql';
const qualify = 'scripts/ci/fixtures/launch-reset/maintenance-admission-bounded-wait/qualify.py';

describe('maintenance admission waits briefly instead of starving', () => {
  const sql = read(migration);

  it('tries first, then waits in the queue for at most 250 ms', () => {
    const body = sql.slice(sql.indexOf('AS $function$'));
    const tryAt = body.indexOf('pg_try_advisory_xact_lock(530090,1) THEN RETURN');
    const capAt = body.indexOf(
      "set_config('lock_timeout',least(250,v_remaining_ms)::text||'ms',true)"
    );
    const waitAt = body.indexOf('pg_advisory_xact_lock(530090,1);');
    expect(tryAt).toBeGreaterThan(0);
    expect(capAt).toBeGreaterThan(tryAt);
    expect(waitAt).toBeGreaterThan(capAt);
    expect(body).not.toMatch(/pg_sleep|LOOP/i);
  });

  it('keeps the refusal message the engine already retries', () => {
    const message = 'maintenance writer lane lock_not_available';
    expect(sql).toContain("RAISE EXCEPTION '" + message + "' USING ERRCODE='55P03'");
    expect(MaintenanceBreak.isRetryablePersistenceError(new Error(message))).toBe(true);
  });

  it('keeps the 32 s budget, reentrancy, retention reservation and private grant', () => {
    expect(sql).toContain("SET lock_timeout TO '32s'");
    expect(sql).toContain("interval '32 seconds'");
    expect(sql).toContain('PERFORM smarter_private.certification_retention_admission();');
    expect(sql).toContain("mode='ExclusiveLock' AND granted) THEN RETURN; END IF;");
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.maintenance_write_admission() FROM PUBLIC,anon,authenticated,service_role;'
    );
    expect(sql).toMatch(/-- @live-proof: .*md5\(pg_get_functiondef\(p\.oid\)\)='[0-9a-f]{32}'/);
    expect(sql).toContain("'ba625775863dfd24847449c2bdeddf1b'");
  });

  it('runs its real PG17 qualification in the required installer step', () => {
    const driver = read('scripts/ci/test_launch_reset_installer.py');
    expect(driver.match(/maintenance-admission-bounded-wait\/qualify\.py/g)).toHaveLength(1);
    const child = driver.slice(driver.indexOf('maintenance-admission-bounded-wait/qualify.py'));
    expect(child).toMatch(/check=True,\s*timeout=120/);
    expect(child).toContain(migration);
    for (const path of [migration, qualify]) {
      expect(classifyChangedPaths([path])).toMatchObject({ server: true, tests: true });
    }
    const cases = read(qualify);
    for (const name of [
      'october_pure_try_refuses_an_occupied_lane',
      'overlapping_entries_drain_and_admission_succeeds_then_entry_proceeds',
      'held_entry_refuses_within_bound_and_waiting_continuation_still_enters',
    ]) {
      expect(cases).toContain(name);
    }
  });
});
