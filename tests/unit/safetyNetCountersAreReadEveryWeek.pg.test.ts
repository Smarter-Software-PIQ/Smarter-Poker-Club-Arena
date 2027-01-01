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
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * THE SAFETY NET COUNTERS ARE READ EVERY WEEK, on real isolated PostgreSQL
 * (owner order, Dan, 2026-12-30).
 *
 * Builds the table watch tick and the daily email's attention function as
 * production holds them (md5s checked against the images read from production
 * 2026-12-31), installs migration 20261231081824 WHOLE, then feeds two weeks
 * of engine readings with restarts in them and reads the weekly line: one
 * short line when a counter is rising, nothing otherwise.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((f) => f.startsWith('20261231081824_'))!),
  'utf8'
);
const fixture = (name: string) =>
  readFileSync(resolve(ROOT, 'tests/fixtures/safety-net-counters', name), 'utf8');
const TICK = 'public.fn_ca_table_stall_watch_tick(bigint)';
const ATTENTION = 'public.fn_sp_digest_attention(date,jsonb)';
/** One /metrics answer carrying the five engine counters. */
const reading = (instance: string, handoffs: number, heals: number, starved = 0) =>
  [
    '# engine',
    'poker_uptime_seconds 4000',
    `poker_engine_info{instance_id="${instance}",pid="1",version="8e283ab2"} 1`,
    `poker_event_db_bulkhead_lane_starved_oldest_seconds ${starved}`,
    'poker_event_db_bulkhead_park_timeouts_total 0',
    `poker_event_db_bulkhead_self_heals_total ${heals}`,
    'poker_event_db_bulkhead_disbelieved_slow_labels_total 0',
    `poker_tournament_watchdog_handoffs_total{reason="stuck_table"} ${handoffs}`,
    'poker_tournament_watchdog_handoffs_total{reason="manager_rebuilt"} 0',
    'poker_tournament_watchdog_handoffs_total{reason="stalled_bust_stage"} 0',
    '',
  ].join('\n');

