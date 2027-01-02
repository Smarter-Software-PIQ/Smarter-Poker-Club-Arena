import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  DRILL,
  HIS_CLUB,
  KIND,
  OTHER_CLUB,
  OWNER,
  PAGE,
  migration,
  newestPageKind,
  startOwnerAlertRoute,
  type OwnerAlertRoute,
} from '../helpers/ownerAlertRoute';
import { goOn } from '../helpers/alertRouteToday';
import { carriedPast } from '../helpers/laterBodies';

/**
 * AN OWNER ALERT IS LIMITED PER GAME, TRIED IN SILENCE FIRST, AND SILENT FOR A
 * GAME AT REST, on real isolated PostgreSQL (owner list, Dan, 2026-12-31).
 *
 * Builds the owner alert route exactly as production held it that morning,
 * shows each fault on it, installs the migration WHOLE (its own probe runs the
 * weekly drill), and replays the same alerts.
 */
const MIGRATION = migration('20261231203636_');
/** The functions the installed route calls, read from its text. */
const ROUTE = MIGRATION.slice(
  MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()'),
  MIGRATION.indexOf('REVOKE EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()')
);
const HELPERS = [
  ...new Set(
    [
      ...ROUTE.replace(/--.*$/gm, '').matchAll(
        /\b((?:smarter_private|public)\.(?:ca|fn|reliability)_\w+)\(/g
      ),
    ].map((m) => m[1])
  ),
].filter((name) => name !== 'public.fn_ca_a_real_alert_reaches_the_owner');
/** The tables it reads or writes itself, from the same text. */
const TABLES = [
  ...new Set(
    [
      ...ROUTE.replace(/--.*$/gm, '').matchAll(
        /\b(?:FROM|JOIN|INTO|UPDATE)\s+((?:smarter_private|public)\.\w+)(?!\w|\()/g
      ),
    ].map((m) => m[1])
  ),
  // The alert's own table: without it there is no alert.
].filter((name) => name !== 'public.operational_alert_events');
const MATRIX = JSON.parse(
  readFileSync(resolve(__dirname, '../fixtures/owner-alert-matrix.json'), 'utf8')
) as { alerts: Record<string, { kind: string } & Record<string, { by: string }>> };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: OwnerAlertRoute;
let seq = 0;
beforeAll(() => {
  db = startOwnerAlertRoute('owner-alert-per-game');
}, 60_000);
afterAll(() => db?.stop());
// A test that fails with a table renamed must not fail the ones after it.
beforeEach(() =>
  db.sql(
    `DO $$ BEGIN IF to_regclass('public.gone') IS NOT NULL THEN ALTER TABLE public.gone RENAME TO ca_owner_page_state; END IF; END $$;`
  )
);

const sent = () => Number(db.one('SELECT count(*) FROM public.social_messages'));
const last = () => db.one('SELECT content FROM public.social_messages ORDER BY id DESC LIMIT 1');
const state = () =>
  db.one(`SELECT string_agg(s::text, ';' ORDER BY s.kind) FROM public.ca_owner_page_state s`);
/** One alert, recorded through the function every producer calls. */
const fire = (source: string, name: string, payload: object = {}) =>
  db.one(
    `SELECT public.fn_record_operational_alert('${source}', 'test-${++seq}', '${name}', 'firing', 'critical', $j$${JSON.stringify(payload)}$j$)`
  );
const frozen = (tournament: string, name = 'TournamentRestartLoop') =>
  fire('alertmanager', name, {
    alert: { labels: { tournament_id: tournament }, annotations: { summary: 'It is stuck.' } },
  });
const event = (n: number, status = 'RUNNING', extra: Record<string, string> = {}) => {
  const row: Record<string, string> = {
    id: `'${id(n)}'`,
    name: `'Event ${n}'`,
    club_id: `'${HIS_CLUB}'`,
    status: `'${status}'`,
    start_time: "now() - interval '1 hour'",
    started_at: "now() - interval '1 hour'",
    ended_at: ['COMPLETED', 'CANCELLED'].includes(status) ? "now() - interval '5 minutes'" : 'NULL',
    current_players: '9',
    ...extra,
  };
  db.sql(
    `INSERT INTO public.tournaments (${Object.keys(row)}) VALUES (${Object.values(row)})
       ON CONFLICT (id) DO UPDATE SET (${Object.keys(row)}) = (${Object.keys(row).map((k) => `EXCLUDED.${k}`)});`
  );
  return id(n);
};
const fresh = (ledger = true) =>
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL,
            pages_in_window = 0, held_since_page = 0, last_subject_key = NULL;
          TRUNCATE smarter_private.ca_table_stall_watch;
          ${ledger ? 'TRUNCATE smarter_private.ca_owner_pages, smarter_private.ca_owner_game_firings;' : ''}`);
const age = (minutes: number, ledger = true) =>
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = last_firing_at - interval '${minutes} minutes',
            last_paged_at = last_paged_at - interval '${minutes} minutes', window_started_at = window_started_at - interval '${minutes} minutes';
          ${ledger ? `UPDATE smarter_private.ca_owner_pages SET paged_at = paged_at - interval '${minutes} minutes'; UPDATE smarter_private.ca_owner_game_firings SET last_firing_at = last_firing_at - interval '${minutes} minutes';` : ''}`);
const blocked = () =>
  fire('alertmanager', 'PokerSettlementBlocked', {
    alert: { annotations: { summary: '3 table settlement(s) remain blocked' } },
  });
/** The game is a private one, waiting for the friends who were invited. */
const invite = (n: number, created = 'now()') =>
  db.sql(
    `INSERT INTO public.private_seat_first_matches (tournament_id, created_at) VALUES ('${id(n)}', ${created}) ON CONFLICT (tournament_id) DO UPDATE SET created_at = EXCLUDED.created_at;`
  );
/** One table of the tournament has stopped, and the table watch shows it. */
const stopTables = (tournament: string) =>
  db.sql(`TRUNCATE smarter_private.ca_table_stall_watch;
          INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES ('${tournament}', 'T1', '${HIS_CLUB}', '${tournament}', 'running') ON CONFLICT DO NOTHING;
          INSERT INTO smarter_private.ca_table_stall_watch (table_id, tournament_id, ms_since_progress) VALUES ('${tournament}', '${tournament}', 90000);`);

/** One stopped table, as the table watch records it. */
const table = (n: number, tournament: string | null = null) => {
  db.sql(
    `INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES ('${id(n)}', 'Table ${n}', '${HIS_CLUB}', ${tournament ? `'${tournament}'` : 'NULL'}, 'running') ON CONFLICT DO NOTHING;`
  );
  return id(n);
};
const stopped = (n: number, tournament: string | null = null, silent = 0, tables = 0) =>
  fire('ca-stall-watch', 'TableStoppedDealing', {
    table_id: table(n, tournament),
    tournament_id: tournament,
    facts: { sibling_tables: tables, sibling_tables_silent: silent, people_waiting: true },
    alert: {
      annotations: {
        summary: `Table ${n} has made no progress for 68 seconds with a player waiting.`,
      },
    },
  });

it('BEFORE: one stopped table holds every other one, and three pages hold them for six hours', () => {
  stopped(601);
  expect(sent()).toBe(1);
  // Another cash table, and another tournament, an hour later: held.
  age(60, false);
  stopped(602);
  stopped(603, event(31));
  expect(sent()).toBe(1);
  // Three pages, each three quiet hours apart, then a fourth table: held.
  for (const n of [604, 605]) {
    age(181, false);
    stopped(n);
  }
  expect(sent()).toBe(3);
  age(200, false);
  stopped(606);
  expect(sent()).toBe(3);
  // A held day of one tournament holds another's the same way.
  const held = (n: number) =>
    fire('ca-stall-watch', 'TournamentDayHeld', { tournament_id: event(n), summary: 'x' });
  held(32);
  held(33);
  expect(sent()).toBe(4);
  fresh(false);
  db.sql('TRUNCATE public.social_messages, public.notifications;');
});

it('BEFORE: three pages about other tournaments hold the next frozen one for six hours', () => {
  expect([PAGE, KIND, DRILL].map(db.image)).toEqual([
    '5a66432cb1f9f554fad7ad8586b6a063',
    '126a136b9764453b5a352d64c68515e1',
    'e689469b6461f94cb5c1b1ea283c4e7a',
  ]);
  for (const n of [1, 2, 3]) {
    frozen(event(n));
    age(60, false);
  }
  expect(sent()).toBe(3);
  // A fourth, different tournament freezes: nothing is sent.
  frozen(event(4));
  expect(sent()).toBe(3);

  // The same limit on a blocked settlement, with another tournament stopped.
  for (const n of [1, 2, 3]) {
    stopTables(id(n));
    blocked();
    age(60, false);
  }
  expect(sent()).toBe(6);
  stopTables(id(4));
  blocked();
  expect(sent()).toBe(6);

  // A newly mapped name reaches him on its first alert; a finished event does
  // too when the alert is not one of the frozen ones; so does a count that is
  // already back to zero.
  fresh(false);
  const over = event(5, 'COMPLETED');
  fire('ca-stall-watch', 'TableStoppedDealing', { tournament_id: over, summary: 'x' });
  expect(sent()).toBe(7);
  fresh(false);
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED', ended_at = now();`);
  fire('alertmanager', 'TournamentNeverStarted', { summary: '1 MTT(s) never started' });
  expect(sent()).toBe(8);
  expect(last()).toContain('It was already clear when this message was written');
  // Two false pages, as on 2026-12-31: their tournament had ended first.
  db.sql(`TRUNCATE public.notifications;`);
});

it('installs whole, reads in the last two days of pages, and grandfathers every mapped name', () => {
  const [a, b] = [event(6, 'COMPLETED'), event(7, 'COMPLETED')];
  db.sql(`INSERT INTO public.notifications (user_id, title, message, created_at, data)
            SELECT '${OWNER}', 'Tournament Is Frozen', 'x', now() - interval '1 minute',
                   jsonb_build_object('source', 'owner-real-alert', 'kind', 'tournament_frozen', 'alert', 'TournamentBustsNotRecorded',
                                      'alert_source', 'alertmanager', 'inbox_id', 900000 + g, 'tournament_id', (ARRAY['${a}', '${b}'])[g])
              FROM generate_series(1, 2) g;`);
  const before = [state(), sent()];
  db.sql(MIGRATION);
  // The probe ran the whole drill and kept nothing.
  expect([state(), sent()]).toEqual(before);
  expect(db.one('SELECT count(*) FROM smarter_private.ca_alert_route_drills')).toBe('0');
  expect(
    db.one(
      `SELECT string_agg(inbox_id || ':' || subject_keys[1] || ':' || (closed_at IS NOT NULL), ',' ORDER BY inbox_id) FROM smarter_private.ca_owner_pages`
    )
  ).toBe(`900001:tournament_frozen:${a}:true,900002:tournament_frozen:${b}:true`);
  // Both were false, so neither counts.
  expect(
    db.one(
      `SELECT m::text FROM smarter_private.ca_owner_games_may_page('tournament_frozen', ARRAY['tournament_frozen:${a}'], clock_timestamp()) m`
    )
  ).toBe('(t,f,0)');
  expect(
    db.one(
      `SELECT count(*) || '/' || count(*) FILTER (WHERE grandfathered AND graduated_at IS NOT NULL) FROM smarter_private.ca_owner_alert_trials`
    )
  ).toBe('39/39');
  for (const table of ['ca_owner_pages', 'ca_owner_alert_trials'])
    expect(
      db.one(`SELECT has_table_privilege('authenticated', 'smarter_private.${table}', 'SELECT')`)
    ).toBe('f');
});

it('what later migrations make of the route is what every test below runs', () => {
  for (const full of [PAGE.replace('()', ''), ...HELPERS]) {
    const [schema, name] = full.split('.');
    const installed = db.one(`SELECT string_agg(pg_get_functiondef(p.oid), '|') FROM pg_proc p
      WHERE p.proname = '${name}' AND p.pronamespace = '${schema}'::regnamespace`);
    expect(installed, full).not.toBe('');
    const now = carriedPast('20261231203636', name, installed);
    if (now !== installed) db.sql(`${now};`);
  }
  // A name mapped later has had its silent day too. How a day runs is the test of BrandNewAlert.
  db.sql(`INSERT INTO smarter_private.ca_owner_alert_trials (source, alertname, kind, graduated_at)
    SELECT a.source, a.alertname, a.kind, now() FROM smarter_private.ca_owner_page_alerts() a ON CONFLICT DO NOTHING;`);
});

it('another frozen tournament pages at once, however many pages there were today', () => {
  fresh();
  const start = sent();
  for (const n of [1, 2, 3, 4]) frozen(event(n));
  // Two that take turns are each held to their own 30 minutes.
  for (const n of [1, 2, 1, 2]) frozen(id(n), 'TournamentDatabaseLaneStarved');
  expect(sent()).toBe(start + 4);
  age(11);
  frozen(event(8));
  expect(sent()).toBe(start + 5);
  age(18);
  frozen(id(1));
  expect(sent()).toBe(start + 5);
  age(2);
  frozen(id(1));
  expect(sent()).toBe(start + 6);
});

it('the same tournament is still protected from flapping', () => {
  fresh();
  const flapping = event(9);
  const start = sent();
  for (let i = 0; i < 3; i++) {
    frozen(flapping);
    age(31);
  }
  expect(sent()).toBe(start + 3);
  frozen(flapping);
  expect(sent()).toBe(start + 3);
  age(300);
  frozen(flapping);
  expect(sent()).toBe(start + 3);
  // Six hours after the last page it may be said again.
  age(40);
  frozen(flapping);
  expect(sent()).toBe(start + 4);
  expect(
    db.one(
      `SELECT data->>'pages_in_24h' FROM public.notifications ORDER BY created_at DESC LIMIT 1`
    )
  ).toBe('4');
});

it('a page about a tournament that had already ended counts toward no limit', () => {
  fresh();
  const target = event(10);
  db.sql(`INSERT INTO smarter_private.ca_owner_pages (inbox_id, kind, alert_source, alertname, issue, subject_keys, tournament_id, headline, paged_at)
            SELECT 800000 + g, 'tournament_frozen', 'alertmanager', 'x', 'x', ARRAY['tournament_frozen:${target}'], '${target}', 'x', now() - g * interval '5 minutes'
              FROM generate_series(1, 3) g;`);
  const verdict = () =>
    db.one(
      `SELECT m::text FROM smarter_private.ca_owner_games_may_page('tournament_frozen', ARRAY['tournament_frozen:${target}'], clock_timestamp()) m`
    );
  expect(verdict()).toBe('(f,t,3)');
  db.sql(
    `UPDATE public.tournaments SET status = 'COMPLETED', ended_at = now() - interval '1 hour' WHERE id = '${target}';`
  );
  expect(verdict()).toBe('(t,f,0)');
  // Ending after he was told does not make the page false.
  db.sql(`UPDATE public.tournaments SET ended_at = now() WHERE id = '${target}';`);
  expect(verdict()).toBe('(f,t,3)');
});

it('a blocked settlement is limited per game, and a storm about the same games stays one message', () => {
  fresh();
  const start = sent();
  for (const n of [1, 2, 3, 4]) {
    stopTables(event(n));
    blocked();
  }
  expect(sent()).toBe(start + 4);
  // 2026-12-30: it cleared and fired again within a minute, over and over.
  for (let i = 0; i < 6; i++) blocked();
  expect(sent()).toBe(start + 4);
  // The watch shows nothing at this second: still the same storm.
  db.sql('TRUNCATE smarter_private.ca_table_stall_watch;');
  blocked();
  expect(sent()).toBe(start + 4);
  // The same tournament is limited to three a day like any other.
  fresh();
  stopTables(id(4));
  for (let i = 0; i < 5; i++) {
    blocked();
    age(31);
  }
  expect(sent()).toBe(start + 7);
  // Cash tables are one game together.
  fresh();
  db.sql(`INSERT INTO public.tables (id, name, club_id, status) VALUES ('${id(901)}', 'NLH 1/2', '${HIS_CLUB}', 'running'), ('${id(902)}', 'PLO 1/2', '${HIS_CLUB}', 'running');
          INSERT INTO smarter_private.ca_table_stall_watch (table_id, ms_since_progress) VALUES ('${id(901)}', 90000);`);
  blocked();
  db.sql(`UPDATE smarter_private.ca_table_stall_watch SET table_id = '${id(902)}';`);
  blocked();
  expect(sent()).toBe(start + 8);
});

it('another stopped table or tournament pages at once, and the same one is protected', () => {
  fresh();
  const start = sent();
  for (const n of [601, 602, 604, 605]) stopped(n);
  expect(sent()).toBe(start + 4);
  stopped(603, event(31));
  expect(sent()).toBe(start + 5);
  expect(last()).toContain('TABLE STOPPED DEALING\nTable 603 (Midway Union) has stopped');
  // The same table that keeps firing is one episode, however long it lasts,
  // until the twelve hour reminder.
  for (let i = 0; i < 7; i++) {
    age(100);
    stopped(601);
  }
  expect(sent()).toBe(start + 5);
  age(21);
  stopped(601);
  expect(sent()).toBe(start + 6);
  // Three quiet hours are a new episode; the fourth page in a day waits, and
  // another table does not wait with it.
  age(181);
  stopped(601);
  expect(sent()).toBe(start + 7);
  age(181);
  stopped(601);
  expect(sent()).toBe(start + 7);
  stopped(602);
  expect(sent()).toBe(start + 8);
});

it('many tables of one tournament are one message with the count', () => {
  fresh();
  const start = sent();
  const t = event(34);
  for (let n = 610; n < 620; n++) stopped(n, t, 9, 83);
  expect(sent()).toBe(start + 1);
  expect(last()).toBe(
    [
      '10 TABLES STOPPED DEALING',
      'Event 34 (Midway Union): 10 of its 84 tables have dealt no hand for over a minute, and a real player is waiting.',
      `Open: https://smarter.poker/hub/club-arena/tournaments/${t}`,
    ].join('\n')
  );
  // The other signal about the same tournament is the same problem.
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED' WHERE id <> '${t}';`);
  fire('alertmanager', 'MttPlayStopped', { summary: 'x' });
  expect(sent()).toBe(start + 1);
  // A second tournament that stops is another one, even in the same alert.
  event(35);
  fire('alertmanager', 'MttPlayStopped', { summary: 'x' });
  expect(sent()).toBe(start + 2);
  expect(last()).toContain('2 TOURNAMENTS STOPPED DEALING');
});

it('alerts about the whole floor share one subject, and hold no game', () => {
  fresh();
  const start = sent();
  for (const name of ['EngineDown', 'EngineScrapeDown', 'EngineHandsStopped', 'MttFleetNotDealing'])
    fire('alertmanager', name, { summary: `${name} says so` });
  expect(sent()).toBe(start + 1);
  stopped(601);
  expect(sent()).toBe(start + 2);
});

it('one restart is called one restart, and a number is the one the detector sent', () => {
  // The list that keeps these bells off the phone, by title.
  const MIGRATION_OF_THE_TITLES = migration('_a_restart_is_named_for_what_happened.sql').match(
    /\$n3\$(.*?)\$n3\$/s
  )![1];
  const headline = (name: string, payload: object, source = 'alertmanager') => {
    fresh();
    const before = sent();
    fire(source, name, payload);
    expect(sent()).toBe(before + 1);
    expect(MIGRATION_OF_THE_TITLES).toContain(
      `'${db.one('SELECT title FROM public.notifications ORDER BY created_at DESC LIMIT 1')}',`
    );
    return last().split('\n')[0];
  };
  const restarted = (restarts?: string) =>
    headline('EngineRestartedOutsideTheBreak', {
      alert: { annotations: { summary: 'The engine restarted', ...(restarts && { restarts }) } },
    });
  expect(restarted()).toBe('THE ENGINE RESTARTED');
  for (const odd of ['1', '0', 'many', '1.5']) expect(restarted(odd)).toBe('THE ENGINE RESTARTED');
  expect(restarted('3')).toBe('THE ENGINE RESTARTED 3 TIMES');
  const storm = (summary: string) =>
    headline('ClubArenaEngineKillStorm', { original_event: { summary } }, 'engine-alerts-backfill');
  expect(storm('63 engine kills in 15min on 63 tables across 9 tournaments')).toBe(
    '63 TABLE RESTARTS IN 15 MINUTES'
  );
  expect(storm('Kills are high')).toBe('TABLES KEEP RESTARTING');
  expect(headline('TablesAreReloadingThemselves', { summary: 'x' })).toBe(
    'TABLES ARE RELOADING THEMSELVES'
  );
  // The same limit as before: the kind is told once.
  const told = sent();
  fire('alertmanager', 'EngineRestartedOutsideTheBreak', {
    alert: { annotations: { summary: 'The engine restarted', restarts: '2' } },
  });
  expect(sent()).toBe(told);
});

it('a late start is sent once until the 12 hour reminder, and another late event at once', () => {
  fresh();
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED';`);
  const late = (n: number) =>
    event(n, 'REGISTERING', { started_at: 'NULL', start_time: "now() - interval '50 minutes'" });
  const say = () => fire('alertmanager', 'TournamentNeverStarted', { summary: '1 late' });
  const start = sent();
  late(36);
  say();
  age(300);
  say();
  expect(sent()).toBe(start + 1);
  late(37);
  say();
  expect(sent()).toBe(start + 2);
  // One of them starting leaves nothing new to say.
  event(36);
  say();
  expect(sent()).toBe(start + 2);
  age(721);
  say();
  expect(sent()).toBe(start + 3);
  // It starts, and then stops dealing: that is a different problem.
  event(37);
  fire('alertmanager', 'MttPlayStopped', { summary: 'x' });
  expect(sent()).toBe(start + 4);
});

it('a held tournament day never holds another', () => {
  fresh();
  const start = sent();
  for (const n of [32, 33, 32])
    fire('ca-stall-watch', 'TournamentDayHeld', { tournament_id: event(n), summary: 'x' });
  expect(sent()).toBe(start + 2);
});

it('a newly mapped alert name is tried in silence, reaches him only after a clean day, and is never lost', () => {
  fresh();
  const mapped = db.one(`SELECT pg_get_functiondef('${KIND}'::regprocedure)`);
  db.sql(
    `${mapped.replace("WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TableStoppedDealing'", "WHEN p_source = 'alertmanager' AND p_alertname = 'BrandNewAlert' AND p_severity = 'critical' THEN 'tournament_frozen'\n    WHEN p_source = 'ca-stall-watch' AND p_alertname = 'TableStoppedDealing'")};`
  );
  const trial = () =>
    db.one(
      `SELECT concat_ws('/', firings, unjudged, false_alarms, graduated_at IS NOT NULL) FROM smarter_private.ca_owner_alert_trials WHERE alertname = 'BrandNewAlert'`
    );
  const later = (hours: number) =>
    db.sql(
      `UPDATE smarter_private.ca_owner_alert_trials SET started_at = started_at - interval '${hours} hours', first_started_at = first_started_at - interval '${hours} hours', last_firing_at = last_firing_at - interval '${hours} hours' WHERE alertname = 'BrandNewAlert';`
    );
  const judge = (wrong: boolean, evidence = 'read the engine log for the event') =>
    db.one(
      `SELECT smarter_private.ca_owner_alert_trial_verdict('alertmanager', 'BrandNewAlert', ${wrong}, '${evidence}', 'agent')`
    );
  const start = sent();
  const untouched = state();
  // The hourly watch tells the agents within the hour, once, and not him.
  const heard = () =>
    db.one(
      `SELECT string_agg(event_key || '=' || status, ',') FROM public.operational_alert_events WHERE alertname = 'OwnerAlertOnTrial'`
    );
  const watch = () => db.one('SELECT public.fn_ca_guard_defs_watch()');
  watch();
  watch();
  expect(heard()).toBe('owner-alert-on-trial:alertmanager:BrandNewAlert=firing');
  expect([sent(), trial()]).toEqual([start, '']);
  // The drill names it before it ever fires.
  expect(
    db.one(
      `SELECT r->>'note' FROM jsonb_array_elements(public.fn_ca_alert_route_drill()->'results') r WHERE r->>'arm' = 'new_alert_trials_are_moving'`
    )
  ).toBe('BrandNewAlert (alertmanager) is mapped to the owner and has no trial record');

  // No trial record: agents only, on the record, and it says why.
  const row = frozen(event(11), 'BrandNewAlert');
  expect([sent(), state(), trial()]).toEqual([start, untouched, '1/1/0/f']);
  expect(
    db.one(
      `SELECT status || ':' || (payload#>>'{owner_trial,held_from_owner}') FROM public.operational_alert_events WHERE id = ${row}`
    )
  ).toBe('firing:true');
  // A day on, nobody has said whether it was right: still agents only.
  later(25);
  frozen(id(11), 'BrandNewAlert');
  expect(sent()).toBe(start);
  // Wrong: the day starts again.
  expect(() => judge(true, 'no')).toThrow();
  judge(true);
  expect(trial()).toBe('2/0/1/f');
  later(23);
  frozen(id(11), 'BrandNewAlert');
  judge(false);
  expect(sent()).toBe(start);
  // A finished tournament is a false alarm without anybody asking.
  frozen(event(12, 'COMPLETED'), 'BrandNewAlert');
  expect(trial()).toBe('4/0/2/f');
  // Never graduating is heard by the agents.
  later(20);
  db.sql(
    `UPDATE smarter_private.ca_owner_alert_trials SET first_started_at = now() - interval '4 days' WHERE alertname = 'BrandNewAlert';`
  );
  const drill = JSON.parse(db.one('SELECT public.fn_ca_alert_route_drill()'));
  expect(drill.failing).toContain('new_alert_trials_are_moving');
  expect(
    db.one(
      `SELECT status FROM public.operational_alert_events WHERE source = 'alert-route-drill' ORDER BY id DESC LIMIT 1`
    )
  ).toBe('firing');
  // A clean day: the next one reaches him, and so does every one after.
  later(5);
  frozen(id(11), 'BrandNewAlert');
  expect(sent()).toBe(start + 1);
  expect(trial()).toBe('5/0/2/t');
  expect(heard()).toContain('=firing');
  watch();
  expect(heard()).toBe('owner-alert-on-trial:alertmanager:BrandNewAlert=resolved');
  // A watch of the trials that breaks never stops the guard watch.
  db.sql('ALTER FUNCTION smarter_private.ca_owner_alert_trial_watch(text) RENAME TO gone;');
  expect(watch()).toBe('0');
  db.sql('ALTER FUNCTION smarter_private.gone(text) RENAME TO ca_owner_alert_trial_watch;');
  frozen(event(13), 'BrandNewAlert');
  expect(sent()).toBe(start + 2);
  // A trial that cannot be read costs no page.
  db.sql('ALTER TABLE smarter_private.ca_owner_alert_trials RENAME TO gone;');
  frozen(event(14));
  expect(sent()).toBe(start + 3);
  db.sql(`ALTER TABLE smarter_private.gone RENAME TO ca_owner_alert_trials;
          DELETE FROM smarter_private.ca_owner_alert_trials WHERE alertname = 'BrandNewAlert'; ${mapped};`);
});

it('a storm is five messages and one summary, and nothing in it is hidden', () => {
  fresh();
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED';`);
  const start = sent();
  // Forty of his cash tables stop at the same moment.
  for (let n = 700; n < 740; n++) stopped(n);
  expect(sent()).toBe(start + 6);
  expect(last()).toMatch(/^40 GAMES HAVE STOPPED\nThese raised alerts close together/);
  // The names that fit are said and the rest are counted.
  const named = (last().match(/Table \d+ \(Midway Union\)/g) ?? []).length;
  expect(named).toBeGreaterThan(30);
  expect(last()).toContain(
    named === 40 ? '. Any other one' : `; and ${40 - named} more. Any other one`
  );
  expect(last()).toContain('Table 739 (Midway Union)');
  expect(last()).toMatch(/\nOpen: https:\/\/smarter\.poker\/hub\/club-arena$/);
  expect(last().length).toBeLessThanOrEqual(2000);
  // The bell says the same.
  expect(
    db.one(`SELECT count(*) || ':' || count(*) FILTER (WHERE message LIKE '40 Games Have Stopped%' AND message LIKE '%Table 739%')
              FROM public.notifications WHERE created_at > now() - interval '5 minutes' AND data->>'inbox_id' IN (SELECT inbox_id::text FROM smarter_private.ca_owner_pages)`)
  ).toBe('6:1');
  // One about the whole floor is never put in a summary.
  fire('alertmanager', 'EngineDown', { summary: 'The engine is down' });
  expect(sent()).toBe(start + 7);
  expect(last()).toContain('The engine is down');

  // Ten minutes on, a table that was only added is not taken as told. The next
  // message names it with the others, and a new one is held by nothing but
  // that message.
  age(11);
  stopped(701);
  expect(sent()).toBe(start + 7);
  stopped(720);
  expect(sent()).toBe(start + 8);
  expect(last()).toMatch(/^3[4-6] GAMES HAVE STOPPED\n/);
  expect(last()).toContain('one message: Table 720 (Midway Union)');
  stopped(745);
  expect(sent()).toBe(start + 8);
  expect(last()).toContain('one message: Table 745 (Midway Union)');
  // The storm is over: a new table pages by itself.
  age(31);
  stopped(746);
  expect(sent()).toBe(start + 9);
  expect(last()).toContain('TABLE STOPPED DEALING\nTable 746');
}, 60_000);

it('a tournament added to a summary pages by itself after ten minutes, and each kind has its own count', () => {
  fresh();
  const start = sent();
  for (let n = 50; n < 57; n++) frozen(event(n));
  expect(sent()).toBe(start + 6);
  expect(last()).toMatch(/^7 TOURNAMENTS ARE FROZEN\n/);
  for (let n = 50; n < 57; n++) expect(last()).toContain(`Event ${n} (Midway Union)`);
  // Another kind is not held by it.
  fire('ca-stall-watch', 'TournamentDayHeld', { tournament_id: event(58), summary: 'x' });
  expect(sent()).toBe(start + 7);
  expect(last()).not.toContain('CLOSE TOGETHER');
  age(9);
  frozen(id(56));
  expect(sent()).toBe(start + 7);
  age(2);
  // Event 55 was in the summary's own message; 56 was only added.
  frozen(id(55));
  expect(sent()).toBe(start + 7);
  frozen(id(56));
  expect(sent()).toBe(start + 8);
  expect(last()).toMatch(/^TOURNAMENT IS FROZEN\n/);
  // A new one straight after the window, too.
  frozen(event(59));
  expect(sent()).toBe(start + 9);
  // A summary that is in neither place is not relied on.
  fresh();
  for (let n = 50; n < 56; n++) frozen(event(n));
  const six = sent();
  db.sql(
    `UPDATE public.social_messages SET request_id = NULL; UPDATE public.notifications SET data = '{}';`
  );
  frozen(id(57));
  expect(sent()).toBe(six + 1);
});

it('two alerts about one tournament at the same moment are one page', async () => {
  fresh();
  const t = event(60);
  const start = sent();
  // The first holds the page state while the second arrives and waits.
  const alert = (key: string, hold = '') => `BEGIN;
    ${hold}
    SELECT public.fn_record_operational_alert('alertmanager', '${key}', 'TournamentRestartLoop', 'firing', 'critical', '{"tournament_id": "${t}", "summary": "stuck"}');
    COMMIT;`;
  const first = db.session(
    alert(
      'race-1',
      `SELECT 1 FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen' FOR UPDATE; SELECT pg_sleep(1.5);`
    )
  );
  await new Promise((r) => setTimeout(r, 500));
  await Promise.all([first, db.session(alert('race-2'))]);
  expect(sent()).toBe(start + 1);
  expect(
    db.one(
      `SELECT held_since_page FROM public.ca_owner_page_state WHERE kind = 'tournament_frozen'`
    )
  ).toBe('1');
});

it('a closed cash table is silent only when nobody holds a seat at it', () => {
  fresh();
  const start = sent();
  db.sql(`INSERT INTO public.tables (id, name, club_id, status) VALUES ('${id(750)}', 'Table 750', '${HIS_CLUB}', 'closed');
          INSERT INTO public.table_seats (table_id, left_at) VALUES ('${id(750)}', now());`);
  stopped(750);
  expect(sent()).toBe(start);
  db.sql(`INSERT INTO public.table_seats (table_id) VALUES ('${id(750)}');`);
  stopped(750);
  expect(sent()).toBe(start + 1);
});

it('a game short of its players is silent only while nobody is owed a start or a refund', () => {
  const short = (n: number, start_time: string) =>
    event(n, 'REGISTERING', {
      started_at: 'NULL',
      start_time,
      current_players: '1',
      min_players: '3',
    });
  const pages = () => {
    fresh();
    const before = sent();
    frozen(id(61));
    return sent() - before;
  };
  // A public board: silent until its promised start, two minutes of grace.
  short(61, "now() + interval '3 minutes'");
  expect(pages()).toBe(0);
  short(61, "now() - interval '1 minute'");
  expect(pages()).toBe(0);
  short(61, "now() - interval '3 minutes'");
  expect(pages()).toBe(1);
  short(61, 'NULL');
  expect(pages()).toBe(1);
  // A private game waits for its friends until its refund is overdue.
  invite(61, "now() - interval '170 minutes'");
  expect(pages()).toBe(0);
  invite(61, "now() - interval '181 minutes'");
  expect(pages()).toBe(1);
  // From the first seat, when there is one.
  db.sql(`INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES ('${id(751)}', 'T', '${HIS_CLUB}', '${id(61)}', 'waiting');
          INSERT INTO public.table_seats (table_id, joined_at) VALUES ('${id(751)}', now() - interval '20 minutes');`);
  expect(pages()).toBe(0);
  db.sql(
    `UPDATE public.private_seat_first_matches SET status = 'closed' WHERE tournament_id = '${id(61)}';`
  );
  expect(pages()).toBe(1);
});

/** The page state cannot be read, so every alert takes the plain page. */
const routeBroken = (run: () => unknown) => {
  db.sql('ALTER TABLE public.ca_owner_page_state RENAME TO gone;');
  try {
    return run();
  } finally {
    db.sql('ALTER TABLE public.gone RENAME TO ca_owner_page_state;');
  }
};
/** An alert row written without the function that also tells the agents. */
const record = (source: string, name: string, payload: object) =>
  db.sql(
    `INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('${source}', 'test-${++seq}', '${name}', 'firing', 'critical', '${JSON.stringify(payload)}');`
  );
/** What he was sent before this moment is this much older. */
const older = (minutes: number) =>
  db.sql(`UPDATE public.social_messages SET created_at = created_at - interval '${minutes} minutes';
          UPDATE public.notifications SET created_at = created_at - interval '${minutes} minutes';`);
const told = () =>
  Number(
    db.one(
      `SELECT (SELECT count(*) FROM public.social_messages) + (SELECT count(*) FROM public.notifications WHERE title <> 'x')`
    )
  );
/** For each function the route calls: an alert during which it is called. */
const CALLED: Record<string, () => unknown> = Object.fromEntries([
  ...[
    'public.fn_ca_owner_page_kind',
    'smarter_private.ca_owner_alert_trial_passed',
    'smarter_private.ca_owner_alert_game_at_rest',
    'smarter_private.ca_owner_games_may_page',
    'smarter_private.ca_owner_page_storm',
    'smarter_private.ca_owner_alert_subject',
    'smarter_private.ca_owner_alert_issue',
    'smarter_private.reliability_owner_conversation',
    'public.fn_raise_notification',
    'public.fn_send_message_once',
  ].map((name) => [name, () => frozen(event(70))]),
  [
    'public.fn_ca_stall_watch_confirms_people_stuck',
    () => event(71) && fire('alertmanager', 'MttPlayStopped', { summary: 'x' }),
  ],
  ...[
    'smarter_private.ca_owner_dealing_game_keys',
    'smarter_private.ca_owner_games_fired',
    'smarter_private.ca_owner_tournament_tables_subject',
  ].map((name) => [name, () => stopped(760, event(72), 3, 9)]),
  ...[
    'smarter_private.ca_owner_settlement_blocked_subject',
    'smarter_private.ca_owner_stopped_game_keys',
  ].map((name) => [name, () => (stopTables(event(73)), blocked())]),
  [
    'smarter_private.ca_owner_summary_adds',
    () => {
      // A summary is fresh, so this alert would have been added to it.
      db.sql(
        `INSERT INTO public.notifications (user_id, title, message, data) VALUES ('${OWNER}', 'x', 'x', '{"source": "owner-real-alert", "inbox_id": 700001}');`
      );
      db.sql(`INSERT INTO smarter_private.ca_owner_pages (inbox_id, kind, alert_source, alertname, issue, headline, games)
                VALUES (700001, 'tournament_frozen', 'x', 'x', 'x', 'x', ARRAY['x']);`);
      frozen(event(74));
    },
  ],
  // Only the plain page asks these, so the route itself is broken as well.
  ['smarter_private.ca_club_is_the_owners', () => routeBroken(() => frozen(event(75)))],
  [
    'public.fn_record_operational_alert',
    () => {
      // It is called only when no such alert is open.
      db.sql(
        `UPDATE public.operational_alert_events SET status = 'resolved' WHERE alertname = 'OwnerAlertRouteBroken';`
      );
      routeBroken(() =>
        record('alertmanager', 'TournamentRestartLoop', { tournament_id: event(75) })
      );
    },
  ],
]);

it('no function the route calls can cost him a page', () => {
  // A function the route starts to call needs its own case here.
  expect(Object.keys(CALLED).sort()).toEqual([...HELPERS].sort());
  for (const [name, alert] of Object.entries(CALLED)) {
    const at = name.indexOf('.');
    const whole = db.one(
      `SELECT string_agg(pg_get_functiondef(oid), E';\\n') || ';' FROM pg_proc WHERE pronamespace = '${name.slice(0, at)}'::regnamespace AND proname = '${name.slice(at + 1)}'`
    );
    // The same signature, with a body that fails and leaves a mark that it ran.
    const broken = (code: string) =>
      whole
        .replace(/ LANGUAGE \w+/, ' LANGUAGE plpgsql')
        .replace(/\n (?:IMMUTABLE|STABLE)/, '\n VOLATILE')
        .replace(
          /AS (\$\w*\$)[\s\S]*?\1/,
          () =>
            `AS $broken$ BEGIN PERFORM nextval('public.broken_calls'); RAISE EXCEPTION 'broken' USING ERRCODE = '${code}'; END $broken$`
        );
    db.sql(
      `CREATE SEQUENCE IF NOT EXISTS public.broken_calls; SELECT setval('public.broken_calls', 1, false); ${broken('42703')}`
    );
    fresh();
    older(1500);
    const before = told();
    alert();
    const [after, ran] = [told(), db.one('SELECT is_called FROM public.broken_calls')];
    expect(ran, `${name} was called`).toBe('t');
    expect(after, `${name} failed and the page was lost`).toBeGreaterThan(before);
    // An error a retry can cure still reaches the writer of the alert.
    db.sql(broken('40001'));
    fresh();
    older(1500);
    expect(alert, `${name} with a serialization failure`).toThrow();
    db.sql(whole);
  }
  // The functions are whole again, and one page is one message.
  fresh();
  const before = sent();
  frozen(event(76));
  expect(sent()).toBe(before + 1);
}, 120_000);

it('a route that breaks anywhere else sends a plain page, once, and only for his clubs', () => {
  fresh();
  const start = sent();
  db.sql('ALTER TABLE public.ca_owner_page_state RENAME TO gone;');
  frozen(event(77));
  expect(sent()).toBe(start + 1);
  expect(last()).toBe(
    `TOURNAMENT IS FROZEN\nIt is stuck. [tournament ${id(77).slice(0, 8)}]\nOpen: https://smarter.poker/hub/club-arena`
  );
  expect(
    db.one(
      `SELECT count(*) FROM public.notifications WHERE data->>'plain' = 'true' AND title = 'Tournament Is Frozen'`
    )
  ).not.toBe('0');
  // The same one again, and one of another club: nothing.
  frozen(id(77));
  frozen(event(78, 'RUNNING', { club_id: `'${OTHER_CLUB}'` }));
  expect(sent()).toBe(start + 1);
  // A flood of them stops at five in ten minutes, with the bell emptied too.
  db.sql('TRUNCATE public.notifications;');
  for (let n = 80; n < 89; n++) frozen(event(n));
  expect(sent()).toBe(start + 5);
  db.sql('ALTER TABLE public.gone RENAME TO ca_owner_page_state;');
  // A kind with no state yet starts one.
  db.sql(`DELETE FROM public.ca_owner_page_state WHERE kind = 'stage_held';`);
  fire('ca-stall-watch', 'TournamentDayHeld', { tournament_id: event(79), summary: 'x' });
  expect(sent()).toBe(start + 6);
});

it('no alert reads every tournament or every table, in a storm or when the route breaks', async () => {
  // Production holds a million of each. With sequential scans refused, one is
  // counted only where no index can answer the question.
  const scans = async (alerts: string) =>
    (
      await db.session(`SET enable_seqscan = off; BEGIN; ${alerts}
        SELECT string_agg(relname || '=' || seq_scan, ',' ORDER BY relname) FROM pg_stat_xact_user_tables WHERE relname IN ('tables', 'tournaments'); ROLLBACK;`)
    )
      .split('\n')
      .pop();
  const say = (n: number, name: string, payload: object) =>
    `SELECT public.fn_record_operational_alert('${name === 'TableStoppedDealing' ? 'ca-stall-watch' : 'alertmanager'}', 'scan-${name}-${n}', '${name}', 'firing', 'critical', '${JSON.stringify(payload)}');`;
  fresh();
  const events = Array.from({ length: 8 }, (_, n) => event(90 + n));
  const tables = Array.from({ length: 8 }, (_, n) => table(770 + n));
  const storm = [
    ...events.map((tournament_id, n) => say(n, 'TournamentRestartLoop', { tournament_id })),
    ...tables.map((table_id, n) => say(n, 'TableStoppedDealing', { table_id })),
  ].join('\n');
  expect(await scans(storm)).toBe('tables=0,tournaments=0');
  // After the ten minutes: the read of the games that were only added.
  const waiting = `UPDATE smarter_private.ca_owner_pages SET paged_at = paged_at - interval '11 minutes';`;
  expect(
    await scans(
      `${storm} ${waiting} ${say(99, 'TournamentRestartLoop', { tournament_id: event(98) })}`
    )
  ).toBe('tables=0,tournaments=0');
  expect(await scans(`ALTER TABLE public.ca_owner_page_state RENAME TO gone; ${storm}`)).toBe(
    'tables=0,tournaments=0'
  );
});

it('no table the route reads can cost him a page, or cost the alert its row', () => {
  expect(TABLES.length).toBeGreaterThanOrEqual(10);
  const rows = () => Number(db.one(`SELECT count(*) FROM public.operational_alert_events`));
  const alerts: Record<string, () => unknown> = {
    'a frozen tournament': () =>
      record('alertmanager', 'TournamentRestartLoop', { tournament_id: id(100) }),
    'a stopped table': () => record('ca-stall-watch', 'TableStoppedDealing', { table_id: id(780) }),
    money: () =>
      record('owner-operational-notifications', 'financial_incident:drift', { summary: 'x' }),
  };
  event(100);
  table(780);
  for (const name of TABLES)
    for (const [what, alert] of Object.entries(alerts))
      for (const plain of [false, true]) {
        if (plain && name === 'public.ca_owner_page_state') continue;
        fresh();
        older(1500);
        const before = [rows(), told()];
        const run = () => {
          db.sql(`ALTER TABLE ${name} RENAME TO unreadable;`);
          try {
            alert();
          } finally {
            db.sql(`ALTER TABLE ${name.split('.')[0]}.unreadable RENAME TO ${name.split('.')[1]};`);
          }
        };
        const at = `${name} unreadable, ${what}${plain ? ', by the plain page' : ''}`;
        expect(() => (plain ? routeBroken(run) : run()), at).not.toThrow();
        expect(rows(), `${at}: the alert row`).toBeGreaterThan(before[0]);
        expect(told(), `${at}: the page`).toBeGreaterThan(before[1]);
      }
}, 180_000);

it('a plain page about nobody of his is not sent', () => {
  fresh();
  older(1500);
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED'; TRUNCATE smarter_private.ca_table_stall_watch;
          INSERT INTO public.tables (id, name, club_id, status) VALUES ('${id(790)}', 'Not his', '${OTHER_CLUB}', 'running');
          INSERT INTO smarter_private.ca_table_stall_watch (table_id, ms_since_progress) VALUES ('${id(790)}', 90000);`);
  const start = told();
  routeBroken(blocked);
  expect(told()).toBe(start);
  // One of his stopped as well: it is his.
  stopTables(event(101));
  routeBroken(blocked);
  expect(told()).toBe(start + 2);
});

it('plain pages keep their limits at the same moment, without the bell, and all day', async () => {
  fresh();
  older(1500);
  const start = sent();
  db.sql('ALTER TABLE public.ca_owner_page_state RENAME TO gone;');
  const one = event(102);
  await Promise.all(
    [1, 2, 3, 4].map((n) =>
      db.session(`BEGIN; SELECT public.fn_record_operational_alert('alertmanager', 'plain-race-${n}', 'TournamentRestartLoop', 'firing', 'critical', '{"tournament_id": "${one}"}');
                  SELECT pg_sleep(0.2); COMMIT;`)
    )
  );
  expect(sent()).toBe(start + 1);
  // Every 31 minutes for almost a day: three in all.
  for (let n = 0; n < 45; n++) {
    older(31);
    frozen(one);
  }
  expect(sent()).toBe(start + 3);
  // The bell is broken: Messenger alone keeps the count.
  older(1500);
  const bell = db.one(
    `SELECT pg_get_functiondef('public.fn_raise_notification(uuid,text,text,text,text,jsonb)'::regprocedure)`
  );
  db.sql(`${bell.replace(/AS (\$\w*\$)[\s\S]*?\1/, () => 'AS $x$ SELECT 1/0 $x$')};`);
  for (let n = 0; n < 25; n++) frozen(event(110 + n));
  expect(sent()).toBe(start + 8);
  db.sql(`${bell}; ALTER TABLE public.gone RENAME TO ca_owner_page_state;`);
  // The agents have one open alert that says what broke.
  expect(
    db.one(
      `SELECT count(*) || ':' || min(status) || ':' || bool_and(payload->>'error' LIKE '42P01%ca_owner_page_state%') FROM public.operational_alert_events WHERE alertname = 'OwnerAlertRouteBroken'`
    )
  ).toBe('1:firing:true');
}, 60_000);

it('a slow hand is sent, and its table is named only when it is his, on both pages', () => {
  const other = id(795);
  db.sql(
    `INSERT INTO public.tables (id, name, club_id, status) VALUES ('${other}', 'POW 0.25/0.50 NLH', '${OTHER_CLUB}', 'running');`
  );
  const slow = (table_id: string, name: string, page = (run: () => unknown) => run()) => {
    fresh();
    older(1500);
    const attribution = `Over budget in 15 min: 40 hands. Top table: ${name}. Slowest phase: Fold (3001 ms).`;
    const before = sent();
    page(() =>
      record('financial-alerts-backfill', 'fn_ca_hand_gap_watch', {
        original_event: {
          summary: `Cash folds are slow. ${attribution}`,
          context: {
            kind: 'cash',
            shape: 'fold',
            table_id,
            sustained_minutes: 15,
            unintended_p95_ms: 900,
            budget_ms: 250,
            attribution,
          },
        },
      })
    );
    expect(sent()).toBe(before + 1);
    return (
      last() +
      db.one('SELECT media_metadata FROM public.social_messages ORDER BY id DESC LIMIT 1') +
      db.one('SELECT n::text FROM public.notifications n ORDER BY created_at DESC LIMIT 1')
    );
  };
  const nameless = (said: string) => {
    expect(said).toContain('Over budget in 15 min: 40 hands. Slowest phase: Fold (3001 ms).');
    for (const gone of ['POW', 'Top table', other, '[table']) expect(said).not.toContain(gone);
  };
  nameless(slow(other, 'POW 0.25/0.50 NLH'));
  nameless(slow(other, 'POW 0.25/0.50 NLH', routeBroken));
  const his = table(796);
  for (const said of [slow(his, 'Table 796'), slow(his, 'Table 796', routeBroken)]) {
    expect(said).toContain('Top table: Table 796. Slowest phase');
    expect(said).toContain(his);
  }
  // Whose table it is cannot be read: it is sent without the name.
  db.sql('ALTER FUNCTION smarter_private.ca_owner_alert_subject(text, uuid, uuid) RENAME TO gone;');
  try {
    nameless(slow(other, 'POW 0.25/0.50 NLH'));
    nameless(slow(other, 'POW 0.25/0.50 NLH', routeBroken));
  } finally {
    db.sql(
      'ALTER FUNCTION smarter_private.gone(text, uuid, uuid) RENAME TO ca_owner_alert_subject;'
    );
  }
});

for (const order of ['behind a long transaction', 'in opposite order'])
  it(`a broken route never holds up another kind of alert ${order}`, async () => {
    fresh();
    older(1500);
    db.sql(`ALTER TABLE public.ca_owner_page_state RENAME TO gone;
          UPDATE public.operational_alert_events SET status = 'resolved' WHERE alertname = 'OwnerAlertRouteBroken';`);
    const one = event(150);
    const say = (key: string, n: 1 | 2) =>
      n === 1
        ? `SELECT public.fn_record_operational_alert('alertmanager', '${key}', 'TournamentRestartLoop', 'firing', 'critical', '{"tournament_id": "${one}"}');`
        : `SELECT public.fn_record_operational_alert('owner-operational-notifications', '${key}', 'financial_incident:drift', 'firing', 'critical', '{"summary": "drift"}');`;
    const saved = (like: string) =>
      Number(
        db.one(
          `SELECT count(*) FROM public.operational_alert_events WHERE event_key LIKE '${like}%'`
        )
      );
    if (order === 'behind a long transaction') {
      // Another kind, from a writer that gives a lock one second, while the first
      // transaction stays open.
      let open = true;
      const long = db.session(`BEGIN; ${say('long-1', 1)} SELECT pg_sleep(6); COMMIT;`).then(() => {
        open = false;
      });
      await new Promise((r) => setTimeout(r, 500));
      const before = told();
      await db.session(
        `SET lock_timeout = '1s'; SET statement_timeout = '5s'; ${say('behind-1', 2)}`
      );
      expect(open).toBe(true);
      expect(saved('behind-')).toBe(1);
      expect(told()).toBeGreaterThan(before);
      await long;
      expect(
        db.one(
          `SELECT count(*) || ':' || min(status) FROM public.operational_alert_events WHERE alertname = 'OwnerAlertRouteBroken'`
        )
      ).toBe('1:firing');
    } else {
      // One kind is broken and the other works, and two transactions raise
      // them in opposite order. The working one is a repeat, so it is held.
      db.sql(`ALTER TABLE public.gone RENAME TO ca_owner_page_state;`);
      fresh();
      frozen(one);
      db.sql(`CREATE FUNCTION public.broken_money() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'broken'; END $$;
              CREATE TRIGGER broken_money BEFORE INSERT ON public.ca_owner_page_state FOR EACH ROW EXECUTE FUNCTION public.broken_money();
              DELETE FROM public.ca_owner_page_state WHERE kind = 'money';`);
      const both = await Promise.allSettled([
        db.session(
          `BEGIN; ${say('order-a2', 2)} SELECT pg_sleep(1.5); ${say('order-a1', 1)} COMMIT;`
        ),
        db.session(
          `SELECT pg_sleep(0.3); BEGIN; ${say('order-b1', 1)} SELECT pg_sleep(1.5); ${say('order-b2', 2)} COMMIT;`
        ),
      ]);
      db.sql(`DROP TRIGGER broken_money ON public.ca_owner_page_state; DROP FUNCTION public.broken_money();
              INSERT INTO public.ca_owner_page_state (kind) VALUES ('money');
              ALTER TABLE public.ca_owner_page_state RENAME TO gone;`);
      expect(both.map((x) => x.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(saved('order-')).toBe(4);
    }
    // The caller's own lock limit is as it was.
    expect(
      await db.session(
        `BEGIN; SET LOCAL lock_timeout = '7s'; ${say('limit-1', 1)} SHOW lock_timeout; COMMIT;`
      )
    ).toMatch(/\n7s$/);
    db.sql('ALTER TABLE public.gone RENAME TO ca_owner_page_state;');
  }, 60_000);

it('a summary he deleted is not added to: the next game starts a new one', () => {
  for (const remove of [
    `UPDATE public.social_messages SET is_deleted = true, content = '[message deleted]' WHERE id = (SELECT max(id) FROM public.social_messages);`,
    `INSERT INTO public.messenger_hidden_messages SELECT '${OWNER}', max(id) FROM public.social_messages;`,
  ]) {
    fresh();
    const start = sent();
    for (let n = 140; n < 147; n++) frozen(event(n));
    expect(sent()).toBe(start + 6);
    db.sql(remove);
    const gone = last();
    frozen(event(147));
    expect(sent()).toBe(start + 7);
    expect(last()).toMatch(/^8 TOURNAMENTS ARE FROZEN\n/);
    expect(last()).toContain('Event 147');
    // The deleted one is left as it was, and the new one is added to.
    frozen(event(148));
    expect(sent()).toBe(start + 7);
    expect(last()).toMatch(/^9 TOURNAMENTS ARE FROZEN\n/);
    expect(
      db.one('SELECT content FROM public.social_messages ORDER BY id DESC OFFSET 1 LIMIT 1')
    ).toBe(gone);
  }
});

it('every mapped name has a matrix row, and each route cell of the matrix holds', () => {
  // The names come from the newest mapping: one without a row fails here.
  db.sql(newestPageKind());
  const mapped = db
    .one(
      `SELECT string_agg(source || '/' || alertname || '=' || kind, E'\\n' ORDER BY source, alertname) FROM smarter_private.ca_owner_page_alerts()`
    )
    .split('\n');
  expect(
    Object.entries(MATRIX.alerts)
      .map(([k, v]) => `${k}=${v.kind}`)
      .sort()
  ).toEqual(mapped.sort());
  const settled = event(20);
  db.sql(
    `INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES ('${id(903)}', 'Event 20 T1', '${HIS_CLUB}', '${settled}', 'running');`
  );
  // The one game of each state; every other tournament is over.
  const normal: Record<string, () => unknown> = {
    finished: () => event(20, 'COMPLETED'),
    cancelled: () => event(20, 'CANCELLED'),
    private_waiting: () =>
      event(20, 'REGISTERING', {
        started_at: 'NULL',
        tournament_type: "'SPIN'",
        current_players: '1',
        min_players: '3',
      }) && invite(20),
    scheduled_break: () => event(20, 'RUNNING', { on_break: 'true' }),
  };
  const fault = (name: string) => {
    if (name === 'TournamentNeverStarted')
      event(20, 'REGISTERING', { started_at: 'NULL', start_time: "now() - interval '50 minutes'" });
    else event(20, 'RUNNING');
  };
  const raise = (key: string) => {
    const at = key.indexOf('/');
    const name = key.slice(at + 1).replace('%', 'drill');
    fire(key.slice(0, at), name, {
      tournament_id: ['tournament_frozen', 'stage_held'].includes(MATRIX.alerts[key].kind)
        ? settled
        : undefined,
      table_id: name === 'TableStoppedDealing' ? id(903) : undefined,
      summary: `${name} says so`,
    });
  };
  let cells = 0;
  for (const [key, row] of Object.entries(MATRIX.alerts)) {
    const name = key.slice(key.indexOf('/') + 1);
    for (const [cell, make] of Object.entries(normal)) {
      if (row[cell]?.by !== 'route') continue;
      cells++;
      fresh();
      db.sql(`UPDATE public.tournaments SET status = 'COMPLETED', on_break = false;
              TRUNCATE public.private_seat_first_matches;
              UPDATE public.tournaments SET tournament_type = 'MTT' WHERE id = '${settled}';`);
      make();
      const before = [state(), sent()];
      raise(key);
      expect([state(), sent()], `${key} while ${cell}`).toEqual(before);
    }
    // And for a real fault it reaches him, whichever name it is.
    fresh();
    db.sql(
      `UPDATE public.tournaments SET status = 'COMPLETED', on_break = false, tournament_type = 'MTT', min_players = 2; TRUNCATE public.private_seat_first_matches;`
    );
    fault(name);
    stopTables(settled);
    const before = sent();
    raise(key);
    expect(sent(), `${key} for a real fault`).toBe(before + 1);
  }
  expect(cells).toBeGreaterThanOrEqual(25);

  // A full private game that will not start, or one that has dealt, is a fault.
  fresh();
  invite(20);
  event(20, 'REGISTERING', { started_at: 'NULL', current_players: '3', min_players: '3' });
  let before = sent();
  frozen(settled);
  expect(sent()).toBe(before + 1);
  fresh();
  event(20, 'REGISTERING', { started_at: 'NULL', current_players: '1', min_players: '3' });
  db.sql(`INSERT INTO public.hand_history (tournament_id) VALUES ('${settled}');`);
  before = sent();
  frozen(settled);
  expect(sent()).toBe(before + 1);
  // Somebody else's club stays silent.
  fresh();
  event(21, 'RUNNING', { club_id: `'${OTHER_CLUB}'` });
  before = sent();
  frozen(id(21));
  expect(sent()).toBe(before);
}, 180_000);

it('the weekly drill passes on the installed route and says each new arm', () => {
  db.sql(`INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('alertmanager', 'real', 'x', 'resolved', 'warning', '{}');
          UPDATE public.tournaments SET created_at = now(), status = 'COMPLETED' WHERE id = '${id(1)}';
          UPDATE public.tournaments SET created_at = now(), status = 'CANCELLED' WHERE id = '${id(2)}';
          UPDATE public.tournaments SET created_at = now(), status = 'RUNNING' WHERE id = '${id(3)}';`);
  db.sql(
    `INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('alert-route-drill', 'owner-alert-route-broken', 'OwnerAlertRouteBroken', 'firing', 'critical', '{}') ON CONFLICT DO NOTHING;`
  );
  const before = [state(), sent(), db.one('SELECT count(*) FROM smarter_private.ca_owner_pages')];
  const drill = JSON.parse(db.one('SELECT public.fn_ca_alert_route_drill()'));
  expect(drill.failing).toEqual([]);
  // A drill that passes closes the alert that the route was broken.
  expect(
    db.one(
      `SELECT status FROM public.operational_alert_events WHERE alertname = 'OwnerAlertRouteBroken'`
    )
  ).toBe('resolved');
  expect(drill.results.slice(-4)).toEqual([
    expect.objectContaining({ arm: 'limit_is_per_tournament', ok: true }),
    {
      arm: 'a_storm_is_one_summary',
      ok: true,
      note: 'five more tournaments were 3 messages; the summary begins: 8 TOURNAMENTS ARE FROZEN\nThese raised al',
    },
    {
      arm: 'a_finished_game_is_not_paged',
      ok: true,
      note: '12 alerts about finished and cancelled tournaments wrote nothing',
    },
    expect.objectContaining({ arm: 'new_alert_trials_are_moving', ok: true }),
  ]);
  expect([state(), sent(), db.one('SELECT count(*) FROM smarter_private.ca_owner_pages')]).toEqual(
    before
  );
});

it('one frozen tournament is one message, whichever alert sees it first', () => {
  // As it was: each kind of alert counted only its own pages.
  const from = 'CREATE OR REPLACE FUNCTION smarter_private.ca_owner_games_may_page(';
  const old = MIGRATION.slice(MIGRATION.indexOf(from));
  db.sql(old.slice(0, old.indexOf('$function$;') + '$function$;'.length));
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED', ended_at = now();`);
  const t = event(61);
  const all = [
    () => stopped(961, t, 3, 3),
    () => frozen(t, 'TournamentBustsNotRecorded'),
    () => (stopTables(t), blocked()),
  ];
  fresh();
  let start = sent();
  all.forEach((alert) => alert());
  expect(sent()).toBe(start + 3);

  // The migration, whole. Any order is one message, for 30 minutes.
  db.sql(migration('20270101193211_'));
  goOn(db, '_one_frozen_event_is_one_message.sql');
  for (const order of [
    [0, 1, 2],
    [1, 2, 0],
    [2, 0, 1],
  ]) {
    fresh();
    start = sent();
    order.forEach((i) => all[i]());
    age(29);
    order.forEach((i) => all[i]());
    expect(sent(), String(order)).toBe(start + 1);
    // Still frozen after them: he is told again, once.
    age(2);
    order.slice(1).forEach((i) => all[i]());
    expect(sent(), String(order)).toBe(start + 2);
  }

  // Another tournament, a cash table, a late start and the whole floor are not
  // this event: each is told at once.
  fresh();
  all[1]();
  start = sent();
  stopped(962, event(62), 3, 3);
  stopped(963);
  expect(sent()).toBe(start + 2);
  fire('alertmanager', 'EngineDown', { summary: 'x' });
  expect(sent()).toBe(start + 3);
  const late = event(63, 'REGISTERING', { started_at: 'NULL', current_players: '9' });
  db.sql(
    `INSERT INTO smarter_private.ca_owner_pages (inbox_id, kind, alert_source, alertname, issue, subject_keys, headline, paged_at)
       VALUES (810000, 'dealing', 'alertmanager', 'TournamentNeverStarted', 'x', ARRAY['dealing:not_started:${late}'], 'x', now());`
  );
  expect(
    db.one(
      `SELECT may_page FROM smarter_private.ca_owner_games_may_page('tournament_frozen', ARRAY['tournament_frozen:${late}'], clock_timestamp())`
    )
  ).toBe('t');
  // Two games in one alert: the one he was not told about is enough.
  expect(
    db.one(
      `SELECT may_page FROM smarter_private.ca_owner_games_may_page('settlement_blocked', ARRAY['settlement_blocked:${t}', 'settlement_blocked:cash'], clock_timestamp())`
    )
  ).toBe('t');
  // A game that was named in a summary was told about too.
  db.sql(
    `UPDATE smarter_private.ca_owner_pages SET games = ARRAY['dealing:${late}'] WHERE inbox_id = 810000;`
  );
  expect(
    db.one(
      `SELECT may_page FROM smarter_private.ca_owner_games_may_page('tournament_frozen', ARRAY['tournament_frozen:${late}'], clock_timestamp())`
    )
  ).toBe('f');
});

