import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE BBJ METER READS ONLY THE POOLS THAT CAN HAVE MOVED (2026-12-05).
 *
 * rake-bbj-invariant-audit-hourly re-read all 4,536 active BBJ pools every
 * hour (43 s a run) and wrote 4,531 snapshot rows an hour, when 37 pools had
 * any leg in a day and 1 had a bank that differed from its last reading.
 * 20261205185931 skips a pool only when a new reading would repeat the last:
 * same banks, no bbj leg since six hours before the reading, no bbj write
 * failure after it, under a day old on the current basis. Everything the
 * meter decides (growth test, kill switch, incident, detector run) is
 * unchanged. The native proof replays one history into the production
 * predecessor and the new meter and requires identical verdicts.
 */
const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const SQL = read('supabase/migrations/20261205185931_the_bbj_meter_reads_only_pools_that_moved.sql');
const LIVE = read('scripts/ci/fixtures/bbj-meter-reads-only-what-moved/fn_bbj_reconcile_all.live-20261205.sql');
const body = (s: string) => s.slice(s.indexOf('AS $function$') + 'AS $function$'.length, s.lastIndexOf('$function$'));

describe('the BBJ meter reads only pools that moved', () => {
  it('the predecessor fixture is the production body (md5 of prosrc, 2026-12-05)', () => {
    expect(createHash('md5').update(body(LIVE)).digest('hex')).toBe('e825f385f66b9916a437d811d08797c1');
  });

  it('skips a pool only when a new reading would repeat its last one', () => {
    expect(SQL).toMatch(/WHERE NOT last\.is_baseline/);
    expect(SQL).toMatch(/AND last\.basis_version = 'cumulative-since-open-v1'/);
    expect(SQL).toMatch(/AND last\.taken_at > clock_timestamp\(\) - interval '24 hours'/);
    expect(SQL).toMatch(/AND \(v_last_fail IS NULL OR v_last_fail <= last\.taken_at\)/);
    expect(SQL).toMatch(/IS NOT DISTINCT FROM \(last\.main, last\.backup, last\.promo\)/);
    expect(SQL.match(/l\.created_at > last\.taken_at - interval '6 hours'/g)).toHaveLength(3);
    expect(SQL).toMatch(/WHERE l\.from_entity_id = p\.id AND l\.from_type = 'bbj_pool'/);
  });

  it('keeps everything the meter decides', () => {
    for (const line of [
      "PERFORM public.fn_bbj_open_pool_baseline(p.id);",
      's := public.fn_bbj_reconcile(p.id);',
      "PERFORM public.fn_ca_kill_switch_trip('fn_bbj_reconcile', v_two,",
      'PERFORM public.fn_ca_raise_drift_incident(',
      "INSERT INTO public.ca_detector_runs (detector, detail)",
      "v_comparable := (prev.id IS NOT NULL AND NOT prev.is_baseline",
      'OR s.write_failures > 0 THEN',
    ]) {
      expect(LIVE).toContain(line);
      expect(SQL).toContain(line);
    }
  });

  it('restates owner and grants in one transaction', () => {
    expect(SQL.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(SQL.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(SQL).toContain('ALTER FUNCTION public.fn_bbj_reconcile_all() OWNER TO postgres;');
    expect(SQL).toContain('REVOKE ALL ON FUNCTION public.fn_bbj_reconcile_all() FROM PUBLIC, anon, authenticated;');
    expect(SQL).toContain('GRANT EXECUTE ON FUNCTION public.fn_bbj_reconcile_all() TO service_role;');
  });

  it('CI runs the native proof', () => {
    expect(read('.github/workflows/ci.yml')).toContain('python3 -B scripts/ci/test-bbj-meter-reads-only-what-moved.py');
  });
});
