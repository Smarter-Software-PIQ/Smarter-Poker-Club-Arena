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
 * A BLOCKED SETTLEMENT AND A KNOCKOUT BACKLOG REACH THE OWNER, on real
 * isolated PostgreSQL (owner order, Dan, 2026-12-30).
 *
 * While the Nightly 35K froze, PokerSettlementBlocked fired critical six
 * times and the knockout watch once, and neither reached the owner. This
 * builds the two functions production holds (their md5s are checked against
 * the images read from production), installs migration 20261231035435 and
 * then 20261231060107 WHOLE (pre-image checks, probes and post-images
 * included) and replays that night's alerts.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const read = (suffix: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.endsWith(suffix))!), 'utf8');
const fixture = (name: string) =>
  readFileSync(resolve(ROOT, 'tests/fixtures/owner-page', name), 'utf8');
/** The route as its last full definition leaves it (post-image 6060d986...). */
const NAMES = read('_an_owner_alert_names_its_game.sql');
const ROUTE_FROM = NAMES.indexOf(
  'CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()'
);
const ROUTE = NAMES.slice(
  ROUTE_FROM,
  NAMES.indexOf('$function$;', ROUTE_FROM) + '$function$;'.length
);
const FROZEN = read('_a_frozen_tournament_alert_reaches_the_owner.sql');
const BLOCKED = read('_a_blocked_settlement_and_a_knockout_backlog_reach_the_owner.sql');

const OWNER = '47000000-0000-4000-8000-000000000001';
const MIDWAY = 'fade0000-0000-4000-8000-000000000001';
const POW = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';
const NIGHTLY = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const POW_EVENT = 'a1a45032-0a35-4e5d-b298-8896d679b39c';
const STATE_COLUMNS =
  'kind text PRIMARY KEY, last_firing_at timestamptz, last_paged_at timestamptz, held_since_page integer DEFAULT 0, pages_sent bigint DEFAULT 0, window_started_at timestamptz, pages_in_window integer DEFAULT 0, last_subject_key text';

