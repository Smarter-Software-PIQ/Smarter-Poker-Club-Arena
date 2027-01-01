import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { installNewest } from '../helpers/newestFunctionText';
import { DAN, MONDAY_CLOSE, monday, startMondayClose } from '../helpers/mondayClose';

/**
 * THE MONDAY CLOSE IS JUDGED WHEN IT IS FINISHED, on real isolated PostgreSQL.
 *
 * December 28, 2026: the check told him at 4:37 AM Central that the clubs' documents
 * total 0.00 against 262,248.51, and at 5:07 AM that they match. The documents were
 * delivered at 4:38:00 and the close finished at 8:17 AM. That Monday is run on the
 * functions of that day, on the ones production holds, and on the fixed ones.
 */
const MIGRATION = migration('_the_monday_close_is_judged_when_it_is_finished.sql');
const FALSE_ONE =
  'Club rakeback documents total 0.00 but the union-to-clubs round paid 262,248.51.';

let db: OwnerAlertRoute;
let day: ReturnType<typeof monday>;
beforeAll(() => {
  db = startMondayClose('monday-close');
  day = monday(db);
}, 60_000);
afterAll(() => db?.stop());

/** What he was told, oldest first: what the check posted itself, or what the door sent. */
const told = (): string[] =>
  JSON.parse(
    db.one(
      `SELECT COALESCE(json_agg(message ORDER BY created_at), '[]') FROM public.notifications WHERE user_id = '${DAN}' AND type IN ('financial_incident', 'weekly_close_check')`
    )
  );
const round = () => db.session('CALL smarter_private.ca_ten_second_round();');
/** The thirty seconds a finding waits, and the ten second job after them. */
const secondReading = async () => {
  db.sql(
    `UPDATE smarter_private.ca_money_second_readings SET due_at = due_at - interval '31 seconds', found_at = found_at - interval '31 seconds' WHERE decided_at IS NULL;`
  );
  await round();
};
const findings = () =>
  db.one(
    `SELECT COALESCE(string_agg(source || ' ' || status, ', ' ORDER BY created_at), '') FROM public.ca_drift_incidents WHERE source LIKE 'weekly-close:%'`
  );
beforeEach(async () => {
  await round();
  db.sql(`TRUNCATE public.union_accounting_runs, public.union_settlement_rounds, public.chip_ledger, public.settlement_invoices, public.accounting_invoice_deliveries, smarter_private.weekly_club_rakeback_documents,
      smarter_private.weekly_close_checks, public.ca_incident_notify_ledger, smarter_private.ca_money_second_readings, smarter_private.ca_owner_pages;
    DELETE FROM public.notifications; DELETE FROM public.ca_drift_incidents; 
    UPDATE public.operational_alert_events SET source = 'before', event_key = event_key || ':' || id, status = 'resolved';
    UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0;`);
});

describe('BEFORE', () => {
  it('that Monday was two messages about nothing', () => {
    db.sql(installNewest('weekly_close_check_payouts', '20261229141500'));
    day.paid();
    day.check('10:37');
    expect(told()).toEqual([FALSE_ONE]);
    day.documents();
    day.check('11:07');
    expect(told()).toEqual([FALSE_ONE, 'Everything the earlier check flagged now adds up.']);
  });

  it('the wait production holds ends after two hours and says it again while the close still runs', () => {
    db.sql(installNewest('weekly_close_check_payouts', MONDAY_CLOSE));
    day.paid();
    day.check('12:07');
    expect(told()).toEqual([FALSE_ONE]);
    // The close itself is complete by now, and no member club has a run of its own.
    day.documents();
    day.finished();
    expect(
      db.one(
        `SELECT count(*) FROM public.union_accounting_runs WHERE scope_kind = 'club' AND status = 'complete'`
      )
    ).toBe('0');
  });
});

