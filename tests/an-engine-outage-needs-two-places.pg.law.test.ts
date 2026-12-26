/**
 * LAW: the engine is unreachable only when two places cannot reach it, or hands
 * stop (2026-12-25, alert 463683).
 *
 * The outside watch runs on the database host. Of the 23 outages it declared
 * outside a break by December 24, 22 ended with the same engine process still
 * serving. The exact migration runs here on PostgreSQL with the December 24
 * failures replayed through the live branch: one path failing is a warning that
 * names the path; a real outage pages on the same tick as before; and a second
 * place that is silent, stale, failing, or talking to another process never
 * holds a page.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const FILE = '20261225162512_an_engine_outage_needs_two_places_that_cannot_reach_it.sql';
const SQL = readFileSync(join(DIR, FILE), 'utf8');
const PROBE = join(ROOT, 'operations/ops-mac/engine_second_probe.py');
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
].find((d) => d && existsSync(join(d, 'postgres')));

/** What the migration reads and calls, in the smallest form that records it. */
const WORLD = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private; CREATE SCHEMA cron;
CREATE TABLE cron.job (jobname text, active boolean);
INSERT INTO cron.job VALUES ('ca-engine-crash-watch-15s', true);
CREATE TABLE public.operational_alert_events (id bigserial PRIMARY KEY, source text, event_key text, alertname text,
  status text, severity text, payload jsonb, received_at timestamptz DEFAULT clock_timestamp(),
  last_received_at timestamptz DEFAULT clock_timestamp(), UNIQUE (source, event_key));
CREATE FUNCTION public.fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
RETURNS bigint LANGUAGE sql AS $$ INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING id $$;
CREATE TABLE public.hand_history (created_at timestamptz);
CREATE TABLE public.engine_table_leases (instance_id text, heartbeat_at timestamptz);
CREATE TABLE public.test_quiet (reason text); INSERT INTO public.test_quiet VALUES (NULL);
CREATE FUNCTION public.fn_ca_engine_quiet_reason(p_at timestamptz) RETURNS text LANGUAGE sql AS $$ SELECT reason FROM public.test_quiet $$;
CREATE FUNCTION public.fn_ca_engine_exit_cause(text, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE TABLE smarter_private.ca_engine_crash_watch_state (watch_key text PRIMARY KEY, last_run_at timestamptz, last_ok_at timestamptz,
  instance_id text, release text, uptime_s bigint, snapshot jsonb, down_since timestamptz, down_failures integer NOT NULL DEFAULT 0,
  down_http_status integer, down_error text, down_event_id bigint, down_alert_id bigint, pending_resolves jsonb NOT NULL DEFAULT '[]',
  silent_event_key text, ticks bigint NOT NULL DEFAULT 0, last_result jsonb, path_rtt_ref_ms numeric, path_rtt_ref_since timestamptz,
  path_rtt_sampled_at timestamptz, down_near_prober boolean, down_far_streak integer);
INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key) VALUES ('live'), ('drill');
CREATE TABLE smarter_private.ca_engine_crash_events (id bigserial PRIMARY KEY, watch_key text, kind text, detected_at timestamptz,
  stopped_at timestamptz, back_at timestamptz, crashed_instance text, new_instance text, release text, new_release text, quiet_reason text,
  cause jsonb NOT NULL DEFAULT '{}', snapshot jsonb, probe jsonb, alert_event_id bigint);
CREATE TABLE smarter_private.ca_engine_probe_path_events (id bigserial PRIMARY KEY, watch_key text, started_at timestamptz, ended_at timestamptz,
  failures integer, path_rtt_ref_ms numeric, instance_id text, recovered_instance text, recovered_uptime_s bigint, failure_samples jsonb);
CREATE FUNCTION smarter_private.ca_engine_probe_reset_near_prober(integer, text, numeric, numeric) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION smarter_private.ca_engine_crash_chicago(timestamptz) RETURNS text LANGUAGE sql AS $$ SELECT $1::text $$;
CREATE FUNCTION smarter_private.ca_engine_crash_followup(bigint, bigint, text) RETURNS bigint LANGUAGE sql AS $$ SELECT NULL::bigint $$;
CREATE FUNCTION smarter_private.ca_engine_crash_record_outcome(bigint, text, jsonb, text, timestamptz) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION smarter_private.ca_engine_crash_emit(p_key text, p_alertname text, p_event_key text, p_event_id bigint, p_summary text)
RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('alert_event_id', public.fn_record_operational_alert('engine-crash-alarm',
  p_event_key, p_alertname, 'firing', 'critical', jsonb_build_object('summary', p_summary))) $$;
