import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { installNewest } from '../helpers/newestFunctionText';
import {
  installHandWatch,
  installMoneyChecks,
  installResolvers,
  startAlertWriters,
} from '../helpers/alertWriters';

/**
 * THE DAILY LIST IS WHAT IS STILL WRONG, on real isolated PostgreSQL.
 *
 * Owner order, 2026-12-25: "IF ITS A CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE
 * OF SMARTER POKER". The seven mornings below are the critical alerts escalated between two
 * 8 AMs, with the state each was in at 8 AM, from smarter_private.reliability_incident_events.
 */
const MIGRATION = migration('_a_critical_issue_that_is_still_open_reaches_his_messenger.sql');
const VERSION = '20270101193000';
const SIGNATURES = [
  'smarter_private.reliability_owner_hears(uuid)',
  'smarter_private.reliability_owner_money_summary(timestamptz)',
];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const money = 'money_integrity';
interface Alert {
  name: string;
  cls: string;
  state: string;
  /** When it was raised and last fired, Central time. */
  at: string;
  last?: string;
  job?: string;
  /** What its source wrote. */
  payload?: Record<string, unknown>;
  /** The money alert it copies. */
  says?: [message: string, context: Record<string, unknown>];
  held?: true;
  count?: number;
  /** The change after which its source would not raise it today. */
  repaired?: string;
}
const job = (path: string, at: string, message: string, more: Partial<Alert> = {}): Alert => ({
  name: 'OpenClawOperationalAlert',
  cls: 'monitoring_self',
  state: 'escalated',
  at,
  job: path,
  payload: { message: `🚨 CRITICAL ${path} ${message}` },
  ...more,
});
const one = (
  name: string,
  cls: string,
  at: string,
  payload: Record<string, unknown> = {},
  more: Partial<Alert> = {}
): Alert => ({ name, cls, state: 'escalated', at, payload, ...more });
const over = (name: string, cls: string, count: number, state = 'recovered'): Alert => ({
  name,
  cls,
  state,
  at: '2026-12-25 12:00',
  count,
});
const listed = (at: string, by: string): Alert =>
  one(
    'ProviderAccountEvent',
    'security_access',
    at,
    {
      summary:
        'Vercel: You used vc env ls to view all Production environment variables in Project hub-vanguard (via Vercel CLI)',
    },
    { repaired: by }
  );
const NAMES_ONLY = 'World Hub #5240: a list of setting names, without values, is not sensitive';
const open = 'Still open, and no agent has claimed it.';