describe('with the migration', () => {
  it('installs on the bodies production holds and sends nothing', () => {
    db.sql(MIGRATION);
    expect(told()).toEqual([]);
    expect(findings()).toBe('');
  });

  it('that Monday is no message at all', async () => {
    day.paid();
    day.check('10:37');
    day.documents();
    day.check('11:07');
    day.check('14:07');
    day.finished();
    day.check('14:37');
    day.check('16:07');
    await secondReading();
    expect([told(), findings()]).toEqual([[], '']);
    expect(
      db.one(
        `SELECT string_agg(part || ' ' || all_match, ', ' ORDER BY part) FROM smarter_private.weekly_close_checks`
      )
    ).toBe('close true, payouts true, square_up_delivery true, square_ups true');
  });

  it('a close that is not finished at 10 AM is one finding, said once, and closes in silence', async () => {
    day.paid();
    day.check('15:37');
    expect(findings()).toBe('');
    day.check('16:07');
    await round();
    expect([told(), findings()]).toEqual([[], 'weekly-close:close open']);
    await secondReading();
    const [only, ...more] = told();
    expect(more).toEqual([]);
    expect(only).toContain('The close was due at 4:00 AM Central and has not finished.');
    expect(only).toContain('player rakeback is paid, square-ups are not issued');
    day.check('16:37');
    await secondReading();
    day.documents();
    day.finished();
    day.check('17:07');
    await secondReading();
    expect(told()).toHaveLength(1);
    expect(findings()).toBe('weekly-close:close resolved');
  });

  it('a close that never started is the same finding', async () => {
    day.check('16:07');
    await secondReading();
    expect(told()[0]).toContain('Club rakeback is not paid');
  });

  it('a real difference in a finished close is read twice, then sent once with its figures', async () => {
    day.paid();
    day.documents();
    db.sql(
      `UPDATE smarter_private.weekly_club_rakeback_documents SET rakeback = rakeback - 10 WHERE fees = 2660.08;`
    );
    day.finished();
    day.check('14:37');
    await round();
    expect(told()).toEqual([]);
    await secondReading();
    const sent = told();
    expect(sent.some((m) => m.includes('262,238.51') && m.includes('262,248.51'))).toBe(true);
    day.check('15:07');
    await secondReading();
    expect(told()).toEqual(sent);
    // It is corrected: every finding closes and nothing is said.
    db.sql(
      `UPDATE smarter_private.weekly_club_rakeback_documents SET rakeback = rakeback + 10 WHERE fees = 2660.08;`
    );
    day.check('15:37');
    await secondReading();
    expect(told()).toEqual(sent);
    expect(findings()).not.toContain('open');
  });

  it('a difference that is gone at the second reading stays with the agents', async () => {
    day.paid();
    day.documents();
    db.sql(`UPDATE smarter_private.weekly_club_rakeback_documents SET fees = fees + 1;`);
    day.finished();
    db.sql(
      `UPDATE public.settlement_invoices i SET breakdown = breakdown || jsonb_build_object('rake_generated', d.fees, 'union_fee_kept', d.fees - d.rakeback) FROM smarter_private.weekly_club_rakeback_documents d WHERE d.club_id = i.club_id;`
    );
    day.check('14:37');
    expect(findings()).toContain('weekly-close:payouts open');
    db.sql(`UPDATE smarter_private.weekly_club_rakeback_documents SET fees = fees - 1;
      UPDATE public.settlement_invoices i SET breakdown = breakdown || jsonb_build_object('rake_generated', d.fees, 'union_fee_kept', d.fees - d.rakeback) FROM smarter_private.weekly_club_rakeback_documents d WHERE d.club_id = i.club_id;`);
    await secondReading();
    expect(told()).toEqual([]);
  });

  it('another fault in the same part is another message', async () => {
    day.paid();
    day.documents();
    day.finished();
    db.sql(
      `UPDATE public.chip_ledger SET amount = amount - 5 WHERE amount = 2394.06 AND category = 'rakeback';`
    );
    day.check('14:37');
    await secondReading();
    expect(told()).toHaveLength(1);
    db.sql(`UPDATE public.union_settlement_rounds SET amount = 7 WHERE round_no = 3;`);
    day.check('15:07');
    await secondReading();
    expect(told()).toHaveLength(2);
    expect(findings()).toBe('weekly-close:payouts resolved, weekly-close:payouts open');
  });

  it('a check that does not run is said once after a second reading, and clears in silence', async () => {
    day.ran('17:00');
    expect(told()).toEqual([]);
    await secondReading();
    day.ran('18:00');
    await secondReading();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain('It does not mean a number is wrong.');
    // It runs again: the clock of the check is the real one here.
    day.paid();
    day.check('16:07');
    await secondReading();
    db.sql(`UPDATE smarter_private.weekly_close_checks SET checked_at = '2026-12-28 18:30+00';`);
    day.ran('19:00');
    expect(findings()).toContain('weekly-close:not_running resolved');
    expect(told().filter((m) => m.includes('has not run'))).toHaveLength(1);
  });

  it('a rehearsal writes nothing', () => {
    db.sql(`SELECT smarter_private.weekly_close_tick('2026-12-28 16:07+00', true, false, NULL);`);
    expect([
      findings(),
      db.one('SELECT count(*) FROM smarter_private.weekly_close_checks'),
    ]).toEqual(['', '0']);
  });
});