CREATE TABLE smarter_private.ca_hetzner_network_state (id boolean PRIMARY KEY DEFAULT true, installed_at timestamptz DEFAULT now(), last_ok_at timestamptz,
  last_report_at timestamptz, last_error text, blocked jsonb DEFAULT '[]', servers jsonb DEFAULT '[]', silent_alert_id bigint, silent_since timestamptz,
  unreachable_alert_id bigint, unreachable_since timestamptz, last_tick_at timestamptz, last_tick jsonb);
INSERT INTO smarter_private.ca_hetzner_network_state (last_ok_at) VALUES (now());
CREATE TABLE smarter_private.ca_hetzner_network_readings (id bigserial, received_at timestamptz);
CREATE FUNCTION smarter_private.ca_hetzner_blocked_sentence(jsonb, integer) RETURNS text LANGUAGE sql AS $$ SELECT 'blocked' $$;
`;

let dir: string;
let socket: string;
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const env = { ...process.env, LC_ALL: 'C' };
const asServer = (command: string) =>
  isRoot
    ? execFileSync('su', ['postgres', '-s', '/bin/sh', '-c', command], { env, stdio: 'pipe' })
    : execFileSync('/bin/sh', ['-c', command], { env, stdio: 'pipe' });
const psqlArgs = () => [
  '-X',
  '-qAt',
  '-v',
  'ON_ERROR_STOP=1',
  '-h',
  socket,
  '-p',
  SCRATCH_POSTGRES_PORT,
  '-U',
  'postgres',
  '-d',
  'postgres',
];
function psql(sql: string): string {
  const r = spawnSync(join(PG_BIN!, 'psql'), psqlArgs(), { env, input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return r.stdout.trim();
}
const json = (sql: string) => JSON.parse(psql(sql));

const HEALTH = `'{"health":{"uptime":25412,"instanceId":"1-1d622ddf"},"http_status":200,"elapsed_ms":480}'::jsonb`;
const TIMED_OUT = `'{"error":"Operation timed out after 5000 milliseconds with 16384 bytes received","elapsed_ms":5002}'::jsonb`;
/** Seconds are counted back from the database's clock: the live branch reads it. */
const at = (ago: number) => `clock_timestamp() - interval '${ago} seconds'`;
const step = (probe: string, ago: number) =>
  json(`SELECT public.fn_ca_engine_crash_watch_step('live', ${probe}, ${at(ago)})`);
const mac = (reached: boolean, ago: number, instance = '1-1d622ddf') =>
  json(`SELECT public.fn_ca_engine_second_probe_report(jsonb_build_object('read_at', ${at(ago)}, 'reached', ${reached},
    'instance_id', '${instance}', 'uptime_s', 25400, 'elapsed_ms', 300, 'error', 'timed out'), ${at(Math.max(ago - 1, 0))})`);
const alerts = () =>
  psql(
    `SELECT alertname || ' ' || severity || ' ' || status FROM public.operational_alert_events ORDER BY id`
  )
    .split('\n')
    .filter(Boolean);
/** The December 24 shape: failed reads at 0, 15 and 30 seconds. */
const failThrice = () => [30, 15, 0].map((ago) => step(TIMED_OUT, ago));

describe.skipIf(!PG_BIN)('an engine outage needs two places that cannot reach it', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'two-places-'));
    if (isRoot) chmodSync(dir, 0o777);
    socket = scratchPostgresSocket();
    const log = join(dir, 'log');
    asServer(`'${PG_BIN}/initdb' -D '${dir}/data' -U postgres -A trust`);
    showServerLogWhenStartFails(log, () =>
      asServer(
        `'${PG_BIN}/pg_ctl' -D '${dir}/data' -l '${log}' -o "${scratchPostgresListenOptions(socket)}" -w start`
      )
    );
    psql(WORLD);
    psql(SQL);
  }, 60_000);
  afterAll(() => {
    if (!dir) return;
    asServer(`'${PG_BIN}/pg_ctl' -D '${dir}/data' -m immediate stop || true`);
    rmSync(dir, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  });
  beforeEach(() => {
    psql(`TRUNCATE public.operational_alert_events, smarter_private.ca_engine_crash_events, public.hand_history, public.engine_table_leases;
      UPDATE public.test_quiet SET reason = NULL;
      UPDATE smarter_private.ca_hetzner_network_state SET unreachable_alert_id = NULL, unreachable_since = NULL, last_ok_at = clock_timestamp(), blocked = '[]';
      UPDATE smarter_private.ca_engine_second_place SET received_at = NULL, read_at = NULL, reached = NULL, failing_since = NULL, failures = 0,
        path_event_key = NULL, silent_event_key = NULL, installed_at = clock_timestamp();
      UPDATE smarter_private.ca_engine_crash_watch_state SET down_since = NULL, down_failures = 0, down_event_id = NULL, down_alert_id = NULL,
        down_one_path = NULL, down_path_event_key = NULL, pending_resolves = '[]', last_result = NULL, last_ok_at = NULL, uptime_s = NULL, instance_id = NULL;
      INSERT INTO public.hand_history VALUES (clock_timestamp());
      INSERT INTO public.engine_table_leases VALUES ('1-1d622ddf', clock_timestamp());`);
    step(HEALTH, 45);
  });

  it('the install proof leaves nothing behind and holds', () => {
    const proof = /^-- @live-proof: (.+)$/m.exec(SQL)![1];
    expect(psql(`SELECT ${proof}`)).toBe('t');
    expect(alerts()).toEqual([]);
  });

  it('December 24: the Mac still reaches the engine, so one warning names the path and nothing pages', () => {
    mac(true, 10);
    const last = failThrice().at(-1)!;
    expect(last.one_path.failures).toBe(3);
    expect(last).not.toHaveProperty('outage');
    expect(alerts()).toEqual(['EngineProbePathFailed warning firing']);
    expect(psql(`SELECT payload->>'summary' FROM public.operational_alert_events`)).toContain(
      'Only the path from the database host to engine-01'
    );
    step(TIMED_OUT, 0);
    expect(alerts(), 'one warning per episode').toHaveLength(1);
    step(HEALTH, 0);
    expect(alerts()).toEqual([
      'EngineProbePathFailed warning firing',
      'EngineProbePathFailed warning resolved',
    ]);
  });

  it.each([
    ['the second place never reported', () => {}],
    ['the second place cannot reach it either', () => mac(false, 10)],
    ['its last good reading is older than the outage', () => mac(true, 40)],
    ['it reached another process', () => mac(true, 10, '1-other')],
    [
      'hands stopped',
      () => {
        mac(true, 10);
        psql(
          `UPDATE public.hand_history SET created_at = clock_timestamp() - interval '2 minutes'`
        );
      },
    ],
    [
      'the engine stopped renewing its leases',
      () => {
        mac(true, 10);
        psql(
          `UPDATE public.engine_table_leases SET heartbeat_at = clock_timestamp() - interval '40 seconds'`
        );
      },
    ],
  ])(
    '%s: the outage pages on the third read, 30 seconds in, as it did before',
    (_name, arrange) => {
      arrange();
      const [first, second, third] = failThrice();
      expect(first).not.toHaveProperty('outage');
      expect(second).not.toHaveProperty('outage');
      expect(third).toHaveProperty('outage');
      expect(alerts()).toEqual(['EngineUnreachable critical firing']);
    }
  );

  it('a held path becomes an outage the moment the second place fails too, from the original start', () => {
    mac(true, 10);
    failThrice();
    mac(false, 0);
    expect(step(TIMED_OUT, 0)).toHaveProperty('outage');
    expect(alerts()).toEqual([
      'EngineProbePathFailed warning firing',
      'EngineUnreachable critical firing',
      'EngineProbePathFailed warning resolved',
    ]);
    expect(
      Number(
        psql(
          `SELECT extract(epoch FROM detected_at - stopped_at) FROM smarter_private.ca_engine_crash_events`
        )
      )
    ).toBeGreaterThan(28);
  });

  it('the two-minute owner page is held for one path, and not for a real outage or a blocked server', () => {
    const page = () => json(`SELECT public.fn_ca_hetzner_network_watch()`);
    mac(true, 10);
    failThrice();
    psql(
      `UPDATE smarter_private.ca_engine_crash_watch_state SET down_since = clock_timestamp() - interval '3 minutes', last_run_at = clock_timestamp() WHERE watch_key = 'live'`
    );
    expect(page().unreachable_held).toContain('one path failed');
    psql(`UPDATE smarter_private.ca_hetzner_network_state SET blocked = '["club-arena-engine"]'`);
    expect(page()).toHaveProperty('unreachable_raised');
    psql(`UPDATE smarter_private.ca_hetzner_network_state SET blocked = '[]', unreachable_alert_id = NULL, unreachable_since = NULL;
          DELETE FROM public.operational_alert_events;
          UPDATE smarter_private.ca_engine_crash_watch_state SET down_one_path = false WHERE watch_key = 'live'`);
    expect(page()).toHaveProperty('unreachable_raised');
  });

  it("the Mac's own path failing alone for a minute is a warning naming it, never a page", () => {
    for (const ago of [70, 55, 40]) mac(false, ago);
    expect(alerts()).toEqual([]);
    step(HEALTH, 0);
    mac(false, 0);
    expect(alerts()).toEqual(['EngineProbePathFailed warning firing']);
    expect(psql(`SELECT payload->>'summary' FROM public.operational_alert_events`)).toContain(
      'from the ops Mac'
    );
    psql(`SELECT pg_sleep(0.01)`);
    mac(true, 0);
    expect(alerts().at(-1)).toBe('EngineProbePathFailed warning resolved');
  });

  it('a second place that stops reporting is one warning, closed by its next reading', () => {
    const check = () => psql(`SELECT public.fn_ca_engine_crash_watch_selfcheck()`);
    check();
    expect(alerts(), 'an hour to install the Mac side').toEqual([]);
    psql(
      `UPDATE smarter_private.ca_engine_second_place SET received_at = clock_timestamp() - interval '6 minutes', read_at = clock_timestamp() - interval '6 minutes'`
    );
    check();
    check();
    expect(alerts()).toEqual(['EngineSecondProbeSilent warning firing']);
    mac(true, 0);
    expect(alerts().at(-1)).toBe('EngineSecondProbeSilent warning resolved');
  });

  it('the real probe delivers a health report, an error page, a redirect and a dead port as what they are', async () => {
    const db = join(dir, 'db.sh');
    writeFileSync(
      db,
      `#!/bin/sh\nexec '${PG_BIN}/psql' ${psqlArgs().slice(0, -6).join(' ')} -h '${socket}' -p ${SCRATCH_POSTGRES_PORT} -U postgres -d postgres "$@"\n`
    );
    chmodSync(db, 0o755);
    const server = spawn('python3', [
      '-u',
      '-c',
      `
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == '/moved': self.send_response(302); self.send_header('Location', '/health'); self.end_headers(); return
        self.send_response(502 if self.path == '/bad' else 200); self.end_headers()
        self.wfile.write(b'{"uptime": 77.5, "instanceId": "1-abc"}' if self.path == '/health' else b'<html>')
s = http.server.HTTPServer(('127.0.0.1', 0), H); print(s.server_port); s.serve_forever()`,
    ]);
    try {
      const port = await new Promise<string>((done) =>
        server.stdout.once('data', (d) => done(String(d).trim()))
      );
      const read = (url: string) => {
        const r = spawnSync('python3', ['-B', PROBE, '--once'], {
          encoding: 'utf8',
          env: {
            ...env,
            ENGINE_HEALTH_URL: url,
            ENGINE_PROBE_DB: db,
            ENGINE_PROBE_LOG: join(dir, 'probe.log'),
            no_proxy: '*',
          },
        });
        expect(r.status, r.stderr).toBe(0);
        return psql(
          `SELECT concat_ws('|', reached, http_status, instance_id, error) FROM smarter_private.ca_engine_second_place WHERE place = 'ops-mac'`
        );
      };
      expect(read(`http://127.0.0.1:${port}/health`)).toBe('t|200|1-abc');
      expect(read(`http://127.0.0.1:${port}/bad`)).toBe('f|502|HTTP 502');
      expect(read(`http://127.0.0.1:${port}/moved`)).toBe('f|302|HTTP 302');
      expect(read(`http://127.0.0.1:${port}/page`)).toBe('f|200|the body was not JSON');
      expect(read('http://127.0.0.1:1/health')).toMatch(/^f\|.*refused/i);
    } finally {
      server.kill();
    }
  }, 60_000);
});