/** day: what was raised, what the old rule would have listed, and the message of that morning with the checks of today. */
const MORNINGS: { day: string; alerts: Alert[]; before: number; now: string[] }[] = [
  {
    day: '2026-12-26',
    alerts: [
      one('CredentialNeedsRenewal', 'unclassified', '2026-12-25 12:33', {
        provider: 'printful',
        summary:
          "printful no longer accepts PRINTFUL_API_TOKEN in the World Hub's production settings",
      }),
      job(
        '/api/internal/commander-cage-reconciliation',
        '2026-12-26 05:10',
        'failed 1x in a row - mostly venue_unreadable (venue_unreadable x1). Last: HTTP 500 {"ok":false,"failure_code":"VENUE_UNREADABLE","failed":3'
      ),
      one('MetaOAuthCanaryFailed', 'product_health', '2026-12-26 07:23', {
        failures: [
          'data_deletion_callback_cannot_check_signatures',
          'deauthorize_callback_cannot_check_signatures',
        ],
      }),
      job(
        '/api/cron/meta-oauth-canary',
        '2026-12-26 07:23',
        'failed 1x in a row - mostly http_500 (http_500 x1). Last: HTTP 500 {"ok":false,"probe":"meta-oauth-canary"'
      ),
      // Raised on December 23 and told again that morning.
      job(
        '/api/internal/commander-tournament-watch-live',
        '2026-12-23 01:13',
        'failed 2x in a row - mostly http_500 (http_500 x1). Last: HTTP 500 {"ok":false,"mode":"live","checked":1,"skipped_sandbox":0,"truncated":false,"problems":[{"tournament_id":"09592',
        { last: '2026-12-26 07:13' }
      ),
      over('TournamentNeverStarted', 'tournament_lifecycle', 9),
    ],
    before: 0,
    now: [
      `Merch Store orders cannot reach the printer, because our Printful login stopped working. First seen Dec 25 12:33 PM. ${open}`,
      `Facebook cannot tell us when a player removes our app or asks for their data to be deleted. Signing in with Facebook still works. First seen Dec 26 7:23 AM. ${open}`,
    ],
  },
  {
    day: '2026-12-27',
    alerts: [
      listed('2026-12-26 20:36', NAMES_ONLY),
      one('MondayCloseBlockerFoundEarly', money, '2026-12-26 22:00', {
        summary: '1 cash hand(s) in Midway Union this week have no accepted P&L proof',
      }),
      job(
        '/api/internal/commander-tournament-watch-money',
        '2026-12-27 03:29',
        'failed 1x in a row - mostly http_500 (http_500 x1). Last: HTTP 500 {"ok":false,"mode":"money","checked":1,"skipped_sandbox":0,"truncated":false,"problems":[{"tournament_id":"57a2'
      ),
      one(
        'OpenClawFleetLongSilence',
        'monitoring_self',
        '2026-12-27 04:31',
        { summary: 'An Open Claw job has been silent for 2.91k minutes' },
        { repaired: '20261228154241: the silent job had been retired on December 25' }
      ),
      one(
        'ProviderAccountChange',
        'security_access',
        '2026-12-27 06:41',
        {
          kind: 'ruleset',
          summary: 'GitHub ruleset "main: no rewinds" on Smarter-Poker/Smarter-Poker-World-Hub',
        },
        {
          repaired:
            'a_rule_our_own_account_made_stricter_is_recorded: one more required check, set by our own account',
        }
      ),
      over('fn_ca_post_commit_lag_watch', money, 18),
      over('lightning_alerts', 'table_liveness', 10),
    ],
    before: 19,
    now: [
      `Something is in the way of Monday's close. If it is not repaired by then, the week's square-ups and payouts will wait. First seen Dec 26 10:00 PM. ${open}`,
    ],
  },
  {
    day: '2026-12-28',
    alerts: [
      one('SignupFunnelHealth', 'unclassified', '2026-12-28 06:17', {
        summary:
          'Players who are out of chips, low, or holding free chips are not being told: low chips players unreadable: canceling statement due to statement timeout',
      }),
      listed('2026-12-27 12:12', NAMES_ONLY),
      one('MondayCloseBlockerFoundEarly', money, '2026-12-27 22:01', {
        summary: '1 cash hand(s) in Midway Union this week have no accepted P&L proof',
      }),
      one(
        'FeeReconciler.exhausted',
        money,
        '2026-12-28 00:06',
        {},
        {
          says: [
            '[A5] Queued bbj_payout claim for hand still failing after 25 attempts: fn_bbj_mini_payout failed: LIGHTNING_HAND_IN_PROGRESS',
            {},
          ],
        }
      ),
      one(
        'fn_union_treasury_selftest',
        money,
        '2026-12-28 04:06',
        {},
        {
          says: [
            'Union treasury conservation breach: lapsed_week_unclosed',
            { check: 'lapsed_week_unclosed' },
          ],
        }
      ),
      job(
        '/api/internal/commander-credential-expiry-watch',
        '2026-12-28 04:23',
        'failed 1x in a row - mostly http_401 (http_401 x1). Last: HTTP 401 {"success":false,"error":{"code":"UNAUTHORIZED"'
      ),
      one('weekly_club_accounting', money, '2026-12-28 04:54'),
      one('union_accounting_scheduler', money, '2026-12-28 05:07'),
      over('MondayCloseCheckMismatch', money, 1),
      over('fn_ca_bust_backlog_page', 'tournament_lifecycle', 23),
    ],
    before: 6,
    now: [
      `Monday's close has not finished, so the week's square-ups and payouts are waiting. First seen Dec 27 10:01 PM. ${open}`,
      `A jackpot payout has not reached its player after 25 tries. First seen Dec 28 12:06 AM. ${open}`,
      `Players who are out of chips, low, or holding free chips are not being told. First seen Dec 28 6:17 AM. ${open}`,
    ],
  },
  {
    day: '2026-12-29',
    alerts: [
      listed('2026-12-28 13:00', NAMES_ONLY),
      job(
        '/api/internal/commander-telemetry-retention',
        '2026-12-29 04:17',
        'failed 2x in a row - mostly http_500 (http_500 x1). Last: HTTP 500 {"success":false,"error":{"code":"DATABASE_ERROR"'
      ),
      over('ledger_reconcile_log:bbj_over_spec', money, 3),
      over('fn_ca_hand_gap_watch', 'table_liveness', 18),
    ],
    before: 3,
    now: [],
  },
  {
    day: '2026-12-30',
    alerts: [
      listed('2026-12-29 13:00', NAMES_ONLY),
      one('SignupFunnelHealth', 'unclassified', '2026-12-29 11:17', {
        summary:
          'Players who are out of chips, low, or holding free chips are not being told: low chips players unreadable: canceling statement due to statement timeout',
      }),
      over('fn_ca_post_commit_lag_watch', money, 2, 'verifying'),
      over('promo_job:unlock_recount', money, 1, 'verifying'),
      over('fn_ca_hand_gap_watch', 'table_liveness', 13, 'verifying'),
      over('fn_ca_bust_backlog_page', 'tournament_lifecycle', 1),
    ],
    before: 3,
    now: [
      `Players who are out of chips, low, or holding free chips are not being told. First seen Dec 29 11:17 AM. ${open}`,
    ],
  },
  {
    day: '2026-12-31',
    alerts: [
      one(
        'SpinHumanWaitingForOpponents',
        'spin_lifecycle',
        '2026-12-31 07:46',
        { summary: 'A player has waited 534s at a partly filled Spin' },
        { repaired: '20270101170739: a private Spin between friends waits for its friends' }
      ),
      over('SpinFleetProducingNothing', 'spin_lifecycle', 1, 'verifying'),
      over('PokerSettlementBlocked', money, 4),
      over('EngineUnreachable', 'engine_crash', 23),
    ],
    before: 4,
    now: [],
  },
  {
    day: '2027-01-01',
    alerts: [
      // Its finding was false, and its second reading keeps it for the agents.
      one('ca_diamond_incidents', money, '2026-12-31 21:35', {}, { held: true }),
      job(
        '/api/cron/video-library-reels',
        '2027-01-01 01:24',
        'failed 2x in a row - mostly other (other x2). Last: exit 1 after 1477.6s.'
      ),
      one('VercelDeploymentFailed', 'release', '2027-01-01 05:00', {
        summary: 'Vercel Deployment Failed',
      }),
      over('PromoUntrackedLeakDetected', money, 1),
      over('PlayerCheckFailing', 'client_health', 18),
    ],
    before: 2,
    now: [
      `New Video Library videos are not reaching the Reels feed. First seen Jan 1 1:24 AM. ${open}`,
      `The newest website update did not publish. The site is still running the version before it. First seen Jan 1 5:00 AM. ${open}`,
    ],
  },
];

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startAlertWriters('daily-list');
  installResolvers(db);
  installHandWatch(db);
  installMoneyChecks(db);
  db.sql(migration('_an_alert_never_holds_up_the_write_that_raised_it.sql'));
  db.sql(migration('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'));
  db.sql(migration('_a_money_alert_proves_itself_before_it_reaches_the_owner.sql'));
  db.sql(`CREATE TABLE smarter_private.reliability_incidents (id uuid PRIMARY KEY, fingerprint text, opened_at timestamptz, incident_class text, severity text DEFAULT 'critical', status text,
      source text DEFAULT 'operational-alerts', alertname text, group_key text, title text, related_incident_id uuid, scope jsonb DEFAULT '{}', latest_evidence jsonb DEFAULT '{}');
    CREATE TABLE smarter_private.reliability_alert_members (member_key text, fingerprint text, last_firing_at timestamptz, status text DEFAULT 'firing');
    CREATE TABLE smarter_private.reliability_notifications (id bigint PRIMARY KEY, state text DEFAULT 'queued', kind text DEFAULT 'escalation', attempts integer DEFAULT 0, last_error text, message_id uuid, sent_at timestamptz,
      push_outbox_id uuid, push_state text, push_detail text);
    CREATE TABLE smarter_private.reliability_notification_incidents (notification_id bigint, incident_id uuid);
    CREATE TABLE smarter_private.reliability_incident_events (incident_id uuid, kind text, detail jsonb);
    CREATE TABLE smarter_private.reliability_owner_money_summaries (summary_date date PRIMARY KEY, notification_ids bigint[], incident_ids uuid[], body text, message_id uuid, push_outbox_id uuid);
    ALTER TABLE smarter_private.reliability_settings ADD COLUMN IF NOT EXISTS owner_user_id uuid;
    CREATE TABLE IF NOT EXISTS public.push_outbox (id uuid DEFAULT gen_random_uuid());
    ALTER TABLE public.push_outbox ADD COLUMN IF NOT EXISTS recipient_user_id uuid, ADD COLUMN IF NOT EXISTS title text, ADD COLUMN IF NOT EXISTS body text, ADD COLUMN IF NOT EXISTS url text, ADD COLUMN IF NOT EXISTS event text,
      ADD COLUMN IF NOT EXISTS tag text, ADD COLUMN IF NOT EXISTS status text, ADD COLUMN IF NOT EXISTS failure_reason text, ADD COLUMN IF NOT EXISTS related_entity_id uuid;
    ALTER TABLE smarter_private.reliability_incidents ADD COLUMN last_firing_at timestamptz, ADD COLUMN last_resolved_at timestamptz, ADD COLUMN last_firing_received_at timestamptz;
    ALTER TABLE smarter_private.reliability_owner_money_summaries ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ALTER COLUMN notification_ids SET NOT NULL, ALTER COLUMN incident_ids SET NOT NULL, ALTER COLUMN body SET NOT NULL;
    CREATE TABLE smarter_private.reliability_incident_claims (incident_id uuid, pull_request text, claimed_at timestamptz, expires_at timestamptz);
    CREATE TABLE IF NOT EXISTS public.cron_execution_log (job_name text, status text, started_at timestamptz, result jsonb);
    CREATE TABLE IF NOT EXISTS public.poker_venues (id integer, name text, is_active boolean, commander_enabled boolean);
    INSERT INTO public.poker_venues VALUES (1996, 'Club JAQK', false, false), (7, 'Riverside Card Room', true, true);
    INSERT INTO public.cron_execution_log (job_name, status, started_at, result) VALUES
      ('/commander/internal/tournament-watch/live', 'error', '2026-12-26 07:13-06', '{"ok":false,"problems":[{"code":"CHIPS_OVER_ISSUED","name":"Noon Turbo NLH","detail":"539400 Chips Counted But Only 211400 Were Ever Issued","venue_id":1996},{"code":"stuck_paused_clock","name":"Noon Turbo NLH","detail":"paused for 5056m (no reason recorded)","venue_id":1996}]}'),
      ('/commander/internal/tournament-watch/money', 'error', '2026-12-27 03:29-06', '{"ok":false,"problems":[{"code":"CASH_OUT_VARIANCE","name":"2PM Afternoon Deepstack","detail":"Cash Out Is Short By 14,170.","venue_id":1996}]}');
    DROP FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb);
    CREATE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('message_id', gen_random_uuid()) $$;`);
  for (const fn of ['reliability_one_line', 'ca_owner_money_incident_line'])
    db.sql(installNewest(fn, VERSION));
  db.sql(installNewest('reliability_owner_hears', VERSION));
  db.sql(installNewest('reliability_owner_money_summary', VERSION));
}, 60_000);
afterAll(() => db?.stop());
beforeEach(() =>
  db.sql(`TRUNCATE smarter_private.reliability_incidents, smarter_private.reliability_alert_members, smarter_private.reliability_notifications, smarter_private.reliability_notification_incidents,
    smarter_private.reliability_incident_events, smarter_private.reliability_owner_money_summaries, smarter_private.ca_money_second_readings, public.push_outbox;
    DELETE FROM public.ca_drift_incidents; DELETE FROM public.financial_alerts;`)
);

