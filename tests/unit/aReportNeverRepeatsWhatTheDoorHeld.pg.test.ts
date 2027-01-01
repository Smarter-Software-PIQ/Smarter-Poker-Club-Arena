import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { fixture } from '../helpers/alertWriters';
import { installNewest } from '../helpers/newestFunctionText';
import { DAN, UNION, startMondayClose } from '../helpers/mondayClose';

/**
 * A REPORT NEVER REPEATS WHAT THE DOOR HELD, on real isolated PostgreSQL.
 *
 * The 8 AM money summary of December 28 repeated the false Monday close check, and the
 * one of January 1 the false promo leak and the false Diamond balance. The nightly
 * attestation told him "all green" or counted open incidents. The Monday 4:30 summary
 * runs before any of the last four closes was complete.
 */
const MIGRATION = migration('_a_report_never_repeats_what_the_door_held.sql');
const VERSION = '20270101191500';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startMondayClose('report-and-door');
  db.sql(migration('_the_monday_close_is_judged_when_it_is_finished.sql'));
  db.sql(`CREATE TABLE smarter_private.reliability_incidents (id uuid PRIMARY KEY, fingerprint text, opened_at timestamptz DEFAULT now() - interval '1 hour', incident_class text DEFAULT 'money_integrity',
      severity text DEFAULT 'critical', source text, alertname text, group_key text, title text, latest_evidence jsonb DEFAULT '{}');
    CREATE TABLE smarter_private.reliability_alert_members (member_key text, fingerprint text, last_firing_at timestamptz DEFAULT now());
    CREATE TABLE public.ca_ledger_write_failures (occurred_at timestamptz);
    CREATE TABLE public.chain (checked integer, breaks integer); INSERT INTO public.chain VALUES (20000, 0);
    CREATE FUNCTION public.fn_ca_verify_ledger_chain(integer) RETURNS SETOF public.chain LANGUAGE sql AS $$ SELECT * FROM public.chain $$;
    CREATE FUNCTION public.fn_weekly_accounting_owner_summary(uuid, timestamptz) RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT '{"all_clear": false, "union_run_status": "running", "open_scheduler_alerts": 0, "promo_leak_count": 0, "active_invoices": []}'::jsonb $$;
    ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS metadata jsonb;`);
  for (const fn of ['reliability_owner_hears', 'fn_weekly_accounting_owner_summary_tick'])
    db.sql(installNewest(fn, VERSION));
  // Made in the database and in no migration: the body production held on 2027-01-01.
  db.sql(`${fixture('fn_ca_daily_attestation.124ba38b.sql')};`);
}, 60_000);
afterAll(() => db?.stop());

const told = () =>
  Number(db.one(`SELECT count(*) FROM public.notifications WHERE user_id = '${DAN}'`));
const alert = (n: number, ...members: string[]) => {
  db.sql(`INSERT INTO smarter_private.reliability_incidents (id, fingerprint) VALUES ('${id(n)}', 'f${n}');
    ${members.map((m) => `INSERT INTO smarter_private.reliability_alert_members VALUES ('${m}', 'f${n}');`).join('\n')}`);
  return () => db.one(`SELECT smarter_private.reliability_owner_hears('${id(n)}')`);
};
const finding = (n: number, source: string, verdict: 'page' | 'agents' | null) =>
  db.sql(`INSERT INTO public.ca_drift_incidents (id, source, dedupe_key) VALUES ('${id(n)}', '${source}', 'k${n}');
    INSERT INTO smarter_private.ca_money_second_readings (incident_id, source, notify_kind, headline, due_at, decided_at, verdict)
    VALUES ('${id(n)}', '${source}', 'notified', 'h', now(), ${verdict ? 'now()' : 'NULL'}, ${verdict ? `'${verdict}'` : 'NULL'});`);
beforeEach(() =>
  db.sql(`TRUNCATE smarter_private.reliability_incidents, smarter_private.reliability_alert_members, smarter_private.ca_money_second_readings, public.ca_ledger_write_failures, public.chip_ledger, public.ca_incident_notify_ledger;
    DELETE FROM public.notifications; DELETE FROM public.ca_drift_incidents; UPDATE public.chain SET breaks = 0;`)
);

