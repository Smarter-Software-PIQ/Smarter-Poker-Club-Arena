import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HIS_CLUB, migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { AUDIT, RULE_FIXED, installLeakRule, startPromoAudit } from '../helpers/promoAuditRoute';
import { functionNow } from '../helpers/newestFunctionText';

/**
 * A PROMO LEAK TAKES THE ONE DOOR TO THE OWNER, on real isolated PostgreSQL.
 *
 * December 31, 2026: the hourly promo audit told him at 10:35, 11:35 AM and
 * 12:35 PM that 6.51, 10.01 and 3.50 chips had leaked. The ten prizes below are
 * the ones it named, with their times and amounts (ca_promo_leak_audit_runs
 * bd94d7f8, dabedffa, f14ca3eb). All ten came from spins paid with bought
 * Diamonds. The same three runs are made on the audit production holds, then on
 * the fixed one.
 */
const MIGRATION = migration('_a_promo_leak_takes_the_one_door_to_the_owner.sql');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLAYER = id(4);
const TESTER = id(3);
const PRIZES: [string, number][] = [
  ['10:26:15', 1.51],
  ['10:26:26', 2],
  ['10:26:41', 1],
  ['10:26:54', 0.5],
  ['10:27:11', 0.5],
  ['10:27:25', 1],
  ['11:10:18', 0.5],
  ['11:10:31', 0.5],
  ['11:10:45', 1],
  ['11:11:13', 1.5],
];
const minutes = (clock: string) => {
  const [h, m, s] = clock.split(':').map(Number);
  return h * 60 + m + (s ?? 0) / 60;
};

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startPromoAudit('promo-one-door');
  db.sql(
    `INSERT INTO public.test_accounts VALUES ('${TESTER}'); INSERT INTO public.profiles (id, is_horse) SELECT owner_id, false FROM public.clubs WHERE id = '${HIS_CLUB}'; INSERT INTO public.profiles (id, is_horse) VALUES ('${PLAYER}', false), ('${TESTER}', false);`
  );
}, 60_000);
afterAll(() => db?.stop());

const bells = () =>
  Number(db.one(`SELECT count(*) FROM public.notifications WHERE type = 'financial_incident'`));
const messages = () => Number(db.one('SELECT count(*) FROM public.social_messages'));
const audit = () => db.sql('SELECT public.fn_ca_promo_run_scheduled_leak_audit(2);');
const round = () => db.session('CALL smarter_private.ca_ten_second_round();');
const incidents = () =>
  db.one(
    `SELECT COALESCE(string_agg(status || ' x' || occurrences || ' ' || discrepancy_amount, ', ' ORDER BY detected_at), '') FROM public.ca_drift_incidents WHERE source = 'promo_job:untracked_leak'`
  );
/** The agents' alert. Its receipt closes it in production, by a trigger this harness does not have. */
const inbox = () =>
  db.one(
    `SELECT CASE WHEN bool_or(event_key LIKE '%:resolved') THEN 'resolved' ELSE max(status) END FROM public.operational_alert_events WHERE source = 'promo-leak-watch'`
  );
const decision = () =>
  db.one(
    `SELECT COALESCE(verdict, 'waiting') || ': ' || COALESCE(reason, '') FROM smarter_private.ca_money_second_readings ORDER BY found_at DESC LIMIT 1`
  );
/** Time passes: everything that happened is that much older. */
const pass = (seconds: number) => {
  const by = `interval '${seconds} seconds'`;
  db.sql(`UPDATE public.leaks SET created_at = created_at - ${by};
    UPDATE public.ca_promo_leak_audit_runs SET checked_at = checked_at - ${by}, window_since = window_since - ${by};
    UPDATE public.notifications SET created_at = created_at - ${by};
    UPDATE public.ca_drift_incidents SET last_seen_at = last_seen_at - ${by}, detected_at = detected_at - ${by}, created_at = created_at - ${by},
      metadata = CASE WHEN metadata ? 'window_since' THEN metadata || jsonb_build_object('window_since', (metadata ->> 'window_since')::timestamptz - ${by}) ELSE metadata END WHERE status <> 'resolved';
    UPDATE smarter_private.ca_money_second_readings SET due_at = due_at - ${by}, found_at = found_at - ${by}, decided_at = decided_at - ${by};`);
};
const leak = (n: number, amount: number, ago: string, who = PLAYER) =>
  db.sql(
    `INSERT INTO public.leaks VALUES ('${id(n)}', clock_timestamp() - interval '${ago}', '${HIS_CLUB}', '${who}', ${amount}, 'wheel_prize');`
  );