it('keeps a daily total across engine restarts and says one line only when a counter is rising', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the safety net counter read');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'safety-net-counters-'));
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
    sql(fixture('stubs.sql'));
    sql(`${fixture('fn_ca_table_stall_watch_tick.fb7edc50.sql')};`);
    sql(`${fixture('fn_sp_digest_attention.1df5e94e.sql')};`);
    const image = (signature: string) =>
      one(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure))`);
    // What production holds (read from production 2026-12-31).
    expect(image(TICK)).toBe('fb7edc505b876522e3c3d348076f19b2');
    expect(image(ATTENTION)).toBe('1df5e94e3c7ab0451074bebd7202e7a1');

    // 1. THE MIGRATION, whole: pre-images, probe and post-images.
    sql(MIGRATION);
    expect(image(TICK)).toBe(
      MIGRATION.match(/'public\.fn_ca_table_stall_watch_tick\(bigint\)', '([0-9a-f]{32})'/)![1]
    );
    expect(image(ATTENTION)).toBe(
      MIGRATION.match(/'public\.fn_sp_digest_attention\(date,jsonb\)', '([0-9a-f]{32})'/)![1]
    );
    // The probe kept nothing.
    expect(
      one(
        'SELECT (SELECT count(*) FROM smarter_private.ca_safety_net_counter_days) + (SELECT count(*) FROM smarter_private.ca_safety_net_counter_last)'
      )
    ).toBe('0');
    // The line is added to Needs Your Attention ahead of the items that lead it.
    const attention = one(`SELECT pg_get_functiondef('${ATTENTION}'::regprocedure)`);
    expect(
      attention.indexOf('a := a || public.fn_sp_digest_safety_net_counters(p_day);')
    ).toBeGreaterThan(0);
    expect(
      attention.indexOf('a := a || public.fn_sp_digest_safety_net_counters(p_day);')
    ).toBeLessThan(attention.indexOf('a := public.fn_sp_digest_result_cards(p_day) || a;'));

    // 2. THE TABLE WATCH HANDS OVER ITS READING, once in five minutes, and is
    //    never stopped by it.
    const answer = (body: string) =>
      sql(
        `TRUNCATE public.test_engine_answer; INSERT INTO public.test_engine_answer VALUES (200, $body$${body}$body$);`
      );
    const tick = () => one('SELECT public.fn_ca_table_stall_watch_tick(60000)');
    const samples = () =>
      one(
        `SELECT COALESCE(sum(samples), 0) FROM smarter_private.ca_safety_net_counter_days WHERE counter = 'watchdog_handoffs'`
      );
    answer(reading('1-aaaa', 2, 5));
    expect(tick()).toBe('{"table_watch": "ran"}');
    expect(samples()).toBe('1');
    answer(reading('1-aaaa', 3, 5));
    expect(tick()).toBe('{"table_watch": "ran"}');
    expect(samples()).toBe('1');
    sql(
      `UPDATE smarter_private.ca_safety_net_counter_last SET sampled_at = sampled_at - interval '6 minutes';`
    );
    expect(tick()).toBe('{"table_watch": "ran"}');
    expect(samples()).toBe('2');
    expect(
      one(
        `SELECT sum(total) FROM smarter_private.ca_safety_net_counter_days WHERE counter = 'watchdog_handoffs'`
      )
    ).toBe('1');
    // The counter read fails: the table watch still runs and answers.
    sql(`ALTER TABLE smarter_private.ca_safety_net_counter_days RENAME TO gone;
         UPDATE smarter_private.ca_safety_net_counter_last SET sampled_at = sampled_at - interval '6 minutes';`);
    expect(tick()).toBe('{"table_watch": "ran"}');
    sql('ALTER TABLE smarter_private.gone RENAME TO ca_safety_net_counter_days;');
    // An engine that carries none of the counters is still read only once in five minutes.
    sql(
      'TRUNCATE smarter_private.ca_safety_net_counter_days, smarter_private.ca_safety_net_counter_last;'
    );
    answer(
      '# engine\npoker_uptime_seconds 10\npoker_engine_info{instance_id="1-old",pid="1",version="old"} 1\n'
    );
    tick();
    expect(
      one(`SELECT string_agg(counter, ',') FROM smarter_private.ca_safety_net_counter_last`)
    ).toBe('_reading');
    expect(one('SELECT count(*) FROM smarter_private.ca_safety_net_counter_days')).toBe('0');
    sql('TRUNCATE smarter_private.ca_safety_net_counter_last;');

    // 3. TWO WEEKS OF READINGS, Monday December 14 to Sunday December 27 2026,
    //    one at noon Chicago each day. Week one: the watchdog restarts a
    //    tournament once on two days. Week two: twice a day, with the engine
    //    restarted every morning (its counter back at zero).
    const ingest = (at: string, body: string) =>
      sql(`SELECT public.fn_ca_safety_net_counters_ingest($body$${body}$body$, '${at}');`);
    ingest('2026-12-13 18:00:00+00', reading('1-week1', 0, 0));
    let total = 0;
    for (let day = 14; day <= 20; day += 1) {
      if (day === 15 || day === 18) total += 1;
      ingest(`2026-12-${day} 18:00:00+00`, reading('1-week1', total, 0));
    }
    for (let day = 21; day <= 27; day += 1)
      ingest(`2026-12-${day} 18:00:00+00`, reading(`1-day${day}`, 2, 0));
    expect(
      one(
        `SELECT string_agg(day || '=' || total, ',' ORDER BY day) FROM smarter_private.ca_safety_net_counter_days WHERE counter = 'watchdog_handoffs' AND day >= '2026-12-14'`
      )
    ).toBe(
      '2026-12-14=0,2026-12-15=1,2026-12-16=0,2026-12-17=0,2026-12-18=1,2026-12-19=0,2026-12-20=0,2026-12-21=2,2026-12-22=2,2026-12-23=2,2026-12-24=2,2026-12-25=2,2026-12-26=2,2026-12-27=2'
    );
    const line = (day: string) => one(`SELECT public.fn_sp_digest_safety_net_counters('${day}')`);
    const titles = (day: string) =>
      one(
        `SELECT COALESCE(string_agg(i->>'title', '|'), '') FROM jsonb_array_elements(public.fn_sp_digest_safety_net_counters('${day}')) i`
      );

    // The Monday email (the digest of Sunday December 27): one line.
    expect(titles('2026-12-27')).toBe(
      'Tournament safety nets were used more this week than last: tournaments restarted by the stall watchdog 14 (2 the week before).'
    );
    expect(
      one(
        `SELECT i->>'rule' || '|' || (i->>'severity') || '|' || (i->>'key') FROM jsonb_array_elements(public.fn_sp_digest_safety_net_counters('2026-12-27')) i`
      )
    ).toBe('safety_net_counters_rising|warning|2026-12-27');
    // Every other day of the week: nothing.
    for (const day of [
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-28',
    ])
      expect(line(day)).toBe('[]');
    // The first Sunday has no earlier week to compare with: nothing.
    expect(line('2026-12-20')).toBe('[]');

    // 4. A STEADY WEEK AND A FALLING WEEK SAY NOTHING. Week three repeats
    //    week two; week four is quieter.
    for (let day = 28; day <= 31; day += 1)
      ingest(`2026-12-${day} 18:00:00+00`, reading(`1-day${day}`, 2, 0));
    for (let day = 1; day <= 3; day += 1)
      ingest(`2027-01-0${day} 18:00:00+00`, reading(`1-jan${day}`, 2, 0));
    expect(line('2027-01-03')).toBe('[]');
    for (let day = 4; day <= 10; day += 1)
      ingest(`2027-01-${String(day).padStart(2, '0')} 18:00:00+00`, reading(`1-jan${day}`, 1, 0));
    expect(line('2027-01-10')).toBe('[]');

    // 5. WHAT THE DATABASE RECORDS ITSELF: three knockout backlog alerts this
    //    week against one the week before, and the watchdog out of restarts
    //    once. Both join the one line, in order.
    sql(`INSERT INTO public.financial_alerts VALUES
           ('fn_ca_bust_backlog_page', '2027-01-06 03:00:00+00'), ('fn_ca_bust_backlog_page', '2027-01-07 03:00:00+00'),
           ('fn_ca_bust_backlog_page', '2027-01-09 03:00:00+00'), ('fn_ca_bust_backlog_page', '2026-12-30 03:23:00+00'),
           ('GameServer.stalled_elimination_handoff_budget_exhausted', '2027-01-08 02:00:00+00'),
           ('fn_ca_hand_gap_watch', '2027-01-08 02:00:00+00');`);
    expect(titles('2027-01-10')).toBe(
      'Tournament safety nets were used more this week than last: times the watchdog ran out of restarts 1 (0 the week before); knockout backlog alerts 3 (1 the week before).'
    );
    // Nobody but the database's own jobs may call either function.
    expect(
      one(
        `SELECT has_function_privilege('authenticated', 'public.fn_sp_digest_safety_net_counters(date)', 'EXECUTE') OR has_function_privilege('anon', 'public.fn_ca_safety_net_counters_ingest(text,timestamptz)', 'EXECUTE')`
      )
    ).toBe('f');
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
