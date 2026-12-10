/**
 * LAW (2026-12-10): THE HORSE JOURNAL RETIREMENT PACE STAYS PUBLISHED, AND THE DIGEST SAYS SO.
 *
 * The cost and capacity review of 2026-12-08 found horseAdaptiveJournal.minRetirementPassGapMs absent from the live
 * runtime settings version: a version is a whole replacement, and a rollback (version 25 to 23) had already shown how
 * a key leaves without anyone choosing it. The pace was published (version 27, 30 minutes) on 2026-12-10. This law
 * keeps it from dropping out silently again:
 * 1. fn_ca_engine_runtime_settings_publish (and rollback, which publishes through it) pins the key: a version that
 *    leaves it out while the live one carries it is refused unless the note says "unpin <key>";
 * 2. every later migration that redefines the publish function keeps the key pinned;
 * 3. the daily digest's Cost Watch shows the live gap every day and marks it red below 30 minutes or when absent,
 *    and every later redefinition of fn_sp_digest_cost_watch keeps that row;
 * 4. the key the database pins is the key the engine reads, and the engine accepts 30 minutes.
 * Native proof: scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const MIGRATIONS = 'supabase/migrations';
const PIN = '20261210133715_runtime_settings_publish_keeps_the_retirement_pace_pinned.sql';
const WATCH = '20261210133823_the_cost_watch_carries_database_infrastructure_metrics.sql';
const THIRTY_MINUTES_MS = 1_800_000;

const key = (() => {
  const m = read('server/src/services/horseAdaptiveJournal/retirementPace.ts').match(
    /export const ADAPTIVE_RETIREMENT_PASS_GAP_SETTING = '([^']+)'/
  );
  if (!m) throw new Error('retirementPace.ts no longer names ADAPTIVE_RETIREMENT_PASS_GAP_SETTING');
  return m[1];
})();

const later = (file: string, pattern: RegExp) =>
  readdirSync(join(ROOT, MIGRATIONS))
    .filter((f) => f.endsWith('.sql') && f > file)
    .filter((f) => pattern.test(read(join(MIGRATIONS, f))));

describe('the horse journal retirement pace stays published', () => {
  it('the engine reads the key the database pins, and accepts 30 minutes', () => {
    expect(key).toBe('horseAdaptiveJournal.minRetirementPassGapMs');
    const registry = read('server/src/engine/runtimeSettings/registry.ts');
    const block = registry.slice(registry.indexOf(`key: '${key}'`));
    const max = Number((block.match(/max: ([0-9_]+)/) ?? ['', '0'])[1].replace(/_/g, ''));
    expect(registry).toContain(`key: '${key}'`);
    expect(max).toBeGreaterThanOrEqual(THIRTY_MINUTES_MS);
  });

  it('publish refuses a version that drops the live pace unless the note unpins it', () => {
    const sql = read(join(MIGRATIONS, PIN));
    expect(sql).toContain(`c_pinned constant text[] := ARRAY['${key}'];`);
    expect(sql).toContain(
      "IF v_active ? v_key AND NOT p_settings ? v_key AND strpos(p_note, 'unpin ' || v_key) = 0 THEN"
    );
    expect(sql).toContain('RUNTIME_SETTING_PINNED');
    // read after the one-publisher lock, so no other publisher can race it
    expect(
      sql.indexOf("pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'))")
    ).toBeLessThan(sql.indexOf('FOREACH v_key IN ARRAY c_pinned LOOP'));
  });

  it('a later redefinition of the publish function keeps the key pinned', () => {
    for (const f of later(
      PIN,
      /CREATE OR REPLACE FUNCTION public\.fn_ca_engine_runtime_settings_publish\(/
    )) {
      expect(read(join(MIGRATIONS, f)), f).toMatch(
        new RegExp(`c_pinned[^;]*'${key.replace(/\./g, '\\.')}'`)
      );
    }
  });

  it('the daily Cost Watch shows the live gap and marks it red below 30 minutes', () => {
    const sql = read(join(MIGRATIONS, WATCH));
    expect(sql).toContain(`(c #>> '{settings,${key}}')::numeric`);
    expect(sql).toContain("'label', 'Horse Journal Retirement Gap'");
    expect(sql).toContain(`'worse', v_gap IS NULL OR v_gap < ${THIRTY_MINUTES_MS});`);
    for (const f of later(WATCH, /CREATE OR REPLACE FUNCTION public\.fn_sp_digest_cost_watch\(/)) {
      expect(read(join(MIGRATIONS, f)), f).toContain("'label', 'Horse Journal Retirement Gap'");
    }
  });

  it('the infrastructure sample rides the existing heartbeat, last, with no new service', () => {
    const beat = read('operations/ops-mac/heartbeat.sh');
    expect(beat).toContain('$O/infra_metrics.py');
    expect(beat).toContain('smarter_private.record_infra_metrics_sample');
    expect(beat.indexOf('record_infra_metrics_sample')).toBeGreaterThan(
      beat.indexOf('record_host_heartbeat')
    );
    expect(read('operations/ops-mac/setup.sh')).toContain('disk_report.py,infra_metrics.py,');
    expect(
      readdirSync(join(ROOT, 'operations/ops-mac/launchd')).some((f) => /infra/i.test(f))
    ).toBe(false);
  });

  it('the collector turns the metrics text into one sample and never prints a credential', () => {
    const text = [
      '# HELP node_cpu_seconds_total x',
      'node_cpu_seconds_total{cpu="0",mode="idle"} 10',
      'node_cpu_seconds_total{cpu="0",mode="user"} 5',
      'node_cpu_seconds_total{cpu="1",mode="iowait"} 2.5',
      'node_cpu_online{cpu="0"} 1',
      'node_cpu_online{cpu="1"} 1',
      'node_disk_reads_completed_total{device="nvme0n1"} 3',
      'node_disk_reads_completed_total{device="nvme1n1"} 4',
      'node_filesystem_avail_bytes{device="/dev/nvme1n1",mountpoint="/data"} 7',
      'node_filesystem_avail_bytes{device="/dev/nvme0n1p2",mountpoint="/"} 99',
    ].join('\n');
    const out = execFileSync(
      'python3',
      [
        '-B',
        '-c',
        "import sys, json; sys.path.insert(0, 'operations/ops-mac'); import infra_metrics as m; " +
          's = m.parse(sys.stdin.read()); ' +
          "print(json.dumps([m.total(s, 'node_cpu_seconds_total'), m.total(s, 'node_disk_reads_completed_total'), " +
          "m.total(s, 'node_filesystem_avail_bytes', mountpoint='/data'), len(s['node_cpu_online']), m.total(s, 'absent')]))",
      ],
      { input: text, encoding: 'utf8' }
    );
    expect(JSON.parse(out)).toEqual([17.5, 7, 7, 2, null]);
    const src = read('operations/ops-mac/infra_metrics.py');
    expect(src).not.toMatch(/print\([^)]*(key|tok|auth)\b/);
    expect(src).not.toMatch(/sb_secret_|sbp_[A-Za-z0-9]/);
  });
});