it('a hand that cannot be saved names its event and its table, and is the same event for the next alert', () => {
  // Already carried here from its own file: the bytes that migration proves it leaves.
  const proof = migration('_a_stuck_hand_names_its_table.sql');
  for (const name of ['ca_owner_settlement_blocked_subject()', 'ca_owner_stopped_game_keys()'])
    expect(proof).toContain(
      `'smarter_private.${name}'::regprocedure)) = '${db.image(`smarter_private.${name}`)}'`
    );
  db.sql(`UPDATE public.tournaments SET status = 'COMPLETED', ended_at = now();`);
  const [t, other] = [event(71), event(72)];
  const silent = (n: number, tournament: string, reason: string | null, ms: number) =>
    db.sql(
      `INSERT INTO smarter_private.ca_table_stall_watch (table_id, tournament_id, intended_reason, ms_since_progress) VALUES ('${table(n, tournament)}', '${tournament}', ${reason ? `'${reason}'` : 'NULL'}, ${ms});`
    );
  fresh();
  db.sql(`UPDATE public.tables SET name = 'Event 71 - Table 3' WHERE id = '${table(971, t)}';`);
  silent(971, t, 'waiting_on_other_tables', 95_000);
  silent(972, other, 'tournament_break', 200_000);
  const start = sent();
  blocked();
  expect(sent()).toBe(start + 1);
  expect(last()).toContain(
    'Stopped right now:\nEvent 71 (Midway Union): Table 3 has stopped for 95 seconds.\nOpen: https://smarter.poker/hub/club-arena/tournaments/' +
      t
  );
  expect(last()).not.toContain('Event 72');
  // What he was told was about this event: the next alert about it waits.
  stopped(971, t, 0, 3);
  frozen(t, 'TournamentBustsNotRecorded');
  expect(sent()).toBe(start + 1);
  frozen(other, 'TournamentBustsNotRecorded');
  expect(sent()).toBe(start + 2);
  // A quiet, excused table in somebody else's club never keeps the page from him.
  fresh();
  const foreign = event(73, 'RUNNING', { club_id: `'${OTHER_CLUB}'` });
  silent(974, foreign, 'waiting_on_other_tables', 95_000);
  db.sql(`UPDATE public.tables SET club_id = '${OTHER_CLUB}' WHERE id = '${id(974)}';`);
  const quiet = sent();
  blocked();
  expect(sent()).toBe(quiet + 1);
  expect(last()).toContain('The alert does not say which tables. Your games open now:');
  expect(last()).not.toContain('Event 73');
  // A table that is counted as stopped is named alone, as before.
  fresh();
  silent(973, other, null, 300_000);
  silent(971, t, 'waiting_on_other_tables', 95_000);
  blocked();
  expect(last()).toContain('Event 72');
  expect(last()).not.toContain('Event 71');
});
