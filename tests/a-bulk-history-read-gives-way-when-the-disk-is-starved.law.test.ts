/**
 * LAW: A BULK HISTORY READ GIVES WAY WHEN THE DISK IS STARVED
 * (2026-12-24, alerts 463633 to 463638, 463640 and 463648).
 *
 * Several analysis sessions read hand_history at once, each with its own
 * statement_timeout raised to 170-300 s, and used the whole disk. Horses missed
 * a tournament add-on, a satellite stopped for 189 s and scheduled jobs did not
 * start.
 *
 * Since 2026-12-25 a statement that names one of seven large hand relations gets
 * 5 seconds: on a starved disk, and always from 7:45 to 10:30 PM Chicago. Reads
 * of 14 s and 17 s had passed under the first limit during a stall.
 *
 * The last case runs scripts/ci/test-bulk-read-gives-way-postgres.py: real
 * sessions on a private PostgreSQL, in the required unit test check.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const DEFINES = /CREATE (?:OR REPLACE )?FUNCTION smarter_private\.fn_ca_bulk_read_gives_way\(/;
const DEFINING = readdirSync(resolve(process.cwd(), 'supabase/migrations'))
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort()
  .filter((f) => DEFINES.test(read(`supabase/migrations/${f}`)));
const LATEST = DEFINING[DEFINING.length - 1] as string;
const sql = (file: string) => read(`supabase/migrations/${file}`).replace(/--[^\n]*/g, ' ');
const code = sql(LATEST);
const start = code.search(DEFINES);
const body = code.slice(start, code.indexOf('$function$;', start));
/** production's track_activity_query_size: what the guard can see of a statement */
const TRACKED_BYTES = 1024;
const NAMES = /c_names\s+constant text := '\\m\(([a-z_|]+)\)\\M'/.exec(body)?.[1].split('|') ?? [];

describe('a bulk history read gives way when the disk is starved', () => {
  it('ends only a direct read of the hand history', () => {
    expect(body).toContain("a.usename IN ('postgres', 'supabase_read_only_user')");
    expect(body).toContain("a.application_name IS DISTINCT FROM 'pg_cron'");
    expect(body).toContain('a.backend_xid IS NULL');
    expect(body).toContain("l.mode <> 'AccessShareLock'");
    expect(body).toContain('t.txt !~* c_writes');
    expect(body).toContain('< c_dump');
    expect(body).toContain("('apply-recorded-migration', 'install-window-migrations')");
    expect(body).toContain("a.query !~* '^\\s*copy\\s'");
    expect(body).toContain('pg_cancel_backend');
    expect(body).not.toContain('pg_terminate_backend');
  });

  it('acts only while the disk is starved or in the evening', () => {
    expect(body).toContain('v_starved := v_waiters >= c_waiters OR v_breach;');
    expect(body).toContain('IF NOT v_starved AND NOT v_evening THEN');
    expect(body.indexOf('IF NOT v_starved AND NOT v_evening')).toBeLessThan(
      body.indexOf('pg_cancel_backend')
    );
    expect(code).toContain("time '19:45'");
    expect(code).toContain("time '22:30'");
  });

  it('gives a statement that names a large relation 5 seconds, and tells its reader why', () => {
    expect(body).toContain("c_named    constant interval := interval '5 seconds'");
    expect(NAMES).toEqual([
      'hand_history',
      'ca_horse_decision_records',
      'ca_hand_facts',
      'lightning_hand',
      'lightning_hand_player',
      'horse_hand_reviews',
      'tournament_participant_funding_receipts',
    ]);
    for (const name of NAMES) expect(body).toContain(`to_regclass('public.${name}')`);
    expect(body).toContain('Try again after %s Chicago time');
  });

  it('runs every ten seconds with a 20 second limit', () => {
    expect(DEFINING.map(sql).join('\n')).toContain(
      "cron.schedule('ca-bulk-read-gives-way-10s', '10 seconds', 'SELECT smarter_private.fn_ca_bulk_read_gives_way(20)')"
    );
  });

  it('does not catch the CI reads of these relations', () => {
    // Each ends itself before the guard could.
    expect(read('scripts/ci/horse-fleet-packet.py')).toContain(
      "SET LOCAL statement_timeout='1500ms'"
    );
    expect(read('scripts/horse-human-scoreboard.mjs')).toContain(
      "SET LOCAL statement_timeout = '5000ms'"
    );
    // The guard sees the first 1 kB of a statement (track_activity_query_size).
    // The health check names hand_history after that, so it keeps the first rule.
    const health = /HEALTH_SQL =\s*`([^`]*)`/.exec(read('scripts/ops/db-perf-health-check.mjs'));
    const text = health?.[1] ?? '';
    expect(text).toContain('hand_history');
    for (const name of NAMES) {
      const first = text.search(new RegExp(`\\b${name}\\b`));
      expect(first === -1 || first > TRACKED_BYTES, `${name} first named at ${first}`).toBe(true);
    }
    // The Backup seed skips a table over 20 MB and every history or fact ledger.
    expect(read('server/standby/seed-extract.py')).toContain('BYTE_CAP = 20 * 1024 * 1024');
  });

  it('ends the read, and only that read, on PostgreSQL', () => {
    const proof = 'scripts/ci/test-bulk-read-gives-way-postgres.py';
    expect(read(proof)).toContain(`*${LATEST.slice(14)}`);
    const run = spawnSync('python3', ['-B', proof], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 240_000,
    });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(run.stdout).toContain('all passed');
  }, 250_000);
});
