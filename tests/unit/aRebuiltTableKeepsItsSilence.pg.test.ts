import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { installNewest } from '../helpers/newestFunctionText';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A REBUILT TABLE KEEPS ITS SILENCE, on real isolated PostgreSQL (owner order,
 * Dan, 2026-12-30).
 *
 * While the Nightly 35K froze, the ten-second table watch raised nothing: a
 * table of a large event was excused for ten minutes as waiting on other
 * tables, and the engine's reading of its silence started again every time
 * the event was rebuilt. This builds the watch exactly as production holds it
 * (md5s checked against the images read from production 2026-12-31), replays
 * Table 8 of that night (no hand from 21:01:38 to 21:11:10 Chicago, rebuilt at
 * 21:04 and 21:08) and proves the miss; then installs migration 20261231164024
 * WHOLE (pre-images, probe and post-images included) and replays it again.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((f) => f.startsWith('20261231164024_'))!),
  'utf8'
);
const fixture = (name: string) =>
  readFileSync(resolve(ROOT, 'tests/fixtures/stall-watch', name), 'utf8');
const NIGHTLY = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const TABLE_8 = 'a485ee6c-7052-4f66-9f81-c5ad34e04fdf';
const DECIDE = 'public.fn_ca_table_stall_decide(jsonb,bigint,timestamptz,boolean,boolean)';
const INGEST = 'public.fn_ca_table_stall_watch_ingest(text,timestamptz,bigint)';

/**
 * One reading of the engine every ten seconds, as /metrics gave it: the
 * engine lists a table once it has been silent 30 seconds by its own clock,
 * and that clock starts again at each rebuild.
 */
const REPLAY = `
CREATE FUNCTION public.replay_table_8(p_from timestamptz, p_to timestamptz, p_paused text, p_rebuilds timestamptz[])
RETURNS void LANGUAGE plpgsql AS $replay$
DECLARE
  c_silent_since constant timestamptz := '2026-12-31 03:01:38+00';
  v_now timestamptz := p_from;
  v_since timestamptz;
  v_ms bigint;
BEGIN
  WHILE v_now <= p_to LOOP
    SELECT GREATEST(c_silent_since, COALESCE(max(r), c_silent_since)) INTO v_since FROM unnest(p_rebuilds) r WHERE r <= v_now;
    v_ms := floor(extract(epoch FROM (v_now - v_since)) * 1000);
    PERFORM public.fn_ca_table_stall_watch_ingest(
      format(E'# replay\\npoker_uptime_seconds %s\\npoker_engine_info{instance_id="1-2216a349",pid="1",version="2216a349"} 1\\npoker_active_tables 83\\npoker_fleet_tables_stalled %s\\npoker_maintenance_break_active 0\\n%s',
             floor(extract(epoch FROM (v_now - timestamptz '2026-12-31 01:00:00+00'))),
             CASE WHEN v_ms >= 30000 THEN 1 ELSE 0 END,
             CASE WHEN v_ms >= 30000 THEN format(E'poker_table_ms_since_progress{table_id="${TABLE_8}",paused="%s"} %s\\n', p_paused, v_ms) ELSE '' END),
      v_now, 60000);
    v_now := v_now + interval '10 seconds';
  END LOOP;
END $replay$;`;

