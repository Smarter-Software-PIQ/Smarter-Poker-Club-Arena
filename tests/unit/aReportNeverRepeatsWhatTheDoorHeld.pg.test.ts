import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { fixture } from '../helpers/alertWriters';
import { installNewest } from '../helpers/newestFunctionText';
import { DAN, UNION, monday, startMondayClose } from '../helpers/mondayClose';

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
    CREATE TABLE public.ca_promo_play_through_grants (source_ref text, amount numeric, granted_at timestamptz);
    CREATE TABLE public.accounting_rakeback_period_calculations (id uuid DEFAULT gen_random_uuid(), period_id uuid DEFAULT gen_random_uuid(), coordinator_union_id uuid, player_id uuid, period_start date, period_end date, rakeback_amount numeric);
    INSERT INTO public.profiles (id, is_horse) VALUES ('${id(50)}', true), ('${id(51)}', false);
    ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS metadata jsonb;`);
  for (const fn of [
    'reliability_owner_hears',
    'fn_weekly_accounting_owner_summary',
    'fn_weekly_accounting_owner_summary_tick',
  ])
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
  db.sql(`TRUNCATE smarter_private.reliability_incidents, smarter_private.reliability_alert_members, smarter_private.ca_money_second_readings, public.ca_ledger_write_failures, public.chip_ledger, public.ca_incident_notify_ledger,
      public.union_accounting_runs, public.union_settlement_rounds, public.settlement_invoices, public.accounting_invoice_deliveries, public.agent_commission_settlements, public.accounting_rakeback_period_calculations,
      smarter_private.weekly_club_rakeback_documents, smarter_private.weekly_close_checks;
    DO $$ BEGIN IF to_regclass('smarter_private.weekly_close_receipts') IS NOT NULL THEN DELETE FROM smarter_private.weekly_close_receipts; END IF; END $$;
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
    db.sql(
      `INSERT INTO public.union_accounting_runs (union_id, scope_kind, scope_id, period_end, status) VALUES ('${UNION}', 'union', '${UNION}', public.fn_union_week_start(now()), 'running');`
    );
    db.sql('SELECT public.fn_weekly_accounting_owner_summary_tick();');
    expect(
      db.one(`SELECT title || ': ' || message FROM public.notifications WHERE user_id = '${DAN}'`)
    ).toBe(
      'Midway Union Weekly Close Needs Attention: Status: running · Alerts: 0 · Promo leaks: 0.'
    );
  });
});