let n = 0;
const lit = (text: string) => `'${text.replace(/'/g, "''")}'`;
const central = (at: string) => `timestamp '${at}' AT TIME ZONE 'America/Chicago'`;
/** One critical alert waiting for the morning. Returns its number. */
const alert = (
  name: string,
  cls: string,
  state: string,
  members: string[] = [],
  severity = 'critical',
  more: Partial<Alert> = {}
) => {
  n += 1;
  const at = central(more.at ?? '2026-12-25 09:00');
  const evidence = {
    ...(more.payload ? { inbox_event_id: n } : {}),
    ...(more.says ? { financial_alert_id: id(800_000 + n) } : {}),
  };
  db.sql(`INSERT INTO smarter_private.reliability_incidents (id, fingerprint, opened_at, last_firing_at, incident_class, severity, status, source, alertname, title, group_key, scope, latest_evidence)
      VALUES ('${id(n)}', 'f${n}', ${at} + interval '${n} milliseconds', ${more.last ? central(more.last) : at}, '${cls}', '${severity}', '${state}', '${more.job ? 'openclaw' : 'operational-alerts'}', '${name}', '${name}', '${cls}|${name}',
        ${lit(JSON.stringify(more.job ? { jobname: more.job } : {}))}, ${lit(JSON.stringify(evidence))});
    INSERT INTO smarter_private.reliability_notifications (id) VALUES (${n});
    INSERT INTO smarter_private.reliability_notification_incidents VALUES (${n}, '${id(n)}');
    ${more.payload ? `INSERT INTO public.operational_alert_events (id, source, event_key, alertname, status, severity, payload) OVERRIDING SYSTEM VALUE VALUES (${n}, 'replay', 'r${n}', '${name}', 'resolved', 'info', ${lit(JSON.stringify(more.payload))});` : ''}
    ${more.says ? `INSERT INTO public.financial_alerts (id, severity, source, message, context, resolved) VALUES ('${id(800_000 + n)}', 'info', 'replay', ${lit(more.says[0])}, ${lit(JSON.stringify(more.says[1]))}, true);` : ''}
    ${members.map((m) => `INSERT INTO smarter_private.reliability_alert_members VALUES ('${m}', 'f${n}', now(), 'firing');`).join('\n')}`);
  return n;
};
const finding = (f: number, source: string, verdict: 'page' | 'agents' | null) =>
  db.sql(`INSERT INTO public.ca_drift_incidents (id, source, dedupe_key) VALUES ('${id(f)}', '${source}', 'k${f}');
    INSERT INTO smarter_private.ca_money_second_readings (incident_id, source, notify_kind, headline, due_at, decided_at, verdict)
    VALUES ('${id(f)}', '${source}', 'notified', 'h', now(), ${verdict ? 'now()' : 'NULL'}, ${verdict ? `'${verdict}'` : 'NULL'});`);