it('installs on the production images and sends the owner only his own games, in plain words', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the blocked settlement owner page');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'blocked-settlement-'));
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
    sql(
      `CREATE SCHEMA smarter_private; CREATE TABLE public.ca_owner_page_state (${STATE_COLUMNS});`
    );
    sql(fixture('fn_ca_owner_page_kind.c1f8b5fb.sql'));
    sql(ROUTE);
    const image = (signature: string) =>
      one(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure))`);
    const KIND = 'public.fn_ca_owner_page_kind(text,text,text)';
    const PAGE = 'public.fn_ca_a_real_alert_reaches_the_owner()';
    // What production holds (read from production 2026-12-30).
    expect(image(KIND)).toBe('c1f8b5fb8b2bfb0f58b3a2ec507047ac');
    expect(image(PAGE)).toBe('6060d98617ec7564d7136f0f893d9373');
    sql(fixture('owner-page-route-stubs.sql'));

    // Both migrations whole, in order: every pre-image, probe and post-image runs.
    sql(FROZEN);
    expect(image(KIND)).toBe('d50c56a905616b8525cc1201fba1903c');
    expect(image(PAGE)).toBe('b26b723a5fcb3eec2eb0a3bcf005990b');
    sql(BLOCKED);
    expect(image(KIND)).toBe('126a136b9764453b5a352d64c68515e1');
    expect(image(PAGE)).toBe('19f8ff8aa34308ecc8776a6cba8be7ca');
    // The probes kept nothing.
    expect(one('SELECT count(*) FROM public.operational_alert_events')).toBe('0');
    expect(one('SELECT count(*) FROM public.social_messages')).toBe('0');

    // The route's next full definition (2026-12-31) replays the same night.
    const next = read('_the_owner_hears_only_about_games_in_his_own_clubs.sql');
    const at = next.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner('
    );
    sql(next.slice(at, next.indexOf('$function$;', at) + '$function$;'.length));
    sql(`
      INSERT INTO public.ca_incident_recipients VALUES ('${OWNER}', 'platform', true, true);
      INSERT INTO public.clubs VALUES ('${MIDWAY}', 'Midway Union', '${OWNER}', NULL), ('${POW}', 'POW poker', gen_random_uuid(), NULL);
      INSERT INTO public.tournaments (id, name, club_id, status, current_players) VALUES
        ('${NIGHTLY}', 'Nightly 35K (NLH)', '${MIDWAY}', 'RUNNING', 669),
        ('${POW_EVENT}', 'Quickshop Bounty Run', '${POW}', 'RUNNING', 50);
      INSERT INTO public.tables (id, name, club_id, tournament_id, status)
        SELECT ('00000000-0000-4000-8000-0000000000' || lpad(g::text, 2, '0'))::uuid, 'Nightly 35K (NLH) - Table ' || g, '${MIDWAY}', '${NIGHTLY}', 'running'
          FROM generate_series(1, 5) g;
      INSERT INTO public.tables VALUES
        ('00000000-0000-4000-8000-000000000090', 'POW Table 1', '${POW}', '${POW_EVENT}', 'running'),
        ('00000000-0000-4000-8000-000000000091', 'Midway NLH 1/2', '${MIDWAY}', NULL, 'running'),
        ('00000000-0000-4000-8000-000000000092', 'POW NLH', '${POW}', NULL, 'running');
    `);
    const fire = (source: string, name: string, payload: object, severity = 'critical') =>
      sql(
        `INSERT INTO public.operational_alert_events (source, alertname, severity, payload) VALUES ('${source}', '${name}', '${severity}', $json$${JSON.stringify(payload)}$json$);`
      );
    const last = () => one('SELECT content FROM public.social_messages ORDER BY n DESC LIMIT 1');
    const sent = () => Number(one('SELECT count(*) FROM public.social_messages'));
    const bell = () =>
      one('SELECT title FROM public.notifications ORDER BY created_at DESC, title LIMIT 1');
    const state = () =>
      one(`SELECT string_agg(s::text, ';' ORDER BY s.kind) FROM public.ca_owner_page_state s`);
    const fresh = () =>
      sql(
        `UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0, held_since_page = 0, last_subject_key = NULL; TRUNCATE public.notifications;`
      );
    const age = (kind: string, minutes: number) =>
      sql(
        `UPDATE public.ca_owner_page_state SET last_paged_at = last_paged_at - interval '${minutes} minutes', last_firing_at = last_firing_at - interval '${minutes} minutes' WHERE kind = '${kind}';`
      );

    // 1. THE KNOCKOUT BACKLOG, as the database recorded it at 21:23 Chicago.
    const backlog = (id: string, name: string) => ({
      captured_at: '2026-12-31T03:23:01.014091+00:00',
      snapshot_kind: 'insert',
      original_event: {
        source: 'fn_ca_bust_backlog_page',
        severity: 'critical',
        message: `6 busted player(s) in "${name}" have been waiting to be recorded for more than 20.5 minute(s). Until each is recorded out, its chair still reads playing at zero chips, so smarter_private.f06_movement_prior refuses the table's movement proof (F06_MOVEMENT_ELIMINATION_UNPROVEN) and no table of this event can break.`,
        context: {
          backlog: 6,
          tournament_id: id,
          tournament_name: name,
          oldest_minutes: 20.5,
          threshold_minutes: 4,
        },
      },
    });
    fresh();
    fire(
      'financial-alerts-backfill',
      'fn_ca_bust_backlog_page',
      backlog(NIGHTLY, 'Nightly 35K (NLH)')
    );
    expect(last()).toBe(
      [
        'TOURNAMENT IS FROZEN',
        '6 players knocked out of Nightly 35K (NLH) have waited 20.5 minutes to be recorded out. They still show at their tables with no chips, the player count and the payouts are behind, and tables cannot be combined until each one is recorded.',
        `Open: https://smarter.poker/hub/club-arena/tournaments/${NIGHTLY}`,
      ].join('\n')
    );
    expect(bell()).toBe('Tournament Is Frozen');
    expect(last()).not.toMatch(/f06|F06|fn_ca_|busted player\(s\)/);
    // The same tournament seen another way a minute later is the same issue.
    const afterFirst = sent();
    fire('alertmanager', 'TournamentBustsNotRecorded', {
      alert: {
        labels: { tournament_id: NIGHTLY },
        annotations: {
          summary: 'A tournament has had busted players waiting 5m 0s to be recorded out',
        },
      },
    });
    fire(
      'financial-alerts-backfill',
      'fn_ca_bust_backlog_page',
      backlog(NIGHTLY, 'Nightly 35K (NLH)')
    );
    expect(sent()).toBe(afterFirst);
    // After 30 minutes it is said again.
    age('tournament_frozen', 31);
    fire(
      'financial-alerts-backfill',
      'fn_ca_bust_backlog_page',
      backlog(NIGHTLY, 'Nightly 35K (NLH)')
    );
    expect(sent()).toBe(afterFirst + 1);
    expect(last()).toContain('This kind of alert also fired 2 more times since the last message.');
    // Its mirrors and its resolved twin are not pages.
    fire(
      'financial-alerts-updates',
      'fn_ca_bust_backlog_page',
      backlog(NIGHTLY, 'Nightly 35K (NLH)')
    );
    fire(
      'drift-incidents-backfill',
      'financial_alerts:fn_ca_bust_backlog_page',
      backlog(NIGHTLY, 'Nightly 35K (NLH)')
    );
    fire(
      'financial-alerts-backfill',
      'fn_ca_bust_backlog_page',
      backlog(NIGHTLY, 'Nightly 35K (NLH)'),
      'warning'
    );
    expect(sent()).toBe(afterFirst + 1);

    // 2. SOMEBODY ELSE'S TOURNAMENT IS NOT HIS NEWS: nothing sent, no state moved.
    fresh();
    let quiet = state();
    let before = sent();
    fire(
      'financial-alerts-backfill',
      'fn_ca_bust_backlog_page',
      backlog(POW_EVENT, 'Quickshop Bounty Run')
    );
    fire('alertmanager', 'TournamentRestartLoop', {
      alert: { labels: { tournament_id: POW_EVENT }, annotations: { summary: 'x' } },
    });
    expect(sent()).toBe(before);
    expect(state()).toBe(quiet);
    expect(one('SELECT count(*) FROM public.notifications')).toBe('0');
    // A tournament that cannot be read still pages.
    fire(
      'financial-alerts-backfill',
      'fn_ca_bust_backlog_page',
      backlog('00000000-0000-4000-8000-00000000dead', 'Gone Event')
    );
    expect(sent()).toBe(before + 1);
    expect(last()).toContain('6 players knocked out of Gone Event have waited 20.5 minutes');

    // 3. A BLOCKED SETTLEMENT, as Alertmanager sent it at 20:46:47 Chicago.
    const blocked = (count: number) => ({
      alert: {
        status: 'firing',
        labels: {
          alertname: 'PokerSettlementBlocked',
          severity: 'critical',
          component: 'engine',
          host: 'engine-01',
        },
        annotations: {
          summary: `${count} table settlement(s) remain blocked`,
          description: 'Accepted hand settlement has remained blocked despite retry activity.',
        },
      },
    });
    // The table watch shows three of his tournament's tables and one of POW's stopped.
    fresh();
    sql(`
      INSERT INTO smarter_private.ca_table_stall_watch (table_id, intended_reason, ms_since_progress, tournament_id) VALUES
        ('00000000-0000-4000-8000-000000000001', NULL, 250000, '${NIGHTLY}'),
        ('00000000-0000-4000-8000-000000000002', NULL, 130000, '${NIGHTLY}'),
        ('00000000-0000-4000-8000-000000000003', NULL, 90000, NULL),
        ('00000000-0000-4000-8000-000000000004', 'synchronized_break', 400000, '${NIGHTLY}'),
        ('00000000-0000-4000-8000-000000000090', NULL, 500000, '${POW_EVENT}');
    `);
    before = sent();
    fire('alertmanager', 'PokerSettlementBlocked', blocked(37));
    expect(sent()).toBe(before + 1);
    expect(last()).toBe(
      [
        'TABLES ARE STUCK AFTER A HAND',
        'Hands are finishing but their results are not being saved, so those tables cannot deal the next hand. Players there see their table frozen after a hand ends.',
        'Stopped right now:',
        'Nightly 35K (NLH) (Midway Union): 3 tables stopped, the longest for 4m 10s.',
        `Open: https://smarter.poker/hub/club-arena/tournaments/${NIGHTLY}`,
      ].join('\n')
    );
    expect(bell()).toBe('Tables Are Stuck After A Hand');
    expect(last()).not.toMatch(/settlement|POW|Quickshop/);
    // It cleared and fired again five more times that night: one message.
    for (const count of [5, 16, 22, 18, 48])
      fire('alertmanager', 'PokerSettlementBlocked', blocked(count));
    expect(sent()).toBe(before + 1);
    expect(
      one(
        "SELECT held_since_page FROM public.ca_owner_page_state WHERE kind = 'settlement_blocked'"
      )
    ).toBe('5');
    // It has its own clock: the frozen tournament page is not held by it.
    fire('alertmanager', 'TournamentRestartLoop', {
      alert: {
        labels: { tournament_id: NIGHTLY },
        annotations: { summary: 'A tournament is stuck in a restart loop' },
      },
    });
    expect(sent()).toBe(before + 2);
    // Still blocked 31 minutes later: said again, with a cash table of his now stopped too.
    age('settlement_blocked', 31);
    sql(
      `INSERT INTO smarter_private.ca_table_stall_watch (table_id, intended_reason, ms_since_progress) VALUES ('00000000-0000-4000-8000-000000000091', NULL, 61000);`
    );
    fire('alertmanager', 'PokerSettlementBlocked', blocked(40));
    expect(sent()).toBe(before + 3);
    expect(last()).toContain(
      'Nightly 35K (NLH) (Midway Union): 3 tables stopped, the longest for 4m 10s.\nCash table Midway NLH 1/2 (Midway Union) has stopped for 1m 1s.'
    );
    expect(last()).toContain('This kind of alert also fired 5 more times since the last message.');
    // A warning is not a page.
    fire('alertmanager', 'PokerSettlementBlocked', blocked(40), 'warning');
    expect(sent()).toBe(before + 3);

    // 4. TABLES ARE STOPPED AND NONE IS HIS: nothing sent, no state moved.
    fresh();
    sql(
      `DELETE FROM smarter_private.ca_table_stall_watch WHERE table_id <> '00000000-0000-4000-8000-000000000090';`
    );
    quiet = state();
    before = sent();
    fire('alertmanager', 'PokerSettlementBlocked', blocked(1));
    expect(sent()).toBe(before);
    expect(state()).toBe(quiet);

    // 5. THE TABLE WATCH SHOWS NOTHING STOPPED: his open games are named.
    sql('TRUNCATE smarter_private.ca_table_stall_watch;');
    fire('alertmanager', 'PokerSettlementBlocked', blocked(37));
    expect(sent()).toBe(before + 1);
    expect(last()).toBe(
      [
        'TABLES ARE STUCK AFTER A HAND',
        'Hands are finishing but their results are not being saved, so those tables cannot deal the next hand. Players there see their table frozen after a hand ends. The alert does not say which tables. Your games open now: Nightly 35K (NLH) (Midway Union), 669 players; 1 cash table.',
        'Open: https://smarter.poker/hub/club-arena',
      ].join('\n')
    );

    // 6. HE HAS NO GAME OPEN: nothing sent.
    fresh();
    sql(
      `UPDATE public.tournaments SET status = 'FINISHED' WHERE id = '${NIGHTLY}'; UPDATE public.tables SET status = 'closed' WHERE club_id = '${MIDWAY}';`
    );
    quiet = state();
    before = sent();
    fire('alertmanager', 'PokerSettlementBlocked', blocked(37));
    expect(sent()).toBe(before);
    expect(state()).toBe(quiet);

    // 7. If the games cannot be read, the page still goes out with the alert's own words.
    sql(
      `UPDATE public.tournaments SET status = 'RUNNING' WHERE id = '${NIGHTLY}'; ALTER TABLE smarter_private.ca_table_stall_watch RENAME TO gone;`
    );
    fire('alertmanager', 'PokerSettlementBlocked', blocked(37));
    expect(sent()).toBe(before + 1);
    expect(last()).toContain(
      'TABLES ARE STUCK AFTER A HAND\n37 table settlement(s) remain blocked'
    );
    sql('ALTER TABLE smarter_private.gone RENAME TO ca_table_stall_watch;');

    // 8. Nothing else moved: an engine outage still pages as dealing.
    fresh();
    fire('alertmanager', 'EngineDown', { alert: { annotations: { summary: 'Engine is down' } } });
    expect(bell()).toBe('Tables Have Stopped Dealing');
    expect(
      one(
        `SELECT has_function_privilege('anon', 'smarter_private.ca_owner_settlement_blocked_subject()', 'EXECUTE')::text || has_function_privilege('authenticated', 'smarter_private.ca_owner_settlement_blocked_subject()', 'EXECUTE')::text`
      )
    ).toBe('falsefalse');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
