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

import {
  STALL_WATCH_FAMILIES,
  stallWatchExposition,
} from '../../server/src/observability/stallWatchExposition';

/**
 * THE STALL WATCH READS A SMALL PAGE, on real isolated PostgreSQL (2026-12-31).
 *
 * The ten-second table watch downloaded the engine's whole /metrics, 331 KB,
 * for eleven families, and that download was nearly all of its 0.67 s. This
 * builds the tick as production holds it (20261231081824 installed whole on
 * the image before it), installs 20261231203656 whole, and runs it against a
 * new engine, an engine from before the page, and one that is failing.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const migration = (version: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.startsWith(`${version}_`))!), 'utf8');
const fixture = (name: string) =>
  readFileSync(resolve(ROOT, 'tests/fixtures/safety-net-counters', name), 'utf8');
const BASE = 'https://engine.smarter.poker';
/** What the full scrape holds: the families the watch reads, among thousands of others. */
const SCRAPE = [
  '# HELP poker_active_tables Number of active tables across the fleet',
  'poker_active_tables 83',
  'poker_uptime_seconds 4000',
  'poker_maintenance_break_active 0',
  'poker_fleet_tables_stalled 1',
  'poker_table_ms_since_progress{table_id="a485ee6c-7052-4f66-9f81-c5ad34e04fdf",paused="0"} 65000',
  'poker_engine_info{instance_id="1-aaaa",pid="1",version="8e283ab2"} 1',
  'poker_event_db_bulkhead_lane_starved_oldest_seconds 0',
  'poker_event_db_bulkhead_park_timeouts_total 7',
  'poker_event_db_bulkhead_self_heals_total 5',
  'poker_event_db_bulkhead_disbelieved_slow_labels_total 0',
  'poker_tournament_watchdog_handoffs_total{reason="stuck_table"} 2',
  ...Array.from({ length: 5000 }, (_, i) => `poker_other_family{n="${i}"} ${i}`),
  '',
];

it('asks for the small page, for /metrics only when the engine has no such page, and never hides a failure', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the stall watch page');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'stall-watch-page-'));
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
    sql(migration('20261231081824'));
    // The engine by address, what was asked of it, and what the watch was handed.
    sql(`
      CREATE TABLE public.test_page (url text PRIMARY KEY, status integer, content text);
      CREATE TABLE public.test_asked (n serial, url text);
      CREATE TABLE public.test_handed (body text);
      CREATE OR REPLACE FUNCTION extensions.http_get(text) RETURNS TABLE (status integer, content text) LANGUAGE sql AS
        $$ INSERT INTO public.test_asked (url) VALUES ($1); SELECT p.status, p.content FROM public.test_page p WHERE p.url = $1 $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_ingest(text, timestamptz, bigint) RETURNS jsonb LANGUAGE sql AS
        $$ INSERT INTO public.test_handed VALUES ($1); SELECT '{"table_watch":"ran"}'::jsonb $$;`);
    const engine = (pages: Record<string, [number, string]>) =>
      sql(
        `TRUNCATE public.test_page, public.test_asked, public.test_handed;` +
          Object.entries(pages)
            .map(
              ([path, [status, body]]) =>
                `INSERT INTO public.test_page VALUES ('${BASE}${path}', ${status}, $body$${body}$body$);`
            )
            .join('')
      );
    const tick = () => one('SELECT public.fn_ca_table_stall_watch_tick(60000)');
    const asked = () =>
      one(`SELECT string_agg(replace(url, '${BASE}', ''), ' ' ORDER BY n) FROM public.test_asked`);
    const handed = () => one('SELECT max(length(body)) FROM public.test_handed');
    const full = SCRAPE.join('\n');
    const small = stallWatchExposition(SCRAPE);

    // Before: the whole scrape, every ten seconds.
    engine({ '/metrics': [200, full], '/metrics/stall-watch': [200, small] });
    expect(tick()).toBe('{"table_watch": "ran"}');
    expect(asked()).toBe('/metrics');
    expect(Number(handed())).toBe(full.length);

    sql(migration('20261231203656'));

    // A new engine: the small page alone, and the counters are read from it.
    sql('TRUNCATE smarter_private.ca_safety_net_counter_last;');
    engine({ '/metrics': [200, full], '/metrics/stall-watch': [200, small] });
    expect(tick()).toBe('{"table_watch": "ran"}');
    expect(asked()).toBe('/metrics/stall-watch');
    expect(Number(handed())).toBe(small.length);
    expect(small.length).toBeLessThan(1500);
    expect(
      one(
        `SELECT string_agg(counter || '=' || value, ' ' ORDER BY counter) FROM smarter_private.ca_safety_net_counter_last WHERE counter <> '_reading'`
      )
    ).toBe(
      'bulkhead_self_heals=5 disbelieved_slow_labels=0 lane_starved_seconds=0 park_timeouts=7 watchdog_handoffs=2'
    );

    // An engine from before the page, or rolled back to one: the same run reads /metrics.
    engine({ '/metrics': [200, full], '/metrics/stall-watch': [404, '{"error":"Not Found"}'] });
    expect(tick()).toBe('{"table_watch": "ran"}');
    expect(asked()).toBe('/metrics/stall-watch /metrics');
    expect(Number(handed())).toBe(full.length);

    // A failing engine is a failed reading. The big page is not asked for.
    engine({ '/metrics': [200, full], '/metrics/stall-watch': [502, ''] });
    expect(tick()).toBe('{"error": "metrics returned HTTP 502"}');
    expect(asked()).toBe('/metrics/stall-watch');
    expect(one('SELECT count(*) FROM public.test_handed')).toBe('0');

    // The page holds exactly what the readers in the database parse.
    expect([...STALL_WATCH_FAMILIES].every((f) => small.includes(`\n${f}`))).toBe(true);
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
