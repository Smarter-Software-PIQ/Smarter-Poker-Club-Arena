import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  HIS_CLUB,
  migration,
  startOwnerAlertRoute,
  type OwnerAlertRoute,
} from '../helpers/ownerAlertRoute';

/**
 * THE OWNER HEARS ONCE WHEN A PROBLEM HE WAS PAGED ABOUT ENDS, on real
 * isolated PostgreSQL (owner list item 11, Dan, 2026-12-31).
 *
 * The production route, the per game limits (20261231162055) and the all-clear
 * (20261231163639) installed whole, then driven through the minute dispatcher that runs
 * it in production.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DISPATCHER = 'public.sp_ca_minute_watch_dispatcher(boolean)';

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startOwnerAlertRoute('owner-all-clear');
  const dispatcher = migration('20261230193000_');
  const at = dispatcher.indexOf('CREATE OR REPLACE FUNCTION public.sp_ca_minute_watch_dispatcher(');
  const end = dispatcher.indexOf('$function$;', at) + '$function$;'.length;
  const body = dispatcher.slice(at, end);
  // Every step the dispatcher names, as an empty function of its exact signature.
  const steps = [...body.matchAll(/^ {4}'((?:public|smarter_private)\.\w+\([^']*\))'/gm)].map(
    (m) => m[1]
  );
  db.sql(`
    ${steps.map((s) => `CREATE FUNCTION ${s} RETURNS integer LANGUAGE sql AS 'SELECT 0';`).join('\n')}
    ALTER FUNCTION public.fn_ca_bound_outside_snapshots(interval) RENAME TO old_a;
    CREATE FUNCTION public.fn_ca_bound_outside_snapshots(p interval DEFAULT '1 day') RETURNS integer LANGUAGE sql AS 'SELECT 0';
    ${['fn_ca_hetzner_network_watch', 'fn_lightning_alert_sweep']
      .map(
        (f) => `DROP FUNCTION public.${f}(timestamptz);
      CREATE FUNCTION public.${f}(p timestamptz DEFAULT now()) RETURNS integer LANGUAGE sql AS 'SELECT 0';`
      )
      .join('\n')}
    DROP FUNCTION smarter_private.reliability_tick(timestamptz);
    CREATE FUNCTION smarter_private.reliability_tick(p timestamptz DEFAULT now()) RETURNS integer LANGUAGE sql AS 'SELECT 0';
    DROP FUNCTION smarter_private.reliability_runbooks_run(timestamptz, boolean, uuid);
    CREATE FUNCTION smarter_private.reliability_runbooks_run(p timestamptz DEFAULT now(), q boolean DEFAULT false, r uuid DEFAULT NULL) RETURNS integer LANGUAGE sql AS 'SELECT 0';
    CREATE TABLE smarter_private.dispatcher_step_telemetry (watch_name text PRIMARY KEY, signature text, last_ran_at timestamptz, last_ok_at timestamptz,
      last_duration_ms integer, last_error text, consecutive_errors integer DEFAULT 0, updated_at timestamptz);
    CREATE TABLE public.financial_alerts (severity text, source text, message text, context jsonb, resolved boolean DEFAULT false, resolved_at timestamptz, resolution text);
    CREATE TABLE public.wallet_transactions (related_entity_id uuid, category text);
    CREATE TABLE public.poker_diamond_tournament_ledger (tournament_id uuid, kind text, wallet_journal_id uuid);
    CREATE TABLE public.tournament_satellite_awards (tournament_id uuid);
    ${body}`);
  expect(db.image(DISPATCHER)).toBe('94f942179699ad496515a2ff6a3c65c0');
  db.sql(migration('20261231162055_'));
  db.sql(
    `INSERT INTO smarter_private.ca_owner_pages (inbox_id, kind, alert_source, alertname, issue, headline) VALUES (-9, 'dealing', 'x', 'x', 'before', 'x');`
  );
  db.sql(migration('20261231163639_'));
}, 60_000);
afterAll(() => db?.stop());

const sent = () => Number(db.one('SELECT count(*) FROM public.social_messages'));
const bells = () => Number(db.one('SELECT count(*) FROM public.notifications'));
const last = () => db.one('SELECT content FROM public.social_messages ORDER BY id DESC LIMIT 1');
const event = (n: number, extra = '') => {
  db.sql(`INSERT INTO public.tournaments (id, name, club_id, status, started_at, current_players, prize_pool)
            VALUES ('${id(n)}', 'Event ${n}', '${HIS_CLUB}', 'RUNNING', now() - interval '1 hour', 9, 100); ${extra}`);
  return id(n);
};
const alert = (
  key: string,
  tournament: string | null,
  status = 'firing',
  name = 'TournamentRestartLoop'
) =>
  db.sql(
    `SELECT public.fn_record_operational_alert('alertmanager', '${key}', '${name}', '${status}', 'critical', $j$${JSON.stringify(
      {
        alert: {
          labels: tournament ? { tournament_id: tournament } : {},
          annotations: { summary: 'It is stuck.' },
        },
      }
    )}$j$);
     -- The resolved notice stamps the row it closes, as in production.
     UPDATE public.operational_alert_events SET payload = CASE WHEN status = 'resolved'
       THEN payload || jsonb_build_object('resolved_at', clock_timestamp()) ELSE payload - 'resolved_at' END WHERE event_key = '${key}';`
  );
/** The one minute job, as pg_cron runs it. */
const tick = () => {
  const run = JSON.parse(db.one('SELECT public.sp_ca_minute_watch_dispatcher(false)'));
  expect(run.last_error).toBeNull();
};
/** Everything recorded so far happened this much earlier. */
const age = (minutes: number) =>
  db.sql(`UPDATE public.operational_alert_events SET received_at = received_at - interval '${minutes} minutes', last_received_at = last_received_at - interval '${minutes} minutes';
          UPDATE public.operational_alert_events SET payload = payload || jsonb_build_object('resolved_at', (payload->>'resolved_at')::timestamptz - interval '${minutes} minutes') WHERE payload ? 'resolved_at';
          UPDATE smarter_private.ca_owner_pages SET paged_at = paged_at - interval '${minutes} minutes', ended_at = ended_at - interval '${minutes} minutes';
          UPDATE public.tournaments SET ended_at = ended_at - interval '${minutes} minutes';
          UPDATE public.ca_owner_page_state SET last_paged_at = last_paged_at - interval '${minutes} minutes', last_firing_at = last_firing_at - interval '${minutes} minutes', window_started_at = window_started_at - interval '${minutes} minutes';`);

