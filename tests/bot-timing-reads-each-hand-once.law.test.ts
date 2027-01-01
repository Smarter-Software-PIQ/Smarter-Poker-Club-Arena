/**
 * THE BOT-TIMING CHECK READS EACH HAND ONCE AND KEEPS ITS PROGRESS
 * (2026-12-23, 2026-12-31).
 *
 * At first every hourly run re-read the newest 20,000 hand records, and 42 of
 * 96 runs hit the 10 s limit. Finished hours were then totalled once, but a run
 * could still open more of them than it had time for. A cancelled run kept
 * nothing, so one hour of 10,000 hands failed five runs on December 30.
 *
 * Runs all three shipped bodies on a scratch PostgreSQL. They must judge every
 * player identically, the live one must not go back to a finished slice, and on
 * a slow disk it must return and carry on where the hour-based body is
 * cancelled every time.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installNewest } from './helpers/newestFunctionText';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const OLD = read('_bot_timing_detector_reads_real_turn_deltas.sql');
const HOURS = read('_bot_timing_totals_each_finished_hour_once.sql');
const NEW = read('_the_bot_timing_check_keeps_its_progress.sql');

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;

function run(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const BOT = '00000000-0000-0000-0000-0000000000b1';
const HORSE_BOT = '00000000-0000-0000-0000-0000000000c1';
const PERSON = '00000000-0000-0000-0000-0000000000a1';

/**
 * 600 hands over the last ten hours. Two regular players (one a Horse) and one
 * person; a forced post, a street change, a return and an over-long think that
 * must not count; and hands with one event or none.
 */
const HANDS = `
  INSERT INTO public.hand_history (created_at, actions)
  SELECT now() - make_interval(mins => i),
         CASE i % 50 WHEN 0 THEN '[]'::jsonb
                     WHEN 1 THEN jsonb_build_array(jsonb_build_object(
                       'userId', '${PERSON}', 'stage', 'preflop', 'action', 'fold', 'timestamp', 1000))
         ELSE jsonb_build_array(
           jsonb_build_object('userId','${PERSON}','stage','preflop','action','bb','origin','forced','timestamp',t),
           jsonb_build_object('userId','${BOT}','stage','preflop','action','raise','origin','player','timestamp',t+240+i%7),
           jsonb_build_object('userId','${PERSON}','stage','preflop','action','call','origin','player','timestamp',t+1500+(i*1733)%7500),
           jsonb_build_object('userId','${HORSE_BOT}','stage','preflop','action','call','origin','horse_policy','timestamp',t+1800+(i*1733)%7500+i%11),
           jsonb_build_object('userId','${PERSON}','stage','flop','action','check','origin','player','timestamp',t+20000),
           jsonb_build_object('userId','${PERSON}','stage','flop','action','bet','origin','player','timestamp',t+20000+CASE WHEN i%9=0 THEN 95000 ELSE 2500 END),
           jsonb_build_object('userId','${BOT}','stage','flop','action','return','historyEvent','uncalled_bet_returned','timestamp',t+130000))
         END
    FROM generate_series(1, 600) i, LATERAL (SELECT 1797640000000 + i * 60000 AS t) z;`;

const NOW = `(SELECT at FROM public.test_clock)`;
const scan = (cap = 20000) =>
  JSON.parse(
    psql(`SELECT public.detect_bot_timing_v2(${NOW} - interval '24 hours', ${NOW}, ${cap});`)
  );
/**
 * The same scan on a disk that needs one second for every ten minutes of hands,
 * under the 10 s limit PostgREST applies in production. Says how each run ended.
 */