it('replays Table 8 of the Nightly 35K: nothing before, one alert at four minutes after', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the table stall watch replay');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'stall-watch-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
    PGTZ: 'UTC',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(fixture('stall-watch-stubs.sql'));
    for (const name of [
      'fn_ca_table_stall_decide',
      'fn_ca_table_stall_facts',
      'fn_ca_table_stall_watch_failed',
      'fn_ca_table_stall_watch_ingest',
    ])
      sql(`${fixture(`${name}.production-20261231.sql`)};`);
    const image = (signature: string) =>
      one(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure))`);
    // What production holds (read from production 2026-12-31).
    expect(image(DECIDE)).toBe('02447145ca5c8ca74431585ab56a8ab3');
    expect(image(INGEST)).toBe('9a62c16d38f401b157b211083fdbae64');

    // The event as it stood: 83 tables with players, one person at Table 8,
    // and Table 8's last hand recorded at 21:01:38 Chicago.
    sql(`
      INSERT INTO public.tournaments (id, name, status, started_at) VALUES ('${NIGHTLY}', 'Nightly 35K (NLH)', 'RUNNING', '2026-12-31 01:00:00+00');
      INSERT INTO public.tables (id, name, tournament_id) VALUES ('${TABLE_8}', 'Nightly 35K (NLH) - Table 8', '${NIGHTLY}');
      INSERT INTO public.profiles VALUES ('47000000-0000-4000-8000-000000000008', false);
      INSERT INTO public.tournament_players VALUES ('${NIGHTLY}', '47000000-0000-4000-8000-000000000008', '${TABLE_8}', 'playing');
      INSERT INTO public.tournament_players
        SELECT '${NIGHTLY}', gen_random_uuid(), ('00000000-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'playing'
          FROM generate_series(1, 82) g;
      INSERT INTO public.hand_history (table_id, created_at, started_at) VALUES ('${TABLE_8}', '2026-12-31 03:01:38+00', '2026-12-31 03:00:20+00');
    `);
    sql(REPLAY);
    const replay = (
      to: string,
      paused = '0',
      rebuilds = `'2026-12-31 03:04:00+00','2026-12-31 03:08:00+00'`
    ) =>
      sql(
        `SELECT public.replay_table_8('2026-12-31 03:01:40+00', '${to}', '${paused}', ARRAY[${rebuilds}]::timestamptz[]);`
      );
    const alerts = () =>
      one(
        `SELECT COALESCE(string_agg(concat_ws('|', alertname, severity, status, payload->>'detected_at', payload->'alert'->'annotations'->>'summary'), ';' ORDER BY id), '') FROM public.operational_alert_events`
      );
    const reset = () =>
      sql(`
        TRUNCATE public.operational_alert_events, smarter_private.ca_table_stall_watch;
        UPDATE smarter_private.ca_table_stall_watch_state SET last_uptime_s = NULL, last_instance = NULL, last_ok_at = NULL, first_failure_at = NULL, last_error = NULL;
      `);

    // 1. THE MISS. The watch production held raises nothing in the nine and a
    //    half minutes Table 8 dealt no hand, and holds no memory of it.
    replay('2026-12-31 03:11:10+00');
    expect(alerts()).toBe('');
    expect(
      one(
        'SELECT last_error IS NULL AND last_ok_at IS NOT NULL FROM smarter_private.ca_table_stall_watch_state'
      )
    ).toBe('t');
    // Even without a rebuild the ten minutes excused every second of it.
    reset();
    replay('2026-12-31 03:11:10+00', '0', '');
    expect(alerts()).toBe('');
    reset();

    // 2. THE MIGRATION, whole.
    sql(MIGRATION);
    expect(image(DECIDE)).toBe(
      MIGRATION.match(/'public\.fn_ca_table_stall_decide\([^)]*\)', '([0-9a-f]{32})'/)![1]
    );
    expect(image(INGEST)).toBe(
      MIGRATION.match(/'public\.fn_ca_table_stall_watch_ingest\([^)]*\)', '([0-9a-f]{32})'/)![1]
    );
    // The probe kept nothing.
    expect(one('SELECT count(*) FROM public.operational_alert_events')).toBe('0');
    expect(one('SELECT count(*) FROM smarter_private.ca_table_stall_memory')).toBe('0');
    expect(
      one('SELECT last_instance IS NULL FROM smarter_private.ca_table_stall_watch_state')
    ).toBe('t');

    // And the bodies a later migration leaves: the night is replayed on those.
    sql(
      installNewest('fn_ca_table_stall_decide') + installNewest('fn_ca_table_stall_watch_ingest')
    );

    // 3. THE SAME NIGHT AGAIN. One critical alert at 21:05:40 Chicago, four
    //    minutes after the last hand, although the engine's own reading was
    //    100 seconds; the rebuild at 21:08 does not raise it a second time.
    replay('2026-12-31 03:11:10+00');
    expect(alerts()).toBe(
      'TableStoppedDealing|critical|firing|2026-12-31T03:05:40+00:00|Nightly 35K (NLH) has made no progress for 242 seconds with a player waiting.'
    );
    expect(one(`SELECT payload->'facts'->>'engine_ms' FROM public.operational_alert_events`)).toBe(
      '100000'
    );
    expect(
      one(
        `SELECT alert_id IS NOT NULL FROM smarter_private.ca_table_stall_watch WHERE table_id = '${TABLE_8}'`
      )
    ).toBe('t');

    // 4. A hand that started after the silence began ends the memory: the
    //    table is judged on the engine's reading again.
    reset();
    sql(`TRUNCATE smarter_private.ca_table_stall_memory;
         INSERT INTO public.hand_history (table_id, created_at, started_at) VALUES ('${TABLE_8}', '2026-12-31 03:04:20+00', '2026-12-31 03:03:00+00');`);
    replay('2026-12-31 03:07:50+00');
    expect(alerts()).toBe('');
    sql(`DELETE FROM public.hand_history WHERE created_at = '2026-12-31 03:04:20+00';`);

    // 5. A table a pause authority holds (hand-for-hand) keeps its ten
    //    minutes: nothing at nine and a half, one alert once ten have passed.
    reset();
    sql('TRUNCATE smarter_private.ca_table_stall_memory;');
    replay('2026-12-31 03:11:30+00', '1', '');
    expect(alerts()).toBe('');
    replay('2026-12-31 03:11:40+00', '1', '');
    expect(alerts()).toContain('TableStoppedDealing|critical|firing|2026-12-31T03:11:40+00:00|');

    // 6. A break forgets the table: silence across a designed pause is not
    //    carried into the minutes after it.
    reset();
    sql(`TRUNCATE smarter_private.ca_table_stall_memory;
         UPDATE public.tournaments SET on_break = true, break_started_at = '2026-12-31 03:02:00+00', break_ends_at = '2026-12-31 03:09:00+00';`);
    replay('2026-12-31 03:09:50+00', '0', '');
    expect(alerts()).toBe('');
    expect(one('SELECT count(*) FROM smarter_private.ca_table_stall_memory')).toBe('0');

    // 7. A table not seen for fifteen minutes is forgotten.
    sql(
      `INSERT INTO smarter_private.ca_table_stall_memory VALUES (gen_random_uuid(), '2026-12-31 02:40:00+00', '2026-12-31 02:54:40+00');`
    );
    replay('2026-12-31 03:09:50+00', '0', '');
    expect(
      one(
        `SELECT count(*) FROM smarter_private.ca_table_stall_memory WHERE silent_since = '2026-12-31 02:40:00+00'`
      )
    ).toBe('0');
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
      } catch {
        /* the scratch server is removed with its directory */
      }
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