describe('BEFORE', () => {
  it('a finding the door held is still listed at 8 AM', () => {
    finding(10, 'promo_job:untracked_leak', 'agents');
    expect(alert(1, 'promo-leak-watch:promo_untracked_leak:active')()).toBe('t');
  });
  it('the night report says all green, and counts an incident nobody proved', () => {
    db.sql('SELECT public.fn_ca_daily_attestation();');
    finding(10, 'x', 'agents');
    db.sql('SELECT public.fn_ca_daily_attestation();');
    const titles = db.one(
      `SELECT string_agg(title, ' / ' ORDER BY created_at) FROM public.notifications`
    );
    expect(titles).toContain('all green');
    expect(titles).toContain('attention needed');
  });
  it('the Monday summary calls a close that is still running one that needs attention', () => {
    db.sql('SELECT public.fn_weekly_accounting_owner_summary_tick();');
    expect(
      db.one(`SELECT title || ': ' || message FROM public.notifications WHERE user_id = '${DAN}'`)
    ).toBe(
      'Midway Union Weekly Close Needs Attention: Status: running · Alerts: 0 · Promo leaks: 0.'
    );
  });
});

describe('with the migration', () => {
  it('installs on the bodies production holds and sends nothing', () => {
    db.sql(MIGRATION);
    expect(told()).toBe(0);
  });

  it('what the door held is not in the list, through the finding, its mirror or the alert beside it', () => {
    finding(10, 'ca_diamond_incidents', 'agents');
    db.sql(
      `INSERT INTO public.financial_alerts (id, severity, source, message, context, resolved) VALUES ('${id(20)}', 'critical', 'drift_incident:test', 'm', '{"incident_id": "${id(10)}"}', true);`
    );
    finding(11, 'promo_job:untracked_leak', 'agents');
    finding(12, 'weekly-close:payouts', 'agents');
    expect([
      alert(1, `drift-incidents:ca_diamond_incidents:${id(10)}`)(),
      alert(2, `financial-alerts:drift_incident:ca_diamond_incidents:${id(20)}`)(),
      alert(3, 'promo-leak-watch:promo_untracked_leak:active')(),
      alert(4, `weekly-payout:close-check:2026-12-28T08:00Z:${UNION}:payouts`)(),
    ]).toEqual(['f', 'f', 'f', 'f']);
  });

  it('what was sent, what still waits and what never came to the door stay in the list', () => {
    finding(10, 'ca_diamond_incidents', 'page');
    finding(11, 'ca_diamond_incidents', null);
    finding(12, 'ca_diamond_incidents', 'agents');
    expect([
      alert(1, `drift-incidents:ca_diamond_incidents:${id(10)}`)(),
      alert(2, `drift-incidents:ca_diamond_incidents:${id(11)}`)(),
      // One of its two sources was sent.
      alert(
        3,
        `drift-incidents:ca_diamond_incidents:${id(10)}`,
        `drift-incidents:ca_diamond_incidents:${id(12)}`
      )(),
      // No finding behind it: a filing that failed must not hide the alert.
      alert(4, `weekly-payout:close-check:2026-12-28T08:00Z:${UNION}:square_ups`)(),
      alert(5, 'worldhub:StripeVipPaymentUnconfirmed')(),
      alert(6)(),
    ]).toEqual(['t', 't', 't', 't', 't', 't']);
  });

  it('a quiet night is silent, whatever is open', () => {
    finding(10, 'x', 'agents');
    expect(db.one(`SELECT public.fn_ca_daily_attestation() ->> 'green'`)).toBe('false');
    expect(told()).toBe(0);
  });

  it('a broken chain, a failed write or unclassified chips is a finding and reaches him once', () => {
    db.sql(`UPDATE public.chain SET breaks = 2;
      INSERT INTO public.ca_ledger_write_failures VALUES (now());`);
    db.sql('SELECT public.fn_ca_daily_attestation();');
    db.sql('SELECT public.fn_ca_daily_attestation();');
    expect(
      db.one(
        `SELECT string_agg(message, ' / ') FROM public.notifications WHERE type = 'financial_incident'`
      )
    ).toBe(
      'CRITICAL | The chip ledger, last 24 hours: 1 ledger write(s) failed; 2 break(s) in the last 20000 ledger rows. Read once: this check cannot be read a second time.'
    );
  });

  it('the Monday summary returns what it read and sends nothing', () => {
    expect(
      db.one(
        `SELECT r ->> 'sent' || ' ' || (r #>> '{unions,0,union_run_status}') FROM public.fn_weekly_accounting_owner_summary_tick() r`
      )
    ).toBe('0 running');
    expect(told()).toBe(0);
  });
});
