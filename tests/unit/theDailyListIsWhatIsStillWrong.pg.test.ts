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
type Alert = [name: string, how: string, state: string, count?: number];
const money = 'money_integrity';

/** day: what was escalated, what the old rule would have listed, what he is told now. */
const MORNINGS: { day: string; alerts: Alert[]; before: number; now: string[] }[] = [
  {
    day: '2026-12-26',
    alerts: [
      ['commander-tournament-watch-live', 'monitoring_self', 'escalated'],
      ['commander-cage-reconciliation', 'monitoring_self', 'escalated'],
      ['meta-oauth-canary', 'monitoring_self', 'escalated'],
      ['MetaOAuthCanaryFailed', 'product_health', 'escalated'],
      ['CredentialNeedsRenewal', 'unclassified', 'escalated'],
      ['TournamentNeverStarted', 'tournament_lifecycle', 'recovered', 9],
    ],
    before: 0,
    now: [
      'commander-tournament-watch-live',
      'commander-cage-reconciliation',
      'meta-oauth-canary',
      'MetaOAuthCanaryFailed',
      'CredentialNeedsRenewal',
    ],
  },
  {
    day: '2026-12-27',
    alerts: [
      ['MondayCloseBlockerFoundEarly', money, 'escalated'],
      ['OpenClawFleetLongSilence', 'monitoring_self', 'escalated'],
      ['commander-tournament-watch-money', 'monitoring_self', 'escalated'],
      ['ProviderAccountChange', 'security_access', 'escalated'],
      ['ProviderAccountEvent', 'security_access', 'escalated'],
      ['fn_ca_post_commit_lag_watch', money, 'recovered', 18],
      ['lightning_alerts', 'table_liveness', 'recovered', 10],
    ],
    before: 19,
    now: [
      'MondayCloseBlockerFoundEarly',
      'OpenClawFleetLongSilence',
      'commander-tournament-watch-money',
      'ProviderAccountChange',
      'ProviderAccountEvent',
    ],
  },
  {
    day: '2026-12-28',
    alerts: [
      ['FeeReconciler.exhausted', money, 'escalated'],
      ['fn_union_treasury_selftest', money, 'escalated'],
      ['MondayCloseBlockerFoundEarly', money, 'escalated'],
      ['union_accounting_scheduler', money, 'escalated'],
      ['weekly_club_accounting', money, 'escalated'],
      ['commander-credential-expiry-watch', 'monitoring_self', 'escalated'],
      ['ProviderAccountEvent', 'security_access', 'escalated'],
      ['SignupFunnelHealth', 'unclassified', 'escalated'],
      ['MondayCloseCheckMismatch', money, 'recovered'],
      ['fn_ca_bust_backlog_page', 'tournament_lifecycle', 'recovered', 23],
    ],
    before: 6,
    now: [
      'FeeReconciler.exhausted',
      'fn_union_treasury_selftest',
      'MondayCloseBlockerFoundEarly',
      'union_accounting_scheduler',
      'weekly_club_accounting',
      'commander-credential-expiry-watch',
      'ProviderAccountEvent',
      'SignupFunnelHealth',
    ],
  },
  {
    day: '2026-12-29',
    alerts: [
      ['commander-telemetry-retention', 'monitoring_self', 'escalated'],
      ['ProviderAccountEvent', 'security_access', 'escalated'],
      ['ledger_reconcile_log:bbj_over_spec', money, 'recovered', 3],
      ['fn_ca_hand_gap_watch', 'table_liveness', 'recovered', 18],
    ],
    before: 3,
    now: ['commander-telemetry-retention', 'ProviderAccountEvent'],
  },
  {
    day: '2026-12-30',
    alerts: [
      ['ProviderAccountEvent', 'security_access', 'escalated'],
      ['SignupFunnelHealth', 'unclassified', 'escalated'],
      ['fn_ca_post_commit_lag_watch', money, 'verifying', 2],
      ['promo_job:unlock_recount', money, 'verifying'],
      ['fn_ca_hand_gap_watch', 'table_liveness', 'verifying', 13],
      ['fn_ca_bust_backlog_page', 'tournament_lifecycle', 'recovered'],
    ],
    before: 3,
    now: ['ProviderAccountEvent', 'SignupFunnelHealth'],
  },
  {
    day: '2026-12-31',
    alerts: [
      ['SpinHumanWaitingForOpponents', 'spin_lifecycle', 'escalated'],
      ['SpinFleetProducingNothing', 'spin_lifecycle', 'verifying'],
      ['PokerSettlementBlocked', money, 'recovered', 4],
      ['EngineUnreachable', 'engine_crash', 'recovered', 23],
    ],
    before: 4,
    now: ['SpinHumanWaitingForOpponents'],
  },
  {
    day: '2027-01-01',
    alerts: [
      // Its finding was false, and its second reading keeps it for the agents.
      ['ca_diamond_incidents', money, 'escalated held'],
      ['video-library-reels', 'monitoring_self', 'escalated'],
      ['VercelDeploymentFailed', 'release', 'escalated'],
      ['PromoUntrackedLeakDetected', money, 'recovered'],
      ['PlayerCheckFailing', 'client_health', 'recovered', 18],
    ],
    before: 2,
    now: ['video-library-reels', 'VercelDeploymentFailed'],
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
    CREATE TABLE smarter_private.reliability_alert_members (member_key text, fingerprint text, last_firing_at timestamptz);
    CREATE TABLE smarter_private.reliability_notifications (id bigint PRIMARY KEY, state text DEFAULT 'queued', kind text DEFAULT 'escalation', attempts integer DEFAULT 0, last_error text, message_id uuid, sent_at timestamptz,
      push_outbox_id uuid, push_state text, push_detail text);
    CREATE TABLE smarter_private.reliability_notification_incidents (notification_id bigint, incident_id uuid);
    CREATE TABLE smarter_private.reliability_incident_events (incident_id uuid, kind text, detail jsonb);
    CREATE TABLE smarter_private.reliability_owner_money_summaries (summary_date date PRIMARY KEY, notification_ids bigint[], incident_ids uuid[], body text, message_id uuid, push_outbox_id uuid);
    ALTER TABLE smarter_private.reliability_settings ADD COLUMN IF NOT EXISTS owner_user_id uuid;
    CREATE TABLE IF NOT EXISTS public.push_outbox (id uuid DEFAULT gen_random_uuid());
    ALTER TABLE public.push_outbox ADD COLUMN IF NOT EXISTS recipient_user_id uuid, ADD COLUMN IF NOT EXISTS title text, ADD COLUMN IF NOT EXISTS body text, ADD COLUMN IF NOT EXISTS url text, ADD COLUMN IF NOT EXISTS event text,
      ADD COLUMN IF NOT EXISTS tag text, ADD COLUMN IF NOT EXISTS status text, ADD COLUMN IF NOT EXISTS failure_reason text, ADD COLUMN IF NOT EXISTS related_entity_id uuid;
    CREATE OR REPLACE FUNCTION smarter_private.ca_owner_money_incident_line(p uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT alertname || '.' FROM smarter_private.reliability_incidents WHERE id = p $$;
    DROP FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb);
    CREATE FUNCTION public.fn_send_message_once(uuid, uuid, uuid, text, text, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('message_id', gen_random_uuid()) $$;`);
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
/** One critical alert waiting for the morning. Returns its number. */
const alert = (
  name: string,
  cls: string,
  state: string,
  members: string[] = [],
  severity = 'critical'
) => {
  n += 1;
  db.sql(`INSERT INTO smarter_private.reliability_incidents (id, fingerprint, opened_at, incident_class, severity, status, alertname, title, group_key)
      VALUES ('${id(n)}', 'f${n}', '2026-12-25 15:00+00'::timestamptz + interval '${n} seconds', '${cls}', '${severity}', '${state}', '${name}', '${name}', '${cls}|${name}');
    INSERT INTO smarter_private.reliability_notifications (id) VALUES (${n});
    INSERT INTO smarter_private.reliability_notification_incidents VALUES (${n}, '${id(n)}');
    ${members.map((m) => `INSERT INTO smarter_private.reliability_alert_members VALUES ('${m}', 'f${n}', now());`).join('\n')}`);
  return n;
};
const finding = (f: number, source: string, verdict: 'page' | 'agents' | null) =>
  db.sql(`INSERT INTO public.ca_drift_incidents (id, source, dedupe_key) VALUES ('${id(f)}', '${source}', 'k${f}');
    INSERT INTO smarter_private.ca_money_second_readings (incident_id, source, notify_kind, headline, due_at, decided_at, verdict)
    VALUES ('${id(f)}', '${source}', 'notified', 'h', now(), ${verdict ? 'now()' : 'NULL'}, ${verdict ? `'${verdict}'` : 'NULL'});`);
const hears = (i: number) => db.one(`SELECT smarter_private.reliability_owner_hears('${id(i)}')`);
/** The message of that morning, as [how many it says, the lines]. */
const morning = (day: string): [number, string[]] => {
  db.one(`SELECT smarter_private.reliability_owner_money_summary('${day} 14:00:00+00')`);
  const body = db.one('SELECT body FROM smarter_private.reliability_owner_money_summaries');
  const count = Number(/(\d+) new critical/.exec(body)?.[1] ?? 0);
  return [count, [...body.matchAll(/^- (.+)\.$/gm)].map((m) => m[1])];
};
const play = ({ alerts }: (typeof MORNINGS)[number]) => {
  for (const [name, cls, state, count = 1] of alerts)
    for (let i = 0; i < count; i += 1) {
      const held = state.endsWith(' held');
      const f = 900_000 + n;
      if (held) finding(f, name, 'agents');
      alert(
        name,
        cls,
        state.replace(' held', ''),
        held ? [`drift-incidents:${name}:${id(f)}`] : []
      );
    }
};

describe('BEFORE: critical money alerts and nothing else, cleared or not', () => {
  it.each(MORNINGS)('$day', (m) => {
    play(m);
    expect(morning(m.day)[0]).toBe(m.before);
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

  it.each(MORNINGS)('$day: what was still wrong at 8 AM, once, in one message', (m) => {
    play(m);
    const [count, lines] = morning(m.day);
    expect(count).toBe(m.now.length);
    expect(lines).toEqual(m.now.slice(0, 6));
    db.one(`SELECT smarter_private.reliability_owner_money_summary('${m.day} 20:00:00+00')`);
    expect(db.one('SELECT count(*) FROM public.push_outbox')).toBe('1');
  });

  it('a morning with nothing still wrong is silent', () => {
    alert('EngineUnreachable', 'engine_crash', 'recovered');
    alert('fn_ca_ledger_replay', money, 'verifying');
    db.one(`SELECT smarter_private.reliability_owner_money_summary('2026-12-31 14:00:00+00')`);
    expect(db.one('SELECT count(*) FROM smarter_private.reliability_owner_money_summaries')).toBe(
      '0'
    );
    expect(db.one('SELECT count(*) FROM public.push_outbox')).toBe('0');
  });

  it('never a warning or a drill, and one that only went quiet stays', () => {
    expect([
      hears(alert('TournamentNeverStarted', 'tournament_lifecycle', 'escalated', [], 'warning')),
      hears(alert('ReliabilityDrillTableStopped', 'table_liveness', 'escalated')),
      hears(alert('commander-telemetry-retention', 'monitoring_self', 'stale_unverified')),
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