const hears = (i: number) => db.one(`SELECT smarter_private.reliability_owner_hears('${id(i)}')`);
/** The one message of a morning, as it is sent; empty when nothing is. */
const sentAt = (moment: string) => {
  db.one(`SELECT smarter_private.reliability_owner_money_summary(${central(moment)})`);
  return db.one(
    `SELECT coalesce((SELECT body FROM smarter_private.reliability_owner_money_summaries WHERE message_id IS NOT NULL ORDER BY summary_date DESC LIMIT 1), '')`
  );
};
const count = (body: string) => Number(/(\d+) new critical/.exec(body)?.[1] ?? 0);
const lines = (body: string) => [...body.matchAll(/^- (.+)$/gm)].map((m) => m[1]);
const play = ({ alerts }: (typeof MORNINGS)[number], today = false) => {
  for (const a of alerts)
    for (let i = 0; i < (a.count ?? 1) && !(today && a.repaired); i += 1) {
      const f = 900_000 + n;
      if (a.held) finding(f, a.name, 'agents');
      const members = a.held ? [`drift-incidents:${a.name}:${id(f)}`] : [];
      alert(a.name, a.cls, a.state, members, 'critical', a);
    }
};

describe('BEFORE: critical money alerts and nothing else, cleared or not', () => {
  it.each(MORNINGS)('$day', (m) => {
    play(m);
    expect(count(sentAt(`${m.day} 08:00`))).toBe(m.before);
  });
});