describe('the two places stay wired', () => {
  const newest = (name: string) => {
    const src = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => readFileSync(join(DIR, f), 'utf8'))
      .filter((s) => s.includes(`FUNCTION public.${name}(`) && s.includes('$function$'))
      .filter((s) => new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`).test(s))
      .at(-1)!;
    const start = src.search(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`));
    return src.slice(start, src.indexOf('$function$;', start));
  };
  it('no later migration drops the second place from a watch', () => {
    const watch = newest('fn_ca_engine_crash_watch_step');
    expect(watch).toContain('ca_engine_second_place_reading(st.down_since, st.instance_id, p_now)');
    expect(watch).toContain('coalesce(v_hand_age < 90, false)');
    expect(newest('fn_ca_hetzner_network_watch')).toContain(
      'cw.down_one_path IS TRUE AND cw.down_event_id IS NULL'
    );
    expect(newest('fn_ca_engine_crash_watch_selfcheck')).toContain(
      'ca_engine_second_place_silence'
    );
  });
  it('the Mac runs it all the time, off Hetzner and off the database host, and setup installs it', () => {
    const plist = readFileSync(
      join(ROOT, 'operations/ops-mac/launchd/com.smarter-poker.engine-second-probe.plist.template'),
      'utf8'
    );
    expect(plist).toContain('<key>KeepAlive</key><true/>');
    const setup = readFileSync(join(ROOT, 'operations/ops-mac/setup.sh'), 'utf8');
    expect(setup).toMatch(/cp \$SRC\/\{[^}]*engine_second_probe\.py/);
    expect(setup).toMatch(/for L in [^\n]*com\.smarter-poker\.engine-second-probe/);
    expect(readFileSync(PROBE, 'utf8')).toMatch(/^EVERY_S = 15$/m);
  });
});