it('adds one step to the existing dispatcher and closes earlier pages in silence', () => {
  expect(db.one(`SELECT public.sp_ca_minute_watch_dispatcher(true) ->> 'missing_count'`)).toBe('0');
  expect(db.one('SELECT bool_and(closed_at IS NOT NULL) FROM smarter_private.ca_owner_pages')).toBe(
    't'
  );
  tick();
  expect([sent(), bells()]).toEqual([0, 0]);
  expect(
    db.one(
      `SELECT consecutive_errors FROM smarter_private.dispatcher_step_telemetry WHERE watch_name = 'ca-owner-all-clear-1m'`
    )
  ).toBe('0');
  expect(
    db.one(
      `SELECT has_function_privilege('authenticated', 'smarter_private.ca_owner_all_clear_tick()', 'EXECUTE')`
    )
  ).toBe('f');
});

it('says once that a paged tournament finished and was paid, ten quiet minutes after it ended', () => {
  const t = event(1);
  alert('a', t);
  age(4);
  // A second signal about the same tournament is still firing.
  alert('b', t, 'firing', 'TournamentDatabaseLaneStarved');
  alert('a', t, 'resolved');
  age(11);
  tick();
  expect(sent()).toBe(1);
  alert('b', t, 'resolved', 'TournamentDatabaseLaneStarved');
  age(9);
  tick();
  expect(sent()).toBe(1);
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED', ended_at = now() - interval '1 minute' WHERE id = '${t}';
          INSERT INTO public.wallet_transactions SELECT '${t}', 'prize' FROM generate_series(1, 3);`);
  age(2);
  tick();
  expect([sent(), bells()]).toEqual([2, 2]);
  expect(last()).toMatch(
    /^ALL CLEAR\nEvent 1 \(Midway Union\) is no longer frozen\. It lasted 15 minutes and ended at \d+:\d\d [AP]M Chicago time\. The tournament finished at \d+:\d\d [AP]M and 3 prizes were paid\.\nOpen: https:\/\/smarter\.poker\/hub\/club-arena\/tournaments\/00000000-0000-4000-8000-000000000001$/
  );
  expect(last()).not.toMatch(/[\u2013\u2014]|fn_|TournamentRestartLoop/);
  tick();
  tick();
  expect([sent(), bells()]).toEqual([2, 2]);
});

it('a problem that comes back inside ten minutes is not over, and one after the all-clear pages again', () => {
  const t = event(2);
  const start = sent();
  alert('c1', t);
  alert('c1', t, 'resolved');
  age(8);
  alert('c2', t); // held: the same tournament inside 30 minutes
  expect(sent()).toBe(start + 1);
  age(20);
  tick();
  expect(sent()).toBe(start + 1);
  alert('c2', t, 'resolved');
  age(11);
  db.sql(`INSERT INTO public.hand_history VALUES ('${t}', now() - interval '5 seconds');`);
  tick();
  expect(sent()).toBe(start + 2);
  expect(last()).toMatch(
    /It lasted 28 minutes .* The tournament is still being played\. Its last hand was \d+ seconds ago\.\n/
  );
  // He was told it is over, so a new freeze is news even inside 30 minutes.
  db.sql(
    `UPDATE smarter_private.ca_owner_pages SET paged_at = now() - interval '12 minutes' WHERE tournament_id = '${t}';`
  );
  alert('c3', t);
  expect(sent()).toBe(start + 3);
});

it('several pages about one problem get one all-clear, and it says when the limit holds the next', () => {
  const t = event(3);
  const start = sent();
  for (const n of [1, 2, 3]) {
    alert(`d${n}`, t);
    age(31);
  }
  expect(sent()).toBe(start + 3);
  for (const n of [1, 2, 3]) alert(`d${n}`, t, 'resolved');
  age(11);
  tick();
  tick();
  expect(sent()).toBe(start + 4);
  expect(last()).toMatch(
    /If it comes back before \d+:\d\d [AP]M you will not get another message about it\. The agents still see it\./
  );
  expect(
    db.one(
      `SELECT count(closed_at) || '/' || count(all_clear_at) FROM smarter_private.ca_owner_pages WHERE tournament_id = '${t}'`
    )
  ).toBe('3/1');
});

it('says nothing about a problem he was not paged about', () => {
  const t = event(4);
  db.sql(
    `UPDATE public.tournaments SET club_id = (SELECT id FROM public.clubs WHERE name = 'POW poker') WHERE id = '${t}';`
  );
  const before = [sent(), bells()];
  alert('e', t);
  alert('e', t, 'resolved');
  age(20);
  tick();
  expect([sent(), bells()]).toEqual(before);
});

it('says plainly when the message was wrong, unpaid or about a cancelled game', () => {
  const over = (n: number, status: string, ended: string) => {
    const t = event(n);
    alert(`f${n}`, t);
    db.sql(
      `UPDATE public.tournaments SET status = '${status}', ended_at = now() ${ended} WHERE id = '${t}';`
    );
    alert(`f${n}`, t, 'resolved');
    age(11);
    tick();
    return last();
  };
  expect(over(5, 'COMPLETED', "- interval '6 minutes'")).toContain(
    'Event 5 (Midway Union) was not frozen. It had already ended when you were messaged, so that message was wrong.'
  );
  expect(over(6, 'COMPLETED', "+ interval '1 second'")).toMatch(
    /is no longer frozen\. It lasted .* and no prize has been paid yet\./
  );
  expect(over(7, 'CANCELLED', "+ interval '1 second'")).toContain(
    'The tournament was cancelled at'
  );
});

it('covers a whole floor problem, and warns that the next one inside three hours is held', () => {
  const start = sent();
  alert('g', null, 'firing', 'EngineDown');
  expect(sent()).toBe(start + 1);
  age(5);
  alert('g', null, 'resolved', 'EngineDown');
  age(11);
  tick();
  expect(sent()).toBe(start + 2);
  expect(last()).toMatch(
    /^ALL CLEAR\n"Game Engine Is Not Answering" is over\. It lasted 5 minutes and ended at .* If it comes back before /
  );
});

it('a money finding closed with no time on it is over from when it was first seen closed', () => {
  const start = sent();
  const row = db.one(
    `SELECT public.fn_record_operational_alert('owner-operational-notifications', 'm', 'financial_incident:7.44 chip drift', 'firing', 'critical', '{"summary":"drift"}')`
  );
  expect(sent()).toBe(start + 1);
  age(40);
  db.sql(`UPDATE public.operational_alert_events SET status = 'resolved' WHERE id = ${row};`);
  tick();
  age(9);
  tick();
  expect(sent()).toBe(start + 1);
  age(2);
  tick();
  expect(sent()).toBe(start + 2);
  expect(last()).toMatch(
    /^ALL CLEAR\n"Money Check Failed" is over\. It lasted 40 minutes [\s\S]*financial-incidents$/
  );
});

it('a send that fails leaves no bell behind, is counted, and is sent next minute', () => {
  const t = event(8);
  alert('h', t);
  alert('h', t, 'resolved');
  age(11);
  const before = [sent(), bells()];
  db.sql('ALTER TABLE public.social_messages RENAME TO gone;');
  const run = JSON.parse(db.one('SELECT public.sp_ca_minute_watch_dispatcher(false)'));
  expect(run.last_error).toContain('no all-clear could be sent');
  db.sql('ALTER TABLE public.gone RENAME TO social_messages;');
  expect([sent(), bells()]).toEqual(before);
  tick();
  expect([sent(), bells()]).toEqual([before[0] + 1, before[1] + 1]);
});
