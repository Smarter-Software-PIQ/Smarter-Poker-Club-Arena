/**
 * THE BOT-TIMING CHECK READS EACH FINISHED HOUR ONCE (2026-12-23).
 *
 * Every hourly run re-read the newest 20,000 hand records, which on a quiet
 * morning are no longer in memory, and 42 of 96 runs hit the 10 s limit.
 *
 * Runs both shipped bodies on a scratch PostgreSQL over the same hands. They
 * must judge every player identically, and the new one must not go back to a
 * finished hour. The second half fails on the body it replaces.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
const NEW = read('_bot_timing_totals_each_finished_hour_once.sql');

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
  psql(NEW);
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

describe('the bot-timing check reads each finished hour once', () => {
  it('fills two finished hours a run and says when more are waiting', () => {
    expect(psql('SELECT count(*) FROM smarter_private.bot_timing_hours;')).toBe('0');
    const first = scan();
    expect(first).toMatchObject({ hours_read: 2, hours_kept: 0, hours_pending: true });
    let last = first;
    // In the first five minutes of an hour the hour that just ended is read but
    // not kept, so a pass fills one older hour, not two: 23 of them need 23 passes.
    // At most 20 passes failed whenever CI started here on the hour (2026-12-24 18:00Z).
    for (let i = 0; i < 30 && last.hours_pending; i++) last = scan();
    expect(last.hours_pending).toBe(false);
    expect(last.hands_scanned).toBe(600);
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

  it('does not go back to the hands of a finished hour', () => {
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

  it('stops at its hand count and never keeps an hour that is still open', () => {
    const small = scan(1);
    expect(small.truncated).toBe(true);
    expect(small.hands_scanned).toBeLessThan(200);
    expect(
      psql(
        `SELECT count(*) FROM smarter_private.bot_timing_hours WHERE hour + interval '65 minutes' > now();`
      )
    ).toBe('0');
  });

  it('is open to the service role only, and keeps its totals private', () => {
    expect(
      psql(`SELECT string_agg(r || ':' || has_function_privilege(r, 'public.detect_bot_timing_v2(timestamptz,timestamptz,integer)', 'EXECUTE')
                     || has_table_privilege(r, 'smarter_private.bot_timing_hours', 'SELECT'), ',' ORDER BY r)
              FROM unnest(ARRAY['anon','authenticated','service_role']) r;`)
    ).toBe('anon:falsefalse,authenticated:falsefalse,service_role:truefalse');
    expect(
      psql(`SELECT string_agg(provolatile::text, '') FROM pg_proc
             WHERE proname IN ('detect_bot_timing_v1', 'detect_bot_timing_v2');`)
    ).toBe('vv');
  });
});