describe('with the migration', () => {
  it('installs on the bodies production holds and sends nothing that was waiting', () => {
    expect(SIGNATURES.map((s) => db.image(s))).toEqual([
      '67ea324786cb5b0d2bce09c606737f96',
      'a2f7e23716b1cff19e3505283a8cadf8',
    ]);
    alert('EngineUnreachable', 'engine_crash', 'escalated');
    db.sql(MIGRATION);
    expect(db.one('SELECT count(*) FROM smarter_private.reliability_owner_money_summaries')).toBe(
      '0'
    );
    expect(db.one('SELECT count(*) FROM public.push_outbox')).toBe('0');
  });

  it.each(MORNINGS)('$day: what was still wrong at 8 AM, in words, one line each', (m) => {
    play(m, true);
    const body = sentAt(`${m.day} 08:00`);
    expect(lines(body)).toEqual(m.now);
    expect(count(body)).toBe(m.now.length);
    sentAt(`${m.day} 14:00`);
    expect(db.one('SELECT count(*) FROM public.push_outbox')).toBe(m.now.length ? '1' : '0');
  });

  it.each(MORNINGS)('$day: no raw alert text, whatever was raised', (m) => {
    play(m);
    const said = lines(sentAt(`${m.day} 08:00`));
    for (const line of said)
      expect(line).not.toMatch(
        /[{}]|\/api\/|HTTP \d|Runbook|x in a row|[a-z][A-Z]|_|\p{Extended_Pictographic}/u
      );
  });

  it('two alerts for one problem are one line, and both are recorded as told', () => {
    play(MORNINGS[2], true);
    sentAt('2026-12-28 08:00');
    // Monday's close: four alerts. The jackpot payout and the low chip messages: one each.
    expect(
      db.one(
        'SELECT cardinality(incident_ids) FROM smarter_private.reliability_owner_money_summaries'
      )
    ).toBe('6');
  });

  it('a daily check that could not run is told when it fails again, and one that found something at once', () => {
    const cage = '/api/internal/commander-cage-reconciliation';
    const unreadable =
      'failed 1x in a row. Last: HTTP 500 {"ok":false,"failure_code":"VENUE_UNREADABLE"';
    const differs =
      'failed 1x in a row. Last: HTTP 500 {"ok":false,"failure_code":"DRAWER_FIGURES_DISAGREE"';
    const raise = (a: Alert) => hears(alert(a.name, a.cls, a.state, [], 'critical', a));
    expect([
      raise(job(cage, '2026-12-26 05:10', unreadable)),
      raise(job(cage, '2026-12-26 05:10', unreadable, { last: '2026-12-27 05:10' })),
      raise(job(cage, '2026-12-26 05:10', differs)),
      // Every hour or oftener: its own threshold has passed when it is raised.
      raise(job('/api/cron/table-socket-probe', '2026-12-31 09:48', 'failed 3x in a row')),
      raise(job('/api/internal/a-new-job', '2026-12-31 09:48', 'failed 1x in a row')),
    ]).toEqual(['f', 't', 't', 't', 't']);
  });

  it('a room that is closed is for the agents, and a real room is told before it', () => {
    const watch = '/api/internal/commander-tournament-watch-money';
    const at = '2026-12-27 03:29';
    const found =
      'failed 1x in a row. Last: HTTP 500 {"ok":false,"problems":[{"tournament_id":"57a2';
    const rooms = (...venues: (number | null)[]) =>
      db.sql(
        `UPDATE public.cron_execution_log SET result = ${lit(
          JSON.stringify({
            problems: venues.map((venue_id) => ({ name: 'Noon', detail: 'Short By 5', venue_id })),
          })
        )} WHERE job_name LIKE '%/money'`
      );
    const a = job(watch, at, found);
    const i = alert(a.name, a.cls, a.state, [], 'critical', a);
    const line = () => db.one(`SELECT smarter_private.owner_issue_line('${id(i)}', now())`);
    const before = db.one(
      `SELECT result FROM public.cron_execution_log WHERE job_name LIKE '%/money'`
    );
    rooms(1996);
    expect(hears(i)).toBe('f');
    // The closed one comes first in the run; he gets the real one.
    rooms(1996, 7);
    expect(hears(i)).toBe('t');
    expect(line()).toContain('Noon at Riverside Card Room: short by 5');
    // A room that cannot be read, a problem without a room and a run that is gone are told.
    for (const venue of [99, null]) {
      rooms(venue);
      expect(hears(i), String(venue)).toBe('t');
    }
    for (const [active, on] of [
      [false, true],
      [true, false],
    ]) {
      db.sql(
        `UPDATE public.poker_venues SET is_active = ${active}, commander_enabled = ${on} WHERE id = 1996`
      );
      rooms(1996);
      expect(hears(i), `active ${active}, on ${on}`).toBe('t');
    }
    db.sql(`UPDATE public.poker_venues SET is_active = false, commander_enabled = false WHERE id = 1996;
      UPDATE public.cron_execution_log SET status = 'gone' WHERE job_name LIKE '%/money';`);
    expect(hears(i)).toBe('t');
    db.sql(
      `UPDATE public.cron_execution_log SET status = 'error', result = ${lit(before)} WHERE job_name LIKE '%/money'`
    );
  });

  it('a job no player or room notices stays with the agents for a week', () => {
    const path = '/api/internal/commander-telemetry-retention';
    const raise = (last: string) => {
      const a = job(path, '2026-12-29 04:17', 'failed 2x in a row', { last });
      return hears(alert(a.name, a.cls, 'stale_unverified', [], 'critical', a));
    };
    expect([raise('2027-01-01 04:17'), raise('2027-01-06 04:17')]).toEqual(['f', 't']);
  });

  it('what was kept for the agents is told later without a new alert, once', () => {
    const cage = '/api/internal/commander-cage-reconciliation';
    const a = job(cage, '2027-01-04 05:10', 'failed 1x in a row. Last: HTTP 401 {');
    const i = alert(a.name, a.cls, a.state, [], 'critical', a);
    expect(sentAt('2027-01-04 08:00')).toBe('');
    db.sql(
      `UPDATE smarter_private.reliability_incidents SET last_firing_at = ${central('2027-01-05 05:10')} WHERE id = '${id(i)}';`
    );
    expect(lines(sentAt('2027-01-05 08:00'))).toEqual([
      `The nightly check of Club Commander cash drawers is failing. First seen Jan 4 5:10 AM. ${open}`,
    ]);
    sentAt('2027-01-06 08:00');
    expect(db.one('SELECT count(*) FROM public.push_outbox')).toBe('1');
  });

  it('an alert raised before this was installed and never told is not old news for him', () => {
    alert('TextsNotWorking', 'monitoring_self', 'stale_unverified');
    db.sql('DELETE FROM smarter_private.reliability_notification_incidents');
    expect(sentAt('2027-01-04 08:00')).toBe('');
  });

  it('a morning with nothing to tell sends nothing, and neither does the rest of that day', () => {
    alert('EngineUnreachable', 'engine_crash', 'recovered');
    alert('fn_ca_ledger_replay', money, 'verifying');
    expect(sentAt('2026-12-30 08:00')).toBe('');
    // December 30, 1:11 PM: the first new issue of the day used to go at once.
    const late = one('SignupFunnelHealth', 'unclassified', '2026-12-30 09:00', {
      summary: 'Players are not being told: x',
    });
    alert(late.name, late.cls, late.state, [], 'critical', late);
    expect(sentAt('2026-12-30 13:11')).toBe('');
    expect(db.one('SELECT count(*) FROM public.push_outbox')).toBe('0');
    expect(lines(sentAt('2026-12-31 08:00'))).toHaveLength(1);
  });

  it('never a warning or a drill, and one that only went quiet stays', () => {
    expect([
      hears(alert('TournamentNeverStarted', 'tournament_lifecycle', 'escalated', [], 'warning')),
      hears(alert('ReliabilityDrillTableStopped', 'table_liveness', 'escalated')),
      hears(alert('TournamentNeverStarted', 'tournament_lifecycle', 'stale_unverified')),
    ]).toEqual(['f', 'f', 't']);
  });

  it('what the door kept for the agents is not listed, through the finding, its mirror or the alert beside it', () => {
    finding(900_001, 'ca_diamond_incidents', 'agents');
    finding(900_002, 'promo_job:untracked_leak', 'agents');
    finding(900_003, 'weekly-close:payouts', 'agents');
    db.sql(
      `INSERT INTO public.financial_alerts (id, severity, source, message, context, resolved) VALUES ('${id(900_010)}', 'critical', 'drift_incident:test', 'm', '{"incident_id": "${id(900_001)}"}', true);`
    );
    expect([
      hears(
        alert('a', money, 'escalated', [`drift-incidents:ca_diamond_incidents:${id(900_001)}`])
      ),
      hears(
        alert('b', money, 'escalated', [
          `financial-alerts:drift_incident:ca_diamond_incidents:${id(900_010)}`,
        ])
      ),
      hears(alert('c', money, 'escalated', ['promo-leak-watch:promo_untracked_leak:active'])),
      hears(
        alert('d', money, 'escalated', [
          `weekly-payout:close-check:2026-12-28T08:00Z:${id(5)}:payouts`,
        ])
      ),
    ]).toEqual(['f', 'f', 'f', 'f']);
  });

  it('what was sent, what still waits and what never came to the door stay', () => {
    finding(900_001, 'ca_diamond_incidents', 'page');
    finding(900_002, 'ca_diamond_incidents', null);
    finding(900_003, 'ca_diamond_incidents', 'agents');
    const member = (f: number) => `drift-incidents:ca_diamond_incidents:${id(f)}`;
    expect([
      hears(alert('a', money, 'escalated', [member(900_001)])),
      hears(alert('b', money, 'escalated', [member(900_002)])),
      hears(alert('c', money, 'escalated', [member(900_001), member(900_003)])),
      // No finding behind it: a filing that failed must not hide the alert.
      hears(
        alert('d', money, 'escalated', [
          `weekly-payout:close-check:2026-12-28T08:00Z:${id(5)}:square_ups`,
        ])
      ),
      hears(alert('e', money, 'escalated', ['worldhub:StripeVipPaymentUnconfirmed'])),
    ]).toEqual(['t', 't', 't', 't', 't']);
  });
});
