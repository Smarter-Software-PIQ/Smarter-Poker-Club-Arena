import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HIS_CLUB, migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import {
  goOn,
  installHandWatch,
  installMoneyChecks,
  installResolvers,
  startAlertWriters,
} from '../helpers/alertWriters';
import { newestFunctionText } from '../helpers/newestFunctionText';

/**
 * A MONEY ALERT PROVES ITSELF BEFORE IT REACHES HIS PHONE, on real isolated
 * PostgreSQL (owner order, Dan, 2027-01-01).
 *
 * The five money findings production sent him since 2026-12-15 are raised again
 * with the same words, sources and amounts, first on the route without this
 * migration and then with it. What each check would answer seconds later is
 * taken from how long the incident really stood (see the changelog).
 */
const MIGRATION = migration('_a_money_alert_proves_itself_before_it_reaches_the_owner.sql');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NIGHTLY = id(1);
const TEST_CLUB = id(2);
const TESTER = id(3);
const PLAYER = id(4);

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startAlertWriters('money-alert-proves-itself');
  installResolvers(db);
  installHandWatch(db);
  installMoneyChecks(db);
  db.sql(migration('_an_alert_never_holds_up_the_write_that_raised_it.sql'));
  db.sql(migration('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'));
  db.sql(`INSERT INTO public.test_accounts VALUES ('${TESTER}');
          INSERT INTO public.clubs (id, name, owner_id) VALUES ('${TEST_CLUB}', 'Cert RH', '${TESTER}');
          INSERT INTO public.tournaments (id, name, club_id, status) VALUES ('${NIGHTLY}', 'Nightly 35K (NLH)', '${HIS_CLUB}', 'RUNNING');
          INSERT INTO public.tables (id, name, club_id, status) VALUES ('${id(5)}', 'Cert RH', '${TEST_CLUB}', 'running'), ('${id(6)}', 'PLO4', '${HIS_CLUB}', 'running');
          INSERT INTO public.hand_history (id, table_id) VALUES ('${id(7)}', '${id(5)}'), ('${id(8)}', '${id(6)}');`);
}, 60_000);
afterAll(() => db?.stop());

const json = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
const messages = () => Number(db.one('SELECT count(*) FROM public.social_messages'));
/** The finding's own bell and push; the owner page that follows it adds a second bell. */
const bells = () =>
  Number(
    db.one(
      `SELECT count(*) FROM public.notifications WHERE data ? 'incident_id' AND data ? 'finding_key'`
    )
  );
const last = () => db.one('SELECT content FROM public.social_messages ORDER BY id DESC LIMIT 1');
/** The whole job: pages, then readings, then the pages those made. */
const tenSecondJob = () => db.session('CALL smarter_private.ca_ten_second_round();');
/** Only its readings. */
const read = () => db.sql('CALL smarter_private.ca_money_findings_round();');
const pass = (seconds: number) =>
  db.sql(
    `UPDATE smarter_private.ca_money_second_readings SET due_at = due_at - interval '${seconds} seconds', found_at = found_at - interval '${seconds} seconds', decided_at = decided_at - interval '${seconds} seconds';`
  );
const decision = () =>
  db.one(
    `SELECT COALESCE(verdict, 'waiting') || ': ' || COALESCE(reason, '') FROM smarter_private.ca_money_second_readings ORDER BY found_at DESC LIMIT 1`
  );
const openForTheAgents = (source: string) =>
  db.one(
    `SELECT count(*) > 0 AND (SELECT count(*) > 0 FROM public.operational_alert_events e WHERE e.source LIKE 'drift-incidents%' AND e.payload::text LIKE '%' || min(d.id::text) || '%') FROM public.ca_drift_incidents d WHERE d.status <> 'resolved' AND d.source = '${source}'`
  );
