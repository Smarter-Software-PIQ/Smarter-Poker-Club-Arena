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
 * A FROZEN TOURNAMENT ALERT IS DRILLED EVERY WEEK, on real isolated PostgreSQL
 * (owner order, Dan, 2026-12-30).
 *
 * Builds the owner alert route exactly as production holds it (md5s checked
 * against the images read from production 2026-12-31), installs migration
 * 20261231081035 WHOLE (its probe runs the drill), then runs the drill against
 * a healthy route and against three broken ones. In every case the owner's
 * bell and Messenger receive nothing and no drill alert row remains; a broken
 * route leaves one real alert for the agents.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((f) => f.startsWith('20261231081035_'))!),
  'utf8'
);
const fixture = (name: string) =>
  readFileSync(resolve(ROOT, 'tests/fixtures/alert-route-drill', name), 'utf8');
const OWNER = '47000000-0000-4000-8000-000000000001';
const MIDWAY = 'fade0000-0000-4000-8000-000000000001';
const POW = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';
const KIND = 'public.fn_ca_owner_page_kind(text,text,text)';
const PAGE = 'public.fn_ca_a_real_alert_reaches_the_owner()';

it('drills the real route, sends the owner nothing, and raises a real alert when a hop is broken', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the alert route drill');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'alert-route-drill-'));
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
    for (const name of [
      'fn_ca_owner_page_kind.126a136b.sql',
      'ca_owner_settlement_blocked_subject.sql',
      'fn_ca_a_real_alert_reaches_the_owner.19f8ff8a.sql',
      'fn_record_operational_alerts.sql',
    ])
      sql(`${fixture(name)};`);
    sql(`CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public.operational_alert_events
           FOR EACH ROW EXECUTE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner();`);
    const image = (signature: string) =>
      one(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure))`);
    // What production holds (read from production 2026-12-31).
    expect(image(KIND)).toBe('126a136b9764453b5a352d64c68515e1');
    expect(image(PAGE)).toBe('19f8ff8aa34308ecc8776a6cba8be7ca');

    sql(`
      INSERT INTO public.ca_incident_recipients VALUES ('${OWNER}', 'platform', true, true);
      INSERT INTO public.clubs VALUES ('${MIDWAY}', 'Midway Union', '${OWNER}', NULL), ('${POW}', 'POW poker', gen_random_uuid(), NULL);
      INSERT INTO public.tournaments (id, name, club_id, status, current_players) VALUES
        (gen_random_uuid(), 'Nightly 35K (NLH)', '${MIDWAY}', 'RUNNING', 669),
        (gen_random_uuid(), 'Quickshop Bounty Run', '${POW}', 'RUNNING', 50);
      UPDATE public.tournaments SET created_at = now() + interval '1 minute' WHERE club_id = '${POW}';
    `);
    const state = () =>
      one(`SELECT string_agg(s::text, ';' ORDER BY s.kind) FROM public.ca_owner_page_state s`);
    const reachedOwner = () =>
      one(
        'SELECT (SELECT count(*) FROM public.notifications) + (SELECT count(*) FROM public.social_messages)'
      );
    const drillRows = () =>
      one(
        `SELECT count(*) FROM public.operational_alert_events WHERE event_key LIKE 'alert-route-drill:%'`
      );
    const failures = () =>
      one(
        `SELECT COALESCE(string_agg(concat_ws('|', alertname, severity, status), ';' ORDER BY id), '') FROM public.operational_alert_events WHERE source = 'alert-route-drill'`
      );
    const drill = () => JSON.parse(one('SELECT public.fn_ca_alert_route_drill()'));
    const arm = (result: { results: { arm: string; ok: boolean; note: string }[] }, name: string) =>
      result.results.find((r) => r.arm === name)!;
    const untouched = state();

    // 0. A COPY OF THE SCHEMA WITH NO ROWS (the pre-merge rehearsal): there is
    //    no route to prove, and the migration still installs. Rolled back.
    sql(`BEGIN;
         CREATE TEMP TABLE kept_recipients ON COMMIT DROP AS SELECT * FROM public.ca_incident_recipients;
         CREATE TEMP TABLE kept_state ON COMMIT DROP AS SELECT * FROM public.ca_owner_page_state;
         DELETE FROM public.ca_incident_recipients; DELETE FROM public.ca_owner_page_state;
         DELETE FROM smarter_private.reliability_settings;
         ${MIGRATION.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '')}
         ROLLBACK;`);
    expect(one(`SELECT to_regprocedure('public.fn_ca_alert_route_drill()') IS NULL`)).toBe('t');
    expect(state()).toBe(untouched);

    // 1. THE MIGRATION, whole. Its probe runs the drill on the installed
    //    route and must pass every route arm; the run is unwound.
    sql(MIGRATION);
    expect(
      one(
        `SELECT schedule || '|' || command FROM cron.job WHERE jobname = 'ca-alert-route-drill-weekly'`
      )
    ).toBe('23 16 * * 2|SELECT public.fn_ca_alert_route_drill();');
    expect(one('SELECT count(*) FROM smarter_private.ca_alert_route_drills')).toBe('0');
    expect(one('SELECT count(*) FROM public.operational_alert_events')).toBe('0');
    expect(reachedOwner()).toBe('0');
    expect(state()).toBe(untouched);
    expect(
      one(
        `SELECT has_function_privilege('authenticated', 'public.fn_ca_alert_route_drill()', 'EXECUTE')`
      )
    ).toBe('f');

    // 2. NOTHING FROM ALERTMANAGER IN 24 HOURS. The route arms pass, the
    //    traffic arm fails, and the agents get one real critical alert. The
    //    owner gets nothing: that alert maps to no page kind.
    let result = drill();
    expect(result.pass).toBe(false);
    expect(result.failing).toEqual(['alertmanager_delivered_recently']);
    expect(result.results.map((r: { arm: string }) => r.arm)).toEqual([
      'alertmanager_delivered_recently',
      'kinds_are_mapped',
      'frozen_alert_pages_the_owner',
      'repeat_is_held',
      'warning_is_not_paged',
      'another_clubs_tournament_is_not_paged',
      'knockout_backlog_is_said_plainly',
      'blocked_settlement_is_his_or_silent',
    ]);
    expect(arm(result, 'frozen_alert_pages_the_owner').note).toMatch(
      /^bell to 1 recipient\(s\) and one Messenger message of \d+ characters, then unwound$/
    );
    expect(arm(result, 'another_clubs_tournament_is_not_paged').note).toBe(
      'a tournament of another club left the page state untouched'
    );
    expect(arm(result, 'blocked_settlement_is_his_or_silent').note).toBe(
      'his open games were named and the page was written, then unwound'
    );
    expect(failures()).toBe('AlertRouteDrillFailed|critical|firing');
    expect(
      one(
        `SELECT payload->>'summary' FROM public.operational_alert_events WHERE source = 'alert-route-drill'`
      )
    ).toBe(
      'The weekly drill of the owner alert route failed 1 of 8 checks: alertmanager_delivered_recently. A real frozen tournament alert may not reach the owner. Read smarter_private.ca_alert_route_drills run 2.'
    );
    expect(reachedOwner()).toBe('0');
    expect(drillRows()).toBe('0');
    expect(state()).toBe(untouched);

    // 3. A HEALTHY ROUTE. Alertmanager delivered something an hour ago: every
    //    arm passes, the earlier failure is resolved, and still nothing was
    //    sent to the owner or left behind.
    sql(`INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload, last_received_at)
         VALUES ('alertmanager', 'real-traffic-1', 'ClubArenaFleetNextHandGapPhaseSlow', 'resolved', 'warning', '{}', clock_timestamp() - interval '1 hour');`);
    result = drill();
    expect(result.pass).toBe(true);
    expect(result.failing).toEqual([]);
    expect(failures()).toBe('AlertRouteDrillFailed|critical|resolved');
    expect(one('SELECT count(*) FROM smarter_private.ca_alert_route_drills WHERE pass')).toBe('1');
    expect(reachedOwner()).toBe('0');
    expect(drillRows()).toBe('0');
    expect(state()).toBe(untouched);

    // 4. THE MESSENGER HOP IS BROKEN (no system sender). The bell would still
    //    ring, the Messenger message would not be written: the drill says so.
    sql('UPDATE smarter_private.reliability_settings SET system_sender_id = NULL;');
    result = drill();
    expect(result.failing).toEqual([
      'frozen_alert_pages_the_owner',
      'knockout_backlog_is_said_plainly',
    ]);
    expect(arm(result, 'frozen_alert_pages_the_owner').note).toBe(
      "the owner conversation or the system sender is not set; no Messenger message was written to the owner's conversation"
    );
    expect(failures()).toBe('AlertRouteDrillFailed|critical|firing');
    expect(reachedOwner()).toBe('0');
    sql('UPDATE smarter_private.reliability_settings SET system_sender_id = gen_random_uuid();');

    // 5. THE RECIPIENT IS GONE. Nobody would be told.
    sql('UPDATE public.ca_incident_recipients SET active = false;');
    result = drill();
    expect(result.failing).toContain('frozen_alert_pages_the_owner');
    expect(arm(result, 'frozen_alert_pages_the_owner').note).toContain(
      'there is no senior platform recipient'
    );
    sql('UPDATE public.ca_incident_recipients SET active = true;');

    // 5b. THE OWNER CONVERSATION CANNOT BE READ. A failed check, not an error
    //     that stops the drill.
    sql(`ALTER FUNCTION smarter_private.reliability_owner_conversation() RENAME TO reliability_owner_conversation_ok;
         CREATE FUNCTION smarter_private.reliability_owner_conversation() RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'query returned no rows'; END $$;`);
    result = drill();
    expect(result.failing).toEqual([
      'frozen_alert_pages_the_owner',
      'knockout_backlog_is_said_plainly',
    ]);
    expect(arm(result, 'frozen_alert_pages_the_owner').note).toContain(
      'the owner conversation or the system sender is not set'
    );
    sql(`DROP FUNCTION smarter_private.reliability_owner_conversation();
         ALTER FUNCTION smarter_private.reliability_owner_conversation_ok() RENAME TO reliability_owner_conversation;`);

    // 6. THE MAPPING IS DROPPED by a later rewrite of fn_ca_owner_page_kind.
    sql(`CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind(p_source text, p_alertname text, p_severity text)
           RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN p_alertname = 'PokerSettlementBlocked' THEN 'settlement_blocked' END $$;`);
    result = drill();
    expect(result.failing).toEqual([
      'kinds_are_mapped',
      'frozen_alert_pages_the_owner',
      'repeat_is_held',
      'knockout_backlog_is_said_plainly',
    ]);
    expect(reachedOwner()).toBe('0');
    expect(drillRows()).toBe('0');
    expect(state()).toBe(untouched);
    // One open failure for the agents on the day, however many runs failed.
    expect(
      one(`SELECT count(*) FROM public.operational_alert_events WHERE source = 'alert-route-drill'`)
    ).toBe('1');
    expect(one('SELECT count(*) FROM smarter_private.ca_alert_route_drills')).toBe('6');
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