/** The hour between two audits, with the ten second job after the second reading is due. */
const hour = async () => {
  pass(31);
  await round();
  pass(3569);
};
beforeEach(async () => {
  await round();
  db.sql(`TRUNCATE public.leaks, public.ca_promo_leak_audit_runs, public.ca_incident_notify_ledger, smarter_private.ca_money_second_readings, smarter_private.ca_owner_pages, smarter_private.ca_owner_game_firings, public.promo_steps_failed;
          DELETE FROM public.notifications; DELETE FROM public.ca_drift_incidents; UPDATE public.operational_alert_events SET source = 'before', event_key = event_key || ':' || id, status = 'resolved';
          UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0;`);
});

/** The morning of December 31: what each audit found, and how many messages he had after it. */
const morning = async () => {
  const told: number[] = [];
  for (const clock of ['10:35', '11:35', '12:35', '13:35']) {
    const now = minutes(clock);
    db.sql('DELETE FROM public.leaks;');
    PRIZES.forEach(([at, amount], i) => {
      if (minutes(at) < now)
        leak(100 + i, amount, `${Math.round((now - minutes(at)) * 60)} seconds`);
    });
    // The check was corrected before the 1:35 PM audit.
    if (clock === '13:35') db.sql('DELETE FROM public.leaks;');
    audit();
    await hour();
    told.push(bells());
  }
  return [
    told,
    db.one(
      `SELECT string_agg(leak_count || ' for ' || total_leak_amount, ', ' ORDER BY checked_at) FROM public.ca_promo_leak_audit_runs`
    ),
  ];
};
/** The same morning on the ledger: ten chip prizes of spins paid with bought Diamonds. */
const morningOnTheLedger = async (bought = true) => {
  const told: number[] = [];
  const found: string[] = [];
  for (const clock of ['10:35', '11:35', '12:35', '13:35']) {
    const now = minutes(clock);
    db.sql(
      'DELETE FROM public.chip_ledger; DELETE FROM public.chip_transactions; DELETE FROM public.wheel_spins;'
    );
    PRIZES.forEach(([at, amount], i) => {
      if (minutes(at) >= now) return;
      const when = `date_trunc('second', clock_timestamp()) - interval '${Math.round((now - minutes(at)) * 60)} seconds'`;
      db.sql(`INSERT INTO public.wheel_spins VALUES ('${id(200 + i)}', '${PLAYER}', ${bought});
        WITH l AS (INSERT INTO public.chip_ledger (id, created_at, club_id, from_type, to_type, to_entity_id, amount, category, idempotency_key)
          VALUES ('${id(100 + i)}', ${when}, '${HIS_CLUB}', 'promo_wallet', 'player_wallet', '${PLAYER}', ${amount}, 'wheel_prize', 'wheel-prize:${id(200 + i)}') RETURNING *)
        INSERT INTO public.chip_transactions SELECT 'wheel_prize', to_entity_id, created_at, jsonb_build_object('spin_id', '${id(200 + i)}', 'funding_key', idempotency_key) FROM l;`);
    });
    audit();
    found.push(
      db.one(
        'SELECT leak_count FROM public.ca_promo_leak_audit_runs ORDER BY checked_at DESC LIMIT 1'
      )
    );
    await hour();
    told.push(bells());
  }
  return [told, found.join(' ')];
};
const FOUND = '6 for 6.51, 10 for 10.01, 4 for 3.50, 0 for 0';

it('BEFORE: the audit is the one production holds, and that morning was three messages', async () => {
  expect(db.image(AUDIT)).toBe('e1489177ada7b57ee793e9dee0073686');
  expect(await morning()).toEqual([[1, 2, 3, 3], FOUND]);
  expect(incidents()).toBe('');
});
it('BEFORE: it also told him at once of a leak of a test account', () => {
  leak(1, 5, '5 minutes', TESTER);
  audit();
  expect(bells()).toBe(1);
});