const clear = () =>
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0;
          TRUNCATE smarter_private.ca_owner_pages, smarter_private.ca_owner_game_firings, public.ca_incident_notify_ledger, public.sweep_finds, public.diamond_areas, public.diamond_accounts, public.diamond_breaks, public.ca_diamond_snapshots, public.rake_finds;
          DELETE FROM public.ca_drift_incidents;`);
beforeEach(async () => {
  await tenSecondJob();
  clear();
});

const raise = (source: string, key: string, amount: number | null, metadata: object, more = '') =>
  `SELECT public.fn_ca_raise_drift_incident('${source}', 'ledger_imbalance', 'critical', '${key}', ${amount ?? 'NULL'}, p_layer => 'ledger', p_suspected_cause => 'x'${more}, p_metadata => ${json(metadata)});`;
const diamond = (area: string, detail: string) =>
  raise('ca_diamond_incidents', 'diamond-rule:DR0:health_critical:1', null, {
    asset: 'diamonds',
    rule: 'DR0:health_critical',
    detail: { areas: 1, detail: [{ area, detail, status: 'critical' }] },
  });
const stuck = { tournament_id: NIGHTLY, absent_players: 18, prize_held: 65152.5 };
const sweep = (check: string, rows: object[]) => ({
  raise: raise(`fn_ca_conservation_sweep:${check}`, `sweep:${check}:2026-12-31`, 0, {
    rows,
    row_count: rows.length,
  }),
  stands: rows
    .map((r) => `INSERT INTO public.sweep_finds VALUES ('${check}', ${json(r)});`)
    .join(''),
});
const rake = (hand: number) =>
  raise('ledger_reconcile_log:bbj_over_spec', `lrl:rake_law:${id(hand)}`, 0.06, {
    kind: 'bbj_over_spec',
    hand_id: id(hand),
    occurred_at: new Date().toISOString(),
  });
const accounts = (players: number, tests: number, total: number) =>
  `INSERT INTO public.diamond_accounts VALUES ('player_diamonds', ${players}), ('fixture_accounts', ${tests}), ('diamond_house', 0), ('arena_wallets', NULL), ('register', 0), ('total', ${total});`;

/** What he was sent, what was true, and what the check said when read again. */
const PAGES = [
  {
    page: '465233, Dec 28 6:40 PM: 0.06 chips of jackpot drop at a test club',
    real: false,
    source: 'ledger_reconcile_log:bbj_over_spec',
    raise: rake(7),
    later: `INSERT INTO public.rake_finds VALUES ('bbj_over_spec', '${id(7)}', 0.31, 0.25);`,
    sent: false,
    why: 'agents: it belongs only to test accounts',
  },
  {
    page: '465893, Dec 30 12:35 AM: 7.44 chips, the audit left out nine fees',
    real: false,
    source: 'promo_job:unlock_recount',
    raise: raise('promo_job:unlock_recount', 'promo-unlock-recount:a', 7.44, { user_id: PLAYER }),
    later: '',
    sent: true,
    why: 'page: nothing can read its check again',
  },
  {
    page: '466243, Dec 30 9:19 PM: 18 players stuck in the Nightly',
    real: true,
    source: 'fn_ca_conservation_sweep:fn_ca_absent_tournament_players',
    raise: sweep('fn_ca_absent_tournament_players', [stuck]).raise,
    later: sweep('fn_ca_absent_tournament_players', [{ ...stuck, absent_players: 35 }]).stands,
    sent: true,
    why: 'page: its check found it twice',
  },
  {
    page: '466973, Dec 31 9:35 PM: 119 Horse rewards are late',
    real: false,
    source: 'ca_diamond_incidents',
    raise: diamond('horse claims', '119 horse reward(s) are owed past the sweep interval'),
    later: `INSERT INTO public.diamond_areas VALUES ('horse claims', 'critical', '119');`,
    sent: false,
    why: 'agents: nothing is missing: the rewards are late and none is missing',
  },
  {
    page: "467233, Jan 1 6:35 AM: a test account's 2 Diamond stake",
    real: false,
    source: 'ca_diamond_incidents',
    raise: diamond('trial balance', '1 account(s) do not reconcile.'),
    later: accounts(0, 0, 2),
    sent: false,
    why: 'agents: nothing is missing: every account of players, house and register agrees',
  },
];

it('BEFORE: all five were sent on one reading, and a wrong jackpot payment was not sent at all', async () => {
  for (const p of PAGES) {
    const was = [messages(), bells()];
    db.sql(p.raise);
    await tenSecondJob();
    expect([messages(), bells()], p.page).toEqual([was[0] + 1, was[1] + 1]);
    clear();
  }
  const was = bells();
  db.sql(
    sweep('fn_ca_jackpot_payout_check', [
      {
        user_id: PLAYER,
        problem: 'a share is not the one this player was owed',
        owed: 400,
        found: 0,
      },
    ]).raise
  );
  await tenSecondJob();
  expect(bells()).toBe(was);
});

describe('with the migration', () => {
  it('installs whole and sends nothing', async () => {
    const was = [messages(), bells()];
    db.sql(MIGRATION);
    // And what later migrations make of it, so the cases below run on what production has.
    db.sql(migration('_one_frozen_event_is_one_message.sql'));
    goOn(db, '_a_money_alert_proves_itself_before_it_reaches_the_owner.sql');
    await tenSecondJob();
    expect([messages(), bells()]).toEqual(was);
    expect(
      db.one(
        `SELECT has_table_privilege('authenticated', 'smarter_private.ca_money_second_readings', 'SELECT')`
      )
    ).toBe('f');
  });

  for (const p of PAGES)
    it(`${p.real ? 'REAL' : 'FALSE'}, ${p.sent ? 'sent' : 'not sent'}: ${p.page}`, async () => {
      const was = [messages(), bells()];
      db.sql(p.raise);
      if (p.later) db.sql(p.later);
      for (let waited = 0; waited < 50; waited += 10) {
        read();
        pass(10);
      }
      read();
      await tenSecondJob();
      const n = p.sent ? 1 : 0;
      expect([messages() - was[0], bells() - was[1], decision()]).toEqual([n, n, p.why]);
      expect(openForTheAgents(p.source)).toBe('t');
    });

  it('a real finding is not sent at its first reading, and is sent and says so at its second', async () => {
    const was = bells();
    const check = sweep('fn_ca_absent_tournament_players', [stuck]);
    db.sql(check.raise + check.stands);
    read();
    await tenSecondJob();
    expect([bells(), decision()]).toEqual([was, 'waiting:']);
    pass(30);
    read();
    await tenSecondJob();
    expect(bells()).toBe(was + 1);
    expect(last()).toMatch(/Its check found it again 3\d seconds later\./);
  });

  it('the longest wait, one round and the slowest reading fit well inside two minutes', () => {
    // 23 seconds is the slowest Diamond report in the fourteen days to January 1.
    expect(
      db.one(`SELECT max(smarter_private.ca_money_second_look_after(s, '{"rule": "DR0:health_critical", "kind": 1, "hand_id": 1, "occurred_at": 1}')) + interval '10 seconds' + interval '23 seconds' <= interval '80 seconds'
                     AND t.overdue_after > interval '23 seconds'
                FROM unnest(ARRAY['ca_diamond_incidents', 'fn_ca_conservation_sweep:x', 'ledger_reconcile_log:x']) s, smarter_private.ca_money_page_terms() t GROUP BY t.overdue_after`)
    ).toBe('t');
  });

  it('one that is gone at its second reading stays with the agents, and is read again when it comes back', async () => {
    const was = bells();
    const check = sweep('fn_ca_absent_tournament_players', [stuck]);
    db.sql(check.raise);
    pass(31);
    read();
    expect([bells(), decision()]).toEqual([
      was,
      'agents: its check was read again and no longer finds it',
    ]);
    expect(openForTheAgents('fn_ca_conservation_sweep:fn_ca_absent_tournament_players')).toBe('t');
    read();
    expect(bells()).toBe(was);
    db.sql(check.raise + check.stands);
    read();
    expect(bells()).toBe(was + 1);
  });

  it('a large loss is sent at once, whatever its check would say later', async () => {
    const was = [messages(), bells()];
    db.sql(raise('fn_ca_supply_snapshot', 'supply', 1000, {}));
    expect(bells()).toBe(was[1] + 1);
    db.sql(
      raise('ca_diamond_incidents', 'diamond-rule:DR11:1', -16400, {
        asset: 'diamonds',
        rule: 'DR11:trial_balance_break',
      })
    );
    expect(bells()).toBe(was[1] + 2);
    await tenSecondJob();
    expect(messages()).toBe(was[0] + 2);
  });

  it('ten small findings in two minutes silence the next small one and never a large one', () => {
    for (let i = 0; i < 10; i++) db.sql(raise(`check-${i}`, `storm-${i}`, 5, {}));
    const was = bells();
    db.sql(raise('check-small', 'storm-small', 5, {}));
    expect(bells()).toBe(was);
    db.sql(raise('check-large', 'storm-large', 20000, {}));
    expect(bells()).toBe(was + 1);
  });

  it('one that grows while it waits is sent without its second reading', () => {
    const was = bells();
    const grow = (n: number) =>
      raise('ledger_reconcile_log:bbj_over_spec', 'grows', n, {
        kind: 'bbj_over_spec',
        hand_id: id(8),
        occurred_at: new Date().toISOString(),
      });
    db.sql(grow(5));
    read();
    db.sql(grow(5));
    read();
    expect(bells()).toBe(was);
    db.sql(grow(9));
    read();
    expect([bells(), decision()]).toEqual([was + 1, 'page: it grew']);
    // Small when he was told and large now: he is told again, once.
    db.sql(grow(4000));
    read();
    read();
    expect(bells()).toBe(was + 2);
    expect(
      db.one('SELECT message FROM public.notifications ORDER BY created_at DESC LIMIT 1')
    ).toContain('grown since he was told');
  });

  it('a payout check of the sweep is no longer a zero, whoever adds it', async () => {
    const was = bells();
    const check = sweep('fn_ca_jackpot_payout_check', [
      {
        user_id: PLAYER,
        problem: 'a share is not the one this player was owed',
        owed: 400,
        found: 0,
      },
    ]);
    db.sql(check.raise + check.stands);
    pass(31);
    read();
    expect(bells()).toBe(was + 1);
    clear();
    // A check nobody has told this migration about: not in the sweep, so it is sent unread.
    db.sql(sweep('fn_ca_check_of_tomorrow', [{ user_id: PLAYER }]).raise);
    pass(31);
    read();
    expect(bells()).toBe(was + 2);
    expect(decision()).toContain('the sweep no longer has this check');
  });

  it('a check added to the sweep tomorrow is read again without a change here', () => {
    db.sql(`CREATE FUNCTION public.fn_ca_check_of_tomorrow() RETURNS TABLE (user_id uuid) LANGUAGE sql AS $$ SELECT NULL::uuid WHERE false $$;
      DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.fn_ca_conservation_sweep()'::regprocedure), '      (''fn_ca_rake_rollup_writer_silent'',',
        '      (''fn_ca_check_of_tomorrow'', ''select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_check_of_tomorrow() limit 20) t'', ''critical''),
      (''fn_ca_rake_rollup_writer_silent'','); END $$;`);
    const was = bells();
    db.sql(sweep('fn_ca_check_of_tomorrow', [{ user_id: PLAYER }]).raise);
    pass(31);
    read();
    expect([bells(), decision()]).toEqual([
      was,
      'agents: its check was read again and no longer finds it',
    ]);
  });

  it('a Diamond break of real players is sent, and so is a report that cannot be read', () => {
    const was = bells();
    db.sql(diamond('trial balance', '2 account(s) do not reconcile.') + accounts(3, 0, 3));
    pass(46);
    read();
    expect([bells(), decision()]).toEqual([was + 1, 'page: its check found it twice']);
    clear();
    db.sql(diamond('trial balance', '1 account(s) do not reconcile.'));
    pass(46);
    read();
    expect(bells()).toBe(was + 2);
    expect(decision()).toContain('an account could not be compared');
    clear();
    // Late rewards and a real area together are real.
    db.sql(
      diamond('horse claims', '60') +
        `INSERT INTO public.diamond_areas VALUES ('horse claims', 'critical', '60'), ('horse claim button', 'critical', 'x');`
    );
    pass(46);
    read();
    expect(bells()).toBe(was + 3);
  });

  it('an amount that cannot be computed is unknown: it is sent, and never told as the known part', () => {
    const was = bells();
    const amount = () =>
      db.one(
        `SELECT COALESCE(smarter_private.ca_money_finding_read(i) ->> 'amount', 'unknown') FROM public.ca_drift_incidents i WHERE i.status <> 'resolved'`
      );
    const hand = (allowed: string) =>
      `INSERT INTO public.rake_finds VALUES ('bbj_over_spec', '${id(8)}', 0.31, ${allowed});`;
    const cases: [string, string, string, number][] = [
      ['every row known', hand('0.25') + hand('0.01'), '0.30', 1],
      ['no row known', hand('NULL'), 'unknown', 1],
      ['a small one known and one not', hand('0.30') + hand('NULL'), 'unknown', 1],
      ['a zero known and one not', hand('0.31') + hand('NULL'), 'unknown', 1],
      ['only a zero', hand('0.31'), '0.00', 0],
    ];
    let sent = was;
    for (const [name, rows, known, more] of cases) {
      db.sql(rake(8) + rows);
      expect(amount(), name).toBe(known);
      pass(31);
      read();
      sent += more;
      expect(bells(), name).toBe(sent);
      clear();
    }
    // The same for the Diamond books: one account known, one not.
    db.sql(
      diamond('trial balance', '1 account(s) do not reconcile.') +
        `INSERT INTO public.diamond_accounts VALUES ('player_diamonds', 2), ('diamond_house', NULL), ('register', 0);`
    );
    expect(amount()).toBe('unknown');
    pass(46);
    read();
    expect(bells()).toBe(sent + 1);
    // And for a payout check.
    expect(
      db.one(
        `SELECT COALESCE(smarter_private.ca_money_rows_amount('[{"owed": 1, "found": 0}, {"owed": null, "found": 5}]')::text, 'unknown')`
      )
    ).toBe('unknown');
  });

  it('a Horse is a player, and one real person among test accounts is real', () => {
    db.sql(`INSERT INTO public.profiles (id, is_horse) VALUES ('${PLAYER}', true);`);
    const was = bells();
    db.sql(raise('promo_job:x', 'horse', 5, { user_id: PLAYER, club_id: TEST_CLUB }));
    expect(bells()).toBe(was + 1);
    clear();
    db.sql(raise('promo_job:x', 'tester', 5000, { user_id: TESTER }));
    expect([bells(), decision()]).toEqual([was + 1, 'agents: it belongs only to test accounts']);
    clear();
    db.sql(
      raise('promo_job:x', 'both', 5, {
        rows: [{ user_id: TESTER }, { user_id: PLAYER }],
        row_count: 2,
      })
    );
    expect(bells()).toBe(was + 2);
    clear();
    // Twenty rows kept of thirty: nobody knows the other ten.
    db.sql(raise('promo_job:x', 'more', 5, { rows: [{ user_id: TESTER }], row_count: 30 }));
    expect(bells()).toBe(was + 3);
  });

  it('a reading that fails, or never runs, still reaches him', async () => {
    const was = [messages(), bells()];
    const check = sweep('fn_ca_absent_tournament_players', [stuck]);
    db.sql(check.raise);
    db.sql(
      `ALTER FUNCTION public.fn_ca_absent_tournament_players(integer) RENAME TO broken_for_now;`
    );
    pass(31);
    read();
    db.sql(
      `ALTER FUNCTION public.broken_for_now(integer) RENAME TO fn_ca_absent_tournament_players;`
    );
    expect(bells()).toBe(was[1] + 1);
    await tenSecondJob();
    expect(last()).toContain('Read once: the second reading failed.');
    clear();
    // A reading that hangs is ended, holds up no other page, and is sent unread.
    const finds = db.one(
      `SELECT pg_get_functiondef('public.fn_ca_absent_tournament_players(integer)'::regprocedure)`
    );
    db.sql(
      finds.replace(
        /AS \$function\$[\s\S]*/,
        () => 'AS $$ SELECT NULL::uuid, 1, 1::numeric FROM pg_sleep(20) $$;'
      )
    );
    db.sql(check.raise);
    pass(30);
    db.sql(
      `INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('ca-stall-watch', 'x', 'TournamentStopNotSettled', 'firing', 'critical', '{"summary": "another page"}');`
    );
    const at = Date.now();
    // The job's role gives the whole job two minutes; two seconds stand for them here.
    await expect(
      db.session(`SET statement_timeout = '2s'; CALL smarter_private.ca_ten_second_round();`)
    ).rejects.toThrow(/statement timeout/);
    pass(30);
    expect(Date.now() - at).toBeLessThan(6000);
    expect([messages(), bells()]).toEqual([was[0] + 2, was[1] + 1]);
    expect(last()).toContain('another page');
    await tenSecondJob();
    expect([messages(), bells()]).toEqual([was[0] + 3, was[1] + 2]);
    expect(last()).toContain('Read once: the second reading did not finish in time.');
    db.sql(`${finds};`);
  }, 30_000);

  it('a finding that is fixed while it waits is not sent, and no all-clear is', async () => {
    const was = [messages(), bells()];
    const check = sweep('fn_ca_absent_tournament_players', [stuck]);
    db.sql(check.raise + check.stands);
    db.sql(
      `UPDATE public.ca_drift_incidents SET status = 'resolved', resolved_at = now(), closure_basis = 'verified_remeasured';`
    );
    pass(31);
    read();
    await tenSecondJob();
    expect([messages(), bells()]).toEqual(was);
  });

  /** So many seconds really pass: everything that was true is that much older. */
  const later = (seconds: number) => {
    const by = `interval '${seconds} seconds'`;
    pass(seconds);
    db.sql(`UPDATE public.ca_drift_incidents SET last_seen_at = last_seen_at - ${by}, detected_at = detected_at - ${by}, metadata = metadata || CASE WHEN metadata ? 'occurred_at'
              THEN jsonb_build_object('occurred_at', (metadata ->> 'occurred_at')::timestamptz - ${by}) ELSE '{}' END;
            UPDATE public.ca_diamond_snapshots SET taken_at = taken_at - ${by};
            UPDATE public.diamond_breaks SET at = at - ${by};
            UPDATE public.sweep_finds SET found = found || jsonb_build_object('exited_at', (found ->> 'exited_at')::timestamptz - ${by}) WHERE found ? 'exited_at';`);
  };
  // The snapshot of 75 minutes ago is the base for 20 more seconds; then the next one is.
  const straddle = `INSERT INTO public.ca_diamond_snapshots VALUES (now() - interval '74 minutes 40 seconds'), (now() - interval '14 minutes 40 seconds');
    ${accounts(0, 0, 0)} INSERT INTO public.diamond_breaks VALUES ('player_diamonds', 7, now() - interval '20 minutes');`;
  const areas = (...names: string[]) =>
    raise('ca_diamond_incidents', 'diamond-rule:DR0:health_critical:1', null, {
      asset: 'diamonds',
      rule: 'DR0:health_critical',
      detail: { detail: names.map((area) => ({ area, status: 'critical', detail: 'x' })) },
    });

  it('a break that leaves the window between the two readings is still sent', () => {
    for (const [name, finding] of [
      ['alone', areas('trial balance')],
      [
        'with late rewards',
        areas('horse claims', 'trial balance') +
          `INSERT INTO public.diamond_areas VALUES ('horse claims', 'critical', '60');`,
      ],
      [
        'with an area that is fine again',
        areas('deploy gate', 'trial balance') +
          `INSERT INTO public.diamond_areas VALUES ('deploy gate', 'ok', '');`,
      ],
      [
        'the hourly break itself',
        raise('ca_diamond_incidents', 'diamond-rule:DR11:trial_balance_break:1', 7, {
          asset: 'diamonds',
          rule: 'DR11:trial_balance_break',
          detail: { account: 'player_diamonds' },
        }),
      ],
    ]) {
      const was = bells();
      db.sql(straddle + finding);
      later(46);
      // The report itself no longer sees it.
      expect(
        db.one(`SELECT status FROM public.fn_ca_diamond_health() WHERE area = 'trial balance'`)
      ).toBe('ok');
      read();
      expect([bells(), decision()], name).toEqual([was + 1, 'page: its check found it twice']);
      clear();
    }
  });

  it('the report the readings stand on still takes its base as the stand-in here does', () => {
    expect(newestFunctionText('fn_ca_diamond_trial_balance').replace(/\s+/g, ' ')).toContain(
      'WHERE taken_at >= v_since ORDER BY taken_at ASC LIMIT 1'
    );
  });

  it('an area that was critical and is not fine yet is not gone', () => {
    const was = bells();
    db.sql(
      areas('evaluation coverage') +
        `INSERT INTO public.diamond_areas VALUES ('evaluation coverage', 'attention', 'an hour ago');`
    );
    later(46);
    read();
    expect(bells()).toBe(was + 1);
    clear();
    // Gone from the report is not fine either.
    db.sql(areas('an area of yesterday'));
    later(46);
    read();
    expect(bells()).toBe(was + 2);
    clear();
    db.sql(
      areas('deploy gate') + `INSERT INTO public.diamond_areas VALUES ('deploy gate', 'ok', '');`
    );
    later(46);
    read();
    expect([bells(), decision()]).toEqual([
      was + 2,
      'agents: its check was read again and no longer finds it',
    ]);
  });

  it('a stack that leaves the three hours of its check between the two readings is still sent', () => {
    const was = bells();
    const row = {
      pool_session_id: id(70),
      player_id: PLAYER,
      problem: 'a Lightning stack is not what its hands made it',
      owed: 40,
      found: 30,
    };
    const older = { ...row, pool_session_id: id(71) };
    const put = (r: object, ago: string) =>
      `INSERT INTO public.sweep_finds SELECT 'fn_ca_lightning_stack_check', ${json(r)} || jsonb_build_object('exited_at', now() - interval '${ago}');`;
    db.sql(
      sweep('fn_ca_lightning_stack_check', [row]).raise + put(row, '2 hours 59 minutes 40 seconds')
    );
    later(31);
    read();
    expect([bells(), decision()]).toEqual([was + 1, 'page: its check found it twice']);
    clear();
    // Another one that left the window long ago is not this one.
    db.sql(sweep('fn_ca_lightning_stack_check', [row]).raise + put(older, '3 hours 10 minutes'));
    later(31);
    read();
    expect([bells(), decision()]).toEqual([
      was + 1,
      'agents: its check was read again and no longer finds it',
    ]);
  });

  const owedTo = (payee: string | null) => ({
    scope_id: null,
    club_id: TEST_CLUB,
    payee,
    problem: 'a player was not paid the rakeback certified',
    owed: 12,
    found: 0,
  });
  it('a real payee in a test club is a real person, and a test payee is not', () => {
    db.sql(
      `INSERT INTO public.profiles (id, is_horse) VALUES ('${PLAYER}', false) ON CONFLICT DO NOTHING;`
    );
    const was = bells();
    for (const [payee, sent] of [
      [PLAYER, 1],
      [TESTER, 0],
      [null, 0],
      // A payee whose account is gone is not known to be a test account.
      [id(99), 1],
    ] as const) {
      const before = bells();
      const check = sweep('fn_ca_weekly_payout_check', [owedTo(payee)]);
      db.sql(check.raise + check.stands);
      later(31);
      read();
      expect(bells() - before, String(payee)).toBe(sent);
      clear();
    }
    expect(bells()).toBe(was + 2);
  });

  const testOnly = (metadata: object, columns = '') =>
    db.one(
      `SELECT smarter_private.ca_money_finding_is_test_only(jsonb_populate_record(NULL::public.ca_drift_incidents, ${json({ metadata })} || '{${columns}}'::jsonb), NULL)`
    );
  it('a real person is found under any name, in a list, in a sentence or on the finding itself', () => {
    const club = { club_id: TEST_CLUB };
    expect(testOnly(club)).toBe('t');
    for (const named of [
      { winnerUserId: PLAYER },
      { a_name_of_tomorrow: PLAYER },
      { people: [TESTER, PLAYER] },
      { detail: `player wallet ${PLAYER} holds a negative balance` },
      { deep: { er: [{ who: PLAYER }] } },
      { tableId: id(6) },
      { player_club: HIS_CLUB },
    ])
      expect(testOnly({ ...club, ...named }), JSON.stringify(named)).toBe('f');
    expect(testOnly(club, `"wallet_ids": ["${PLAYER}"]`)).toBe('f');
    expect(testOnly({ rows: [club], row_count: 1, user_id: PLAYER })).toBe('f');
    // An id that names nothing we know changes nothing.
    expect(testOnly({ ...club, payout_id: id(98) })).toBe('t');
  });

  it('every id that a critical check of the sweep returns is read, whatever its column is called', () => {
    const checks = [
      ...newestFunctionText('fn_ca_conservation_sweep').matchAll(
        /\('([a-z0-9_]+)',\s*'(?:[^']|'')+',\s*'critical'\)/g
      ),
    ].map((m) => m[1]);
    expect(checks.length).toBeGreaterThanOrEqual(11);
    let ids = 0;
    for (const check of checks) {
      const returns = /RETURNS\s+(?:TABLE\s*\(([^)]*)\)|(\w+))/i.exec(newestFunctionText(check))!;
      for (const column of (returns[1] ?? '').split(',')) {
        const [name, type] = column.trim().split(/\s+/);
        if (type !== 'uuid') continue;
        ids += 1;
        expect(
          testOnly({ rows: [{ club_id: TEST_CLUB, [name]: PLAYER }], row_count: 1 }),
          `${check}.${name}`
        ).toBe('f');
      }
    }
    expect(ids).toBeGreaterThanOrEqual(10);
  });

  it('the write that found it waits for nobody, and a page that meets a lock is sent by the next round', async () => {
    const first = sweep('fn_ca_absent_tournament_players', [stuck]);
    db.sql(first.raise + first.stands);
    pass(31);
    const was = bells();
    // Another session holds every decision while a payout raises a finding.
    const held = db.session(
      `BEGIN; SELECT 1 FROM smarter_private.ca_money_second_readings FOR UPDATE; SELECT pg_sleep(2); COMMIT;`
    );
    await new Promise((done) => setTimeout(done, 400));
    const at = Date.now();
    await db.session(
      `BEGIN; UPDATE public.wallets SET chips = chips + 1 WHERE id = 1; ${sweep('fn_ca_jackpot_payout_check', [{ user_id: PLAYER, problem: 'x', owed: 4, found: 0 }]).raise} COMMIT;`
    );
    expect(Date.now() - at).toBeLessThan(1000);
    read();
    expect(bells()).toBe(was);
    await held;
    read();
    expect(bells()).toBe(was + 1);
  }, 20_000);

  it('the weekly drill proves it, and fails when the gate is taken out', () => {
    const arm = () =>
      db.one(
        `SELECT r ->> 'ok' FROM jsonb_array_elements(public.fn_ca_alert_route_drill() -> 'results') r WHERE r ->> 'arm' = 'a_money_alert_proves_itself'`
      );
    const was = [messages(), bells()];
    expect(arm()).toBe('true');
    const gate = 'smarter_private.ca_money_page_gate(public.ca_drift_incidents,text,text,boolean)';
    const body = db.one(`SELECT pg_get_functiondef('${gate}'::regprocedure)`);
    db.sql(`CREATE OR REPLACE FUNCTION smarter_private.ca_money_page_gate(p_inc public.ca_drift_incidents, p_kind text, p_headline text, p_senior_only boolean)
      RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"page": true}'::jsonb $$;`);
    expect(arm()).toBe('false');
    db.sql(`${body};`);
    expect(arm()).toBe('true');
    expect([messages(), bells()]).toEqual(was);
    // One that has waited too long is said by the watch of the route.
    db.sql(sweep('fn_ca_absent_tournament_players', [stuck]).raise);
    pass(400);
    expect(db.one('SELECT smarter_private.ca_owner_pages_waiting_reason()')).toMatch(
      /[1-9] money finding\(s\) have waited for a second reading/
    );
  });
});