const slowRuns = (runs: number) => {
  psql(`ALTER FUNCTION smarter_private.fn_bot_timing_read(timestamptz, timestamptz) RENAME TO quick_read;
    CREATE FUNCTION smarter_private.fn_bot_timing_read(p_from timestamptz, p_to timestamptz)
    RETURNS TABLE(user_id text, decisions integer, sum_ms numeric, sum_sq_ms numeric,
                  hands integer, playable_hands integer) LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM pg_sleep(extract(epoch FROM p_to - p_from) / 600);
      RETURN QUERY SELECT * FROM smarter_private.quick_read(p_from, p_to);
    END $$;`);
  const ended = Array.from({ length: runs }, () => {
    const r = run(`SET statement_timeout = '10s';
      SELECT public.detect_bot_timing_v2(${NOW} - interval '24 hours', ${NOW}, 20000);`);
    return r.status === 0 ? JSON.parse(r.stdout.trim()) : r.stderr;
  });
  psql(`DROP FUNCTION smarter_private.fn_bot_timing_read(timestamptz, timestamptz);
    ALTER FUNCTION smarter_private.quick_read(timestamptz, timestamptz) RENAME TO fn_bot_timing_read;`);
  return ended;
};
let slowHours: unknown[] = [];
const everyone = (fn: string) =>
  psql(`SELECT string_agg(concat_ws('|', user_id, sample_count, mean_ms, std_ms), ',' ORDER BY user_id)
          FROM jsonb_to_recordset(public.${fn}(${NOW} - interval '24 hours', ${NOW})->'suspects')
            AS x(user_id text, sample_count int, mean_ms numeric, std_ms numeric);`);

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-bot-hours-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.test_clock AS SELECT now() AS at;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES ('${BOT}', false), ('${PERSON}', false), ('${HORSE_BOT}', true);
    CREATE TABLE public.hand_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL,
      ended_at timestamptz, actions jsonb);
    CREATE INDEX ON public.hand_history (created_at DESC, id DESC);
    ${HANDS}`);
  psql(OLD);
  // The body being replaced, kept beside the new one, with the 150 ms line lifted
  // in both copies so every player's figures can be compared.
  psql(`DO $$ BEGIN EXECUTE replace(replace(pg_get_functiondef(
    'public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure),
    'public.detect_bot_timing_v2', 'public.old_everyone'), 'std_ms < 150', 'std_ms < 1e9'); END $$;`);
  psql(HOURS);
  slowHours = slowRuns(2);
  psql(NEW);
  // And the body a later migration leaves, so a rewrite that loses the progress is refused here.
  psql(installNewest('detect_bot_timing_v2'));
  psql(`DO $$ BEGIN EXECUTE replace(replace(pg_get_functiondef(
    'public.detect_bot_timing_v2(timestamptz,timestamptz,integer)'::regprocedure),
    'public.detect_bot_timing_v2', 'public.new_everyone'), 'std_ms < 150', 'std_ms < 1e9'); END $$;`);
}, 60_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('the bot-timing check reads each hand once and keeps its progress', () => {
  it('returns on a slow disk and carries on, where the hour-based body is cancelled', () => {
    expect(slowHours).toHaveLength(2);
    for (const ended of slowHours)
      expect(ended).toMatch(/canceling statement due to statement timeout/);
    expect(psql('SELECT count(*) FROM smarter_private.bot_timing_slices;')).toBe('0');

    const [first, second] = slowRuns(2);
    expect(first).toMatchObject({ slices_kept: 0, slices_pending: true });
    expect(first.slices_read).toBeGreaterThan(1);
    expect(second.slices_kept).toBeGreaterThan(0);
    expect(second.hands_scanned).toBeGreaterThan(first.hands_scanned);
  }, 60_000);

  it('reaches every hand once it has the time', () => {
    expect(scan()).toMatchObject({ slices_pending: false, hands_scanned: 600 });
  });

  it('gives every player the same count, mean and deviation as the body it replaces', () => {
    const before = everyone('old_everyone');
    expect(before.split(',')).toHaveLength(3);
    expect(everyone('new_everyone')).toBe(before);
    const old = JSON.parse(
      psql(`SELECT public.old_everyone(${NOW} - interval '24 hours', ${NOW});`)
    );
    const now = scan();
    for (const key of ['hands_scanned', 'playable_hands', 'decisions_sampled', 'users_evaluated']) {
      expect(now[key], key).toBe(old[key]);
    }
    expect(now.suspects.map((s: { user_id: string }) => s.user_id).sort()).toEqual([
      BOT,
      HORSE_BOT,
    ]);
  });

  it('does not go back to the hands of a finished slice', () => {
    const before = scan();
    // Unreadable now, so any second visit would change the answer.
    psql(`UPDATE public.hand_history SET actions = '[]'::jsonb
           WHERE created_at < date_trunc('hour', ${NOW}, 'UTC') - interval '2 hours';`);
    const after = scan();
    expect(after.suspects).toEqual(before.suspects);
    expect(after.decisions_sampled).toBe(before.decisions_sampled);
    const reread = JSON.parse(
      psql(`SELECT public.old_everyone(${NOW} - interval '24 hours', ${NOW});`)
    );
    expect(reread.decisions_sampled).toBeLessThan(before.decisions_sampled);
  });

  it('stops at its hand count and never keeps a slice that is still open', () => {
    const small = scan(1);
    expect(small.truncated).toBe(true);
    expect(small.hands_scanned).toBeLessThan(200);
    expect(
      psql(
        `SELECT count(*) FROM smarter_private.bot_timing_slices WHERE slice + interval '15 minutes' > now();`
      )
    ).toBe('0');
  });

  it('is open to the service role only, and keeps its totals private', () => {
    expect(
      psql(`SELECT string_agg(r || ':' || has_function_privilege(r, 'public.detect_bot_timing_v2(timestamptz,timestamptz,integer)', 'EXECUTE')
                     || has_table_privilege(r, 'smarter_private.bot_timing_slices', 'SELECT'), ',' ORDER BY r)
              FROM unnest(ARRAY['anon','authenticated','service_role']) r;`)
    ).toBe('anon:falsefalse,authenticated:falsefalse,service_role:truefalse');
    expect(
      psql(`SELECT string_agg(provolatile::text, '') FROM pg_proc
             WHERE proname IN ('detect_bot_timing_v1', 'detect_bot_timing_v2');`)
    ).toBe('vv');
  });
});