describe('with the migration', () => {
  it('refuses without the gate, and without the re-check before closing', () => {
    const other = startPromoAudit('promo-no-door', false);
    try {
      expect(() => other.sql(MIGRATION)).toThrow(/install 20270101170500_a_money_alert/);
    } finally {
      other.stop();
    }
    const now = functionNow('fn_ca_promo_run_scheduled_leak_audit', '20270101185500').text;
    db.sql(
      `${functionNow('fn_ca_promo_run_scheduled_leak_audit', '20270101185000').text.replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION')};`
    );
    expect(() => db.sql(MIGRATION)).toThrow(/install 20270101185000_promo_recheck/);
    db.sql(`${now};`);
  }, 60_000);

  it('installs whole and sends nothing', () => {
    const was = [bells(), messages()];
    db.sql(MIGRATION);
    expect([bells(), messages()]).toEqual(was);
  });

  it('that morning is one message, and the finding closes by itself with nothing said', async () => {
    const was = messages();
    expect(await morning()).toEqual([[1, 1, 1, 1], FOUND]);
    expect(messages()).toBe(was + 1);
    expect(incidents()).toBe('resolved x3 3.50');
    expect(inbox()).toBe('resolved');
    expect(db.one('SELECT count(*) FROM public.promo_steps_failed')).toBe('0');
  });

  it('a real leak is not sent at the first reading and is sent at the second', async () => {
    leak(1, 40, '5 minutes');
    audit();
    await round();
    expect([bells(), decision(), inbox()]).toEqual([0, 'waiting:', 'firing']);
    pass(31);
    await round();
    expect([bells(), decision()]).toEqual([1, 'page: its check found it twice']);
  });

  it('a large one is sent at once', () => {
    leak(1, 1200, '5 minutes');
    audit();
    expect(bells()).toBe(1);
  });

  it('one that is tracked by the second reading stays with the agents, and so does a test account', async () => {
    leak(1, 5, '5 minutes');
    audit();
    db.sql('DELETE FROM public.leaks;');
    // Another credit that was not in the finding is the next audit's.
    leak(2, 5, '1 minute');
    pass(31);
    await round();
    expect([bells(), decision(), incidents()]).toEqual([
      0,
      'agents: its check was read again and no longer finds it',
      'open x1 5.00',
    ]);
    db.sql('DELETE FROM public.leaks; DELETE FROM public.ca_drift_incidents;');
    leak(3, 5, '5 minutes', TESTER);
    audit();
    expect([bells(), decision(), inbox()]).toEqual([
      0,
      'agents: it belongs only to test accounts',
      'firing',
    ]);
  });

  it('a credit that leaves the two hours between the readings is still sent', async () => {
    leak(1, 5, '1 hour 59 minutes 45 seconds');
    audit();
    pass(31);
    await round();
    expect([bells(), decision()]).toEqual([1, 'page: its check found it twice']);
  });

  it('a full list that no longer shows the flagged credit is sent, not called gone', async () => {
    leak(1, 5, '90 minutes');
    audit();
    db.sql(
      `INSERT INTO public.leaks SELECT gen_random_uuid(), clock_timestamp() - interval '1 minute', '${HIS_CLUB}', '${PLAYER}', 1, 'wheel_prize' FROM generate_series(1, 50);`
    );
    pass(31);
    await round();
    expect(bells()).toBe(1);
    expect(decision()).toContain('the list of leaks is full');
  });

  it('a flagged credit that only aged out keeps the finding open, and one that is fixed closes it', async () => {
    leak(1, 5, '5 minutes');
    audit();
    await hour();
    pass(3 * 3600);
    audit();
    expect([incidents(), inbox()]).toEqual(['open x1 5.00', 'firing']);
    db.sql('DELETE FROM public.leaks;');
    audit();
    expect([incidents(), inbox(), bells()]).toEqual(['resolved x1 5.00', 'resolved', 1]);
    // The agents' alert was closed by hand and the leak still stands: the finding stays open.
    leak(8, 7, '5 minutes');
    audit();
    await hour();
    db.sql(`UPDATE public.operational_alert_events SET status = 'resolved';`);
    pass(3 * 3600);
    audit();
    expect(incidents()).toContain('open x1 7.00');
    db.sql('DELETE FROM public.leaks;');
    audit();
    expect(incidents()).not.toContain('open');
    db.sql(
      "DELETE FROM public.notifications WHERE created_at > now() - interval '5 hours' AND message LIKE '%7.00%';"
    );
    // It comes back: that is news.
    leak(9, 6, '5 minutes');
    audit();
    await hour();
    expect(bells()).toBe(2);
  });
});

describe('that morning on the ledger, with the check itself', () => {
  it('BEFORE the rule was corrected a second reading found the same and he had one message', async () => {
    installLeakRule(db, RULE_FIXED);
    const was = messages();
    // The last audit finds nothing: by 1:35 PM every prize is older than its two hours.
    expect(await morningOnTheLedger()).toEqual([[1, 1, 1, 1], '6 10 4 0']);
    expect(messages()).toBe(was + 1);
  });

  it('with the rule production holds he has no message: regular chips from bought Diamonds are right', async () => {
    installLeakRule(db);
    const was = messages();
    expect(await morningOnTheLedger()).toEqual([[0, 0, 0, 0], '0 0 0 0']);
    expect([messages(), incidents()]).toEqual([was, '']);
  });

  it('the same ten prizes of reward Diamonds with no play-through are still a leak', async () => {
    expect(await morningOnTheLedger(false)).toEqual([[1, 1, 1, 1], '6 10 4 0']);
  });
});