describe('with the migration', () => {
  it('installs on the bodies production holds and sends nothing, and the week already closed stays closed', () => {
    db.sql(MIGRATION);
    expect(told()).toBe(0);
    expect(
      db.one(`SELECT union_id || ' ' || period_end FROM smarter_private.weekly_close_receipts`)
    ).toBe(`${UNION} 2026-12-28 08:00:00+00`);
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
});

/**
 * The last four Mondays (UTC), from production on 2027-01-01: when the run was complete, the
 * square-up documents (from, net, promo credit), what Horses and agents were paid.
 */
const MONDAYS = [
  {
    end: '2026-12-07',
    docs: [
      ['club', 43717.8, 0],
      ['union', 0, 0],
      ['club', 16465.68, 0],
      ['club', 9438.15, 0],
    ],
    horses: 250275.09,
    agents: 2484.52,
    says: 'Week Of Nov 30 To Dec 6. Net Union Receivable: 69,621.63 Chips. Promo Offsets: 0.00. Horse Rakeback: 250,275.09. Agent Commission: 2,484.52.',
  },
  {
    end: '2026-12-14',
    docs: [
      ['club', 12548.57, 0],
      ['union', 0, 0],
      ['union', 5140.57, 0],
      ['club', 7737.18, 0],
    ],
    horses: 101080.02,
    agents: 1851.18,
    says: 'Week Of Dec 7 To Dec 13. Net Union Receivable: 15,145.18 Chips. Promo Offsets: 0.00. Horse Rakeback: 101,080.02. Agent Commission: 1,851.18.',
  },
  {
    end: '2026-12-21',
    docs: [
      ['club', 24880.51, 0],
      ['union', 0, 0],
      ['club', 5131.17, 0],
      ['club', 1844.54, 0],
    ],
    horses: 127809.26,
    agents: 225.22,
    says: 'Week Of Dec 14 To Dec 20. Net Union Receivable: 31,856.22 Chips. Promo Offsets: 0.00. Horse Rakeback: 127,809.26. Agent Commission: 225.22.',
  },
  {
    end: '2026-12-28',
    docs: [
      ['club', 31970.31, 89.43],
      ['union', 0, 0],
      ['union', 1854.38, 5103.54],
      ['club', 18446.54, 141.39],
    ],
    horses: 202096.31,
    agents: 998.3,
    says: 'Week Of Dec 21 To Dec 27. Net Union Receivable: 48,562.47 Chips. Promo Offsets: 5,334.36. Horse Rakeback: 202,096.31. Agent Commission: 998.30.',
  },
] as const;

describe('the weekly close receipt', () => {
  const receipts = (): string[] =>
    JSON.parse(
      db.one(
        `SELECT COALESCE(json_agg(title || ': ' || message ORDER BY created_at), '[]') FROM public.notifications WHERE type = 'accounting_summary' AND user_id = '${DAN}'`
      )
    );
  const receipt = (end: string) =>
    db.one(
      `SELECT smarter_private.weekly_close_receipt('${UNION}', '${end} 08:00+00') ->> 'reason'`
    );
  const totals = (week: (typeof MONDAYS)[number]) => {
    const end = `'${week.end} 08:00+00'::timestamptz`;
    db.sql(`INSERT INTO public.agent_commission_settlements (union_id, period_start, period_end, amount) VALUES ('${UNION}', ${end} - interval '7 days', ${end}, ${week.agents});
      INSERT INTO public.accounting_rakeback_period_calculations (coordinator_union_id, player_id, period_start, period_end, rakeback_amount) VALUES
        ('${UNION}', '${id(50)}', ${end}::date - 7, ${end}::date - 1, ${week.horses}), ('${UNION}', '${id(51)}', ${end}::date - 7, ${end}::date - 1, 17.62);`);
  };
  const documents = (week: (typeof MONDAYS)[number]) =>
    db.sql(
      week.docs
        .map(
          ([
            from,
            net,
            promo,
          ]) => `INSERT INTO public.settlement_invoices (club_id, invoice_type, from_entity_type, net_amount, status, breakdown)
            SELECT club_id, 'union_weekly_squareup', '${from}', ${net}, 'generated', jsonb_build_object('union_id', '${UNION}', 'period_end', '${week.end} 08:00+00', 'weekly_collection', jsonb_build_object('union_promo_credit', ${promo})) FROM public.union_clubs LIMIT 1;`
        )
        .join('\n')
    );

  it.each(MONDAYS)('the Monday of $end: one receipt, with the totals of its documents', (week) => {
    totals(week);
    documents(week);
    db.sql(
      `INSERT INTO public.union_accounting_runs (union_id, scope_kind, scope_id, period_end, status) VALUES ('${UNION}', 'union', '${UNION}', '${week.end} 08:00+00', 'running');`
    );
    // 4:30 AM: the run is not complete yet.
    expect(receipt(week.end)).toBe('close_not_finished');
    db.sql(`UPDATE public.union_accounting_runs SET status = 'complete';`);
    expect(receipt(week.end)).toBe('not_checked_yet');
    db.sql(`INSERT INTO smarter_private.weekly_close_checks (period_end, union_id, part, all_match, counts, findings)
      SELECT '${week.end} 08:00+00', '${UNION}', p, true, '{}', '[]' FROM unnest(ARRAY['payouts', 'square_ups']) p;`);
    receipt(week.end);
    expect(receipt(week.end)).toBe('already_sent');
    expect(receipts()).toEqual([`Midway Union Weekly Close Receipt: ${week.says}`]);
  });

  it('on December 28 the check itself sends it, at the first half hour after the close is complete', () => {
    const day = monday(db);
    day.paid();
    day.documents();
    day.check('10:37');
    day.check('14:07');
    expect(receipts()).toEqual([]);
    day.finished();
    day.check('14:37');
    day.check('15:07');
    db.sql('SELECT public.fn_weekly_accounting_owner_summary_tick();');
    expect(receipts()).toHaveLength(1);
    // He clears his bell: the week is still sent once.
    db.sql('DELETE FROM public.notifications;');
    day.check('15:37');
    expect(receipts()).toEqual([]);
  });

  const difference = () => {
    const day = monday(db);
    day.paid();
    day.documents();
    day.finished();
    db.sql(
      `UPDATE public.chip_ledger SET amount = amount - 5 WHERE amount = 2394.06 AND category = 'rakeback';`
    );
    day.check('14:37');
    return day;
  };
  const decide = async () => {
    db.sql(
      `UPDATE smarter_private.ca_money_second_readings SET due_at = due_at - interval '31 seconds', found_at = found_at - interval '31 seconds' WHERE decided_at IS NULL;`
    );
    await db.session('CALL smarter_private.ca_ten_second_round();');
  };

  it('a difference waits for the gate, then the receipt says it in the words of the finding', async () => {
    const day = difference();
    expect(receipts()).toEqual([]);
    await decide();
    day.check('15:07');
    const words = db.one(
      `SELECT suspected_cause FROM public.ca_drift_incidents WHERE source = 'weekly-close:payouts'`
    );
    expect(words).toContain('KINGS CLUB was credited 2,389.06');
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0].endsWith(` The Books Do Not Agree Yet: ${words}`)).toBe(true);
  });

  it('a difference that is gone at the second reading is not in it', async () => {
    const day = difference();
    db.sql(`UPDATE public.chip_ledger SET amount = amount + 5 WHERE amount = 2389.06;`);
    await decide();
    day.check('15:07');
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0]).not.toContain('Agree');
  });
});
