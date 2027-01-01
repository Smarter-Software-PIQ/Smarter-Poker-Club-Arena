import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { carryForward, functionsOf } from '../helpers/carryForward';
import {
  DRILL,
  HIS_CLUB,
  OTHER_CLUB,
  PAGE,
  migration,
  type OwnerAlertRoute,
} from '../helpers/ownerAlertRoute';
import {
  fixture,
  installHandWatch,
  installResolvers,
  startAlertWriters,
} from '../helpers/alertWriters';

/**
 * A RESOLVE NEVER WAITS, AND A SECOND GAME IS NEVER HIDDEN, on real isolated
 * PostgreSQL (owner order, Dan, 2026-12-31 22:49 Chicago).
 *
 * Each fault is shown on the bodies production holds (by md5) after
 * 20270101051111, then the migration is installed whole and the same writes and
 * the same alerts run again.
 */
const MIGRATION = migration('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NIGHTLY = id(1);
const PLO4 = id(2);
const PLO5 = id(3);
const FREE_BUY = id(4);
const THEIRS = id(5);
const THEIRS_2 = id(6);

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startAlertWriters('resolve-never-waits');
  installResolvers(db);
  installHandWatch(db);
  db.sql(migration('_an_alert_never_holds_up_the_write_that_raised_it.sql'));
  db.sql(`INSERT INTO public.tournaments (id, name, club_id, status) VALUES ('${NIGHTLY}', 'Nightly 35K (NLH)', '${HIS_CLUB}', 'RUNNING'), ('${FREE_BUY}', 'Prime Time Free Buy (NLH)', '${HIS_CLUB}', 'RUNNING');
          INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES
            ('${PLO4}', 'PLO4 0.25/0.50 Classic', '${HIS_CLUB}', NULL, 'running'), ('${PLO5}', 'PLO5 1/2 Madness', '${HIS_CLUB}', NULL, 'running'),
            ('${THEIRS}', 'POW 1/2', '${OTHER_CLUB}', NULL, 'running'), ('${THEIRS_2}', 'POW 2/5', '${OTHER_CLUB}', NULL, 'running'),
            ('${id(11)}', 'Nightly Table 1', '${HIS_CLUB}', '${NIGHTLY}', 'running'), ('${id(14)}', 'Free Buy Table 1', '${HIS_CLUB}', '${FREE_BUY}', 'running');`);
}, 60_000);
afterAll(() => db?.stop());

const sent = () => Number(db.one('SELECT count(*) FROM public.social_messages'));
const last = (n = 1) =>
  db.one(
    `SELECT string_agg(content, ' ## ' ORDER BY id) FROM (SELECT * FROM public.social_messages ORDER BY id DESC LIMIT ${n}) m`
  );
const drain = () => db.session('CALL smarter_private.ca_owner_pages_drain();');
const queued = () =>
  db.one('SELECT count(*) FROM smarter_private.ca_incident_raise_queue WHERE filed_at IS NULL');
const fresh = () =>
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0, held_since_page = 0;
          TRUNCATE smarter_private.ca_owner_pages, smarter_private.ca_owner_game_firings;`);
/** So many minutes pass: everything he was sent, and every limit, is that much older. */
const age = (minutes: number) => {
  const by = `interval '${minutes} minutes'`;
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = last_firing_at - ${by}, last_paged_at = last_paged_at - ${by}, window_started_at = window_started_at - ${by};
          UPDATE smarter_private.ca_owner_pages SET paged_at = paged_at - ${by};
          UPDATE smarter_private.ca_owner_game_firings SET last_firing_at = last_firing_at - ${by};
          UPDATE public.notifications SET created_at = created_at - ${by};
          UPDATE public.social_messages SET created_at = created_at - ${by};`);
  if (installed)
    db.sql(
      `UPDATE smarter_private.ca_owner_pages SET summary_updated_at = summary_updated_at - ${by};`
    );
};
let installed = false;
/** The ten second job. */
const round = () => db.session('CALL smarter_private.ca_ten_second_round();');
beforeEach(async () => {
  await drain();
  fresh();
});

/** Each writer is one transaction; the result is what became of each and how long it took. */
const write = async (...writers: string[]) =>
  (
    await Promise.allSettled(
      writers.map(async (text, i) => {
        const at = Date.now();
        await db.session(`${i ? 'SELECT pg_sleep(0.3);' : ''} BEGIN; ${text} COMMIT;`);
        return Date.now() - at;
      })
    )
  ).map((run) =>
    run.status === 'fulfilled'
      ? run.value
      : /deadlock detected/.test(String(run.reason))
        ? 'deadlock'
        : String(run.reason)
  );
const pay = (wallet: number) => `UPDATE public.wallets SET chips = chips + 1 WHERE id = ${wallet};`;
const moneyAlert = (n: number, message: string) =>
  `INSERT INTO public.financial_alerts (id, severity, source, message, context) VALUES ('${id(n)}', 'critical', 'Tournament.payout', '${message}', '{"amount": 5}');`;
const settle = (...n: number[]) =>
  `UPDATE public.financial_alerts SET resolved = true, resolved_at = now(), resolution = 'paid' WHERE id IN (${n.map((x) => `'${id(x)}'`)});`;
const incident = (message: string) =>
  db.one(
    `SELECT string_agg(status || ' x' || occurrences || COALESCE(' ' || closure_basis, ''), '; ' ORDER BY detected_at) FROM public.ca_drift_incidents WHERE suspected_cause = '${message}'`
  );
/** Roll-ups that were written down as failures: nothing tries them again. */
const lostRollUps = () =>
  db.one(
    `SELECT count(*) FROM public.ca_incident_file_failures WHERE dedupe_key LIKE 'propagate:%'`
  );
/** A writer that holds the cause group, as another alert of the same kind does. */
const hold = (n: number, message: string, seconds: number, end = '') =>
  `${moneyAlert(n, message)} SELECT pg_sleep(${seconds}); ${end}`;

it('BEFORE: the bodies are the ones production holds, and a payout that resolves an alert waits', async () => {
  expect(
    [
      PAGE,
      'public.fn_ca_alert_resolution_reaches_the_incident()',
      'smarter_private.ca_tournament_day_held_trigger()',
      'public.fn_ca_hand_gap_watch(timestamptz)',
      'public.fn_ca_incident_resolution_reaches_the_alerts()',
    ].map(db.image)
  ).toEqual([
    '91c50c3508f6fc698b2373d2f6244153',
    'e19410d31e3746dc7a6045deff2817ca',
    '8fe7e9c43bb51cfc405fbae2dd713871',
    '2a12d24edd75c871f9ce783ea8e9c24b',
    'ec994865270d034e9bb2906ffbe8feaf',
  ]);
  db.sql(moneyAlert(101, 'before a'));
  const runs = await write(hold(102, 'before a', 2.5), pay(1) + settle(101));
  expect(runs[1]).toBeGreaterThan(2000);
  // In opposite order with a wallet, one of the two payouts is lost.
  db.sql(moneyAlert(103, 'before b'));
  const two = await write(
    hold(104, 'before b', 1) + pay(2) + settle(104),
    pay(2) + 'SELECT pg_sleep(1);' + settle(103)
  );
  expect(two[0]).toBe('deadlock');
}, 30_000);

it('BEFORE: a stage write fails with the alert of its held day', async () => {
  db.sql(
    `INSERT INTO public.tournament_stage_transitions (id, tournament_id, stage_no, kind, facts) VALUES ('${id(201)}', '${NIGHTLY}', 1, 'blocked', '{}');`
  );
  const runs = await write(
    `SELECT 1 FROM public.operational_alert_events WHERE alertname = 'TournamentDayHeld' FOR UPDATE; SELECT pg_sleep(2);`,
    `SET LOCAL lock_timeout = '500ms'; ${pay(1)} INSERT INTO public.tournament_stage_transitions (tournament_id, stage_no, kind, facts) VALUES ('${NIGHTLY}', 1, 'unblocked', '{}');`
  );
  expect(String(runs[1])).toContain('lock timeout');
}, 30_000);

/** One hand delay alert, as the watch writes it, through the whole intake. */
const slow = (
  kind: string,
  shape: string,
  game: { table?: string; tournament?: string; name: string }
) =>
  db.sql(
    `INSERT INTO public.financial_alerts (severity, source, message, context) VALUES ('critical', 'fn_ca_hand_gap_watch', 'Unintended delay between hands', '${JSON.stringify(
      {
        kind,
        shape,
        table_id: game.table,
        tournament_id: game.tournament,
        sustained_minutes: 15,
        unintended_p95_ms: 1900,
        budget_ms: 250,
        attribution: `Top table: ${game.name}. Slowest phase: Load Next Hand Inputs (1453 ms).`,
      }
    )}');`
  );
const nightly = { tournament: NIGHTLY, table: id(11), name: 'Nightly 35K (NLH)' };
const plo4 = { table: PLO4, name: 'PLO4 0.25/0.50 Classic' };
const plo5 = { table: PLO5, name: 'PLO5 1/2 Madness' };
const evening = async () => {
  for (const [kind, shape, game] of [
    ['tournament', 'all_in_showdown', nightly],
    ['cash', 'fold', plo4],
    ['tournament', 'fold', nightly],
    ['cash', 'fold', plo5],
  ] as const) {
    slow(kind, shape, game);
    await drain();
    age(15);
  }
};
/** A money finding, raised the way a check raises it. */
const finding = (key: string, n = 5, tournament?: number) =>
  db.sql(
    `SELECT public.fn_ca_raise_drift_incident('check-${key.split(':')[0]}', 'ledger_imbalance', 'critical', '${key}', ${n}, NULL, NULL, 'ledger'${tournament ? `, p_tournament_id => '${id(tournament)}'` : ''});`
  );

/** The raiser stops paging at ten new incidents in two minutes; these are not new. */
const calm = () =>
  db.sql(
    `UPDATE public.ca_drift_incidents SET created_at = now() - interval '1 hour' WHERE created_at > now() - interval '1 hour';`
  );

it('BEFORE: on that evening one game used the limit of every other, and a second problem was silent', async () => {
  let start = sent();
  await evening();
  expect(sent()).toBe(start + 1);
  fresh();
  start = sent();
  finding('supply');
  await drain();
  finding('rake');
  await drain();
  expect(sent()).toBe(start + 1);
});

/** Three windows of five minutes with these slowest hands; the watch runs after each. */
const grade = (end: string, kind: string, shape: string, worst: [string, number][], p95 = 1900) =>
  db.sql(`INSERT INTO public.hand_gap_grade (window_end, kind, shape, graded, hands, unintended_p95_ms, unintended_p99_ms, over_budget, budget_ms, unintended_max_ms, worst_hands)
    VALUES ('${end}', '${kind}', '${shape}', true, 60, ${p95}, ${p95}, ${p95 > 250 ? 12 : 0}, 250, ${p95}, '${JSON.stringify(worst.map(([table_id, unintended_ms], i) => ({ hand_id: id(900 + i), table_id, unintended_ms })))}');`);
const look = (end: string) =>
  db.sql(`SELECT public.fn_ca_hand_gap_watch('${end}'::timestamptz + interval '1 minute');`);
const open = () =>
  db.one(
    `SELECT string_agg(COALESCE(context->>'tournament_name', context->>'table_name', '?'), ', ' ORDER BY COALESCE(context->>'tournament_name', context->>'table_name')) FROM public.financial_alerts WHERE source = 'fn_ca_hand_gap_watch' AND NOT resolved AND severity = 'critical' AND context ? 'worst_hands'`
  );
const at = (hour: number, minute: number) =>
  `2026-12-31 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+00`;
const watchThreeGames = (hour: number) => {
  db.sql(
    `UPDATE public.financial_alerts SET resolved = true WHERE source = 'fn_ca_hand_gap_watch' AND NOT resolved;`
  );
  for (const m of [0, 5]) grade(at(hour, m), 'cash', 'fold', [[PLO4, 3000]]);
  grade(at(hour, 10), 'cash', 'fold', [
    [PLO4, 3002],
    [THEIRS, 2100],
    [THEIRS, 2000],
    [PLO5, 1900],
    [THEIRS, 1800],
  ]);
  for (const m of [0, 5, 10]) look(at(hour, m));
  const first = open();
  // The next window: another game is the slowest, and one holds two of the five.
  grade(at(hour, 15), 'cash', 'fold', [
    [THEIRS_2, 3400],
    [PLO5, 3000],
    [PLO5, 2100],
    [PLO4, 1900],
    [THEIRS, 1500],
  ]);
  look(at(hour, 15));
  const second = open();
  look(at(hour, 15));
  grade(at(hour, 20), 'cash', 'fold', [[PLO4, 100]], 100);
  const third = open();
  look(at(hour, 20));
  return [first, second, third, open()];
};

it('BEFORE: the watch names one game of a shape and hides the others', () => {
  const plo = 'PLO4 0.25/0.50 Classic';
  expect(watchThreeGames(3)).toEqual([plo, plo, plo, '']);
});

it('installs whole and sends nothing', async () => {
  const before = [sent(), db.one('SELECT count(*) FROM public.notifications')];
  db.sql(MIGRATION);
  // And what later migrations make of both files' functions, so the cases below run on that.
  const server = { play: (text: string) => db.one(text) };
  carryForward(server, '_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql');
  const mine = functionsOf(
    '_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'
  ).functions;
  carryForward(
    server,
    '_an_alert_never_holds_up_the_write_that_raised_it.sql',
    (name) => !mine.includes(name),
    '_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'
  );
  installed = true;
  await drain();
  expect([sent(), db.one('SELECT count(*) FROM public.notifications')]).toEqual(before);
  for (const fn of [
    'ca_alert_resolution_roll_up(jsonb)',
    'ca_owner_problem_keys(text,text,jsonb,jsonb,text,text)',
  ])
    expect(
      db.one(`SELECT has_function_privilege('authenticated', 'smarter_private.${fn}', 'EXECUTE')`)
    ).toBe('f');
});

it('a resolve that meets no lock closes its incident in the same transaction, as before', () => {
  db.sql(moneyAlert(301, 'calm') + moneyAlert(302, 'calm'));
  db.sql(settle(301));
  expect(incident('calm')).toBe('open x2');
  db.sql(settle(302));
  expect([incident('calm'), queued()]).toEqual(['resolved x2 verified_remeasured', '0']);
});

it('a payout that resolves an alert never waits for its incident, which closes after the commit', async () => {
  db.sql(moneyAlert(311, 'busy'));
  const runs = await write(hold(312, 'busy', 2.5), pay(1) + settle(311));
  expect(Number(runs[1])).toBeLessThan(1500);
  expect([incident('busy'), queued()]).toEqual(['open x2', '1']);
  await drain();
  // The other alert is still open, and so is the incident.
  expect([incident('busy'), queued()]).toEqual(['open x2', '0']);
  const both = await write(
    `SELECT 1 FROM public.ca_drift_incidents WHERE suspected_cause = 'busy' FOR UPDATE; SELECT pg_sleep(2);`,
    pay(1) + settle(312)
  );
  expect(Number(both[1])).toBeLessThan(1500);
  await drain();
  expect([incident('busy'), queued()]).toEqual(['resolved x2 verified_remeasured', '0']);
}, 30_000);

it('two payouts that resolve and pay in opposite order both commit, and both incidents close', async () => {
  const lost = lostRollUps();
  db.sql(
    moneyAlert(321, 'cycle a') +
      moneyAlert(322, 'cycle a') +
      moneyAlert(323, 'cycle b') +
      moneyAlert(324, 'cycle b')
  );
  const nap = 'SELECT pg_sleep(1);';
  const runs = await write(
    pay(3) + settle(321) + nap + settle(323),
    settle(324) + nap + settle(322) + pay(3)
  );
  expect(runs.every((x) => typeof x === 'number' && x < 3000)).toBe(true);
  await drain();
  expect([incident('cycle a'), incident('cycle b'), queued()]).toEqual([
    'resolved x2 verified_remeasured',
    'resolved x2 verified_remeasured',
    '0',
  ]);
  expect(lostRollUps()).toBe(lost);
}, 30_000);

it('a resolve that is undone queues nothing, and an alert that is open again closes nothing', async () => {
  db.sql(moneyAlert(331, 'again'));
  const lock = `SELECT 1 FROM public.ca_drift_incidents WHERE suspected_cause = 'again' FOR UPDATE; SELECT pg_sleep(2);`;
  await write(lock, settle(331) + 'ROLLBACK;');
  expect(queued()).toBe('0');
  await write(lock, settle(331));
  expect(queued()).toBe('1');
  db.sql(`UPDATE public.financial_alerts SET resolved = false WHERE id = '${id(331)}';`);
  await drain();
  expect([incident('again'), queued()]).toEqual(['open x1', '0']);
}, 30_000);

it('a stage write never waits for the alert of its day and never fails with it', async () => {
  const day = (n: number, stage: number, kind: string) =>
    `INSERT INTO public.tournament_stage_transitions (id, tournament_id, stage_no, kind, facts) VALUES ('${id(n)}', '${NIGHTLY}', ${stage}, '${kind}', '{}');`;
  const firing = (stage: number) =>
    db.one(
      `SELECT count(*) FROM public.operational_alert_events WHERE alertname = 'TournamentDayHeld' AND status = 'firing' AND event_key LIKE 'day_held:${NIGHTLY}:${stage}:%'`
    );
  const lock = `SELECT 1 FROM public.operational_alert_events WHERE alertname = 'TournamentDayHeld' FOR UPDATE; SELECT pg_sleep(2);`;
  db.sql(day(211, 2, 'blocked'));
  const runs = await write(lock, pay(1) + day(212, 2, 'unblocked'));
  expect(Number(runs[1])).toBeLessThan(1500);
  expect([firing(2), queued()]).toEqual(['1', '1']);
  await drain();
  expect([firing(2), queued()]).toEqual(['0', '0']);
  // Held again before the reopening was said: the newer hold still stands.
  db.sql(day(213, 3, 'blocked'));
  await write(lock, day(214, 3, 'unblocked'));
  db.sql(day(215, 3, 'blocked'));
  expect([firing(3), queued()]).toEqual(['2', '1']);
  await drain();
  expect([firing(3), queued()]).toEqual(['1', '0']);
}, 30_000);

it('two slow games are two messages, and the third one in the hour makes one summary of all', async () => {
  const start = sent();
  await evening();
  expect(sent()).toBe(start + 3);
  const said = last(3).split(' ## ');
  expect(said[0]).toContain('UNINTENDED DELAY BETWEEN HANDS');
  expect(said[1]).toContain(plo4.name);
  expect(said[2]).toMatch(/^3 GAMES HAVE SLOW HANDS/);
  for (const game of [nightly, plo4, plo5]) expect(said[2]).toContain(game.name);
});

it('one slow game is said once in three hours, whatever its hands are', async () => {
  const start = sent();
  slow('cash', 'fold', plo4);
  await drain();
  slow('cash', 'showdown_checked_river', plo4);
  await drain();
  age(170);
  slow('cash', 'fold', plo4);
  await drain();
  expect(sent()).toBe(start + 1);
  age(15);
  slow('cash', 'fold', plo4);
  await drain();
  expect(sent()).toBe(start + 2);
});

const tables = (from: number, n: number) =>
  db.sql(
    Array.from(
      { length: n },
      (_, i) =>
        `INSERT INTO public.tables (id, name, club_id, status) VALUES ('${id(from + i)}', 'Table ${from + i}', '${HIS_CLUB}', 'running') ON CONFLICT DO NOTHING;`
    ).join('')
  );
const slowTable = async (n: number) => {
  slow('cash', 'fold', { table: id(n), name: `Table ${n}` });
  await round();
};

it('the summary names the later games in place, at most once an hour, and starts again after three', async () => {
  const start = sent();
  tables(50, 12);
  for (let n = 50; n < 53; n++) await slowTable(n);
  expect(sent()).toBe(start + 3);
  expect(last()).toMatch(/^3 GAMES/);
  // Ten minutes later: held, and the message does not change.
  age(10);
  await slowTable(53);
  slow('cash', 'fold', { table: THEIRS, name: 'POW 1/2' });
  await round();
  expect(last()).toMatch(/^3 GAMES/);
  // An hour after the summary the job names them, with no alert and no message.
  age(51);
  await round();
  expect(sent()).toBe(start + 3);
  expect(last()).toMatch(/^5 GAMES HAVE SLOW HANDS/);
  expect(last()).toContain('Table 53 (Midway Union)');
  expect(last()).toContain('Another table on the floor');
  expect(last()).not.toContain('POW');
  expect(
    db.one(`SELECT message FROM public.notifications ORDER BY created_at DESC LIMIT 1`)
  ).toMatch(/^5 Games Have Slow Hands/);
  age(30);
  await slowTable(54);
  expect(last()).toMatch(/^5 GAMES/);
  age(31);
  await round();
  expect(last()).toMatch(/^6 GAMES/);
  // Three hours after the summary, a slow game has a message of its own again.
  age(60);
  await slowTable(55);
  expect(sent()).toBe(start + 4);
  expect(last()).toContain('UNINTENDED DELAY BETWEEN HANDS');
});

it('a summary that is locked holds up no other page, and is brought up to date in the next round', async () => {
  const start = sent();
  tables(50, 12);
  for (let n = 50; n < 54; n++) await slowTable(n);
  age(61);
  expect(last()).toMatch(/^3 GAMES/);
  // Somebody else holds his message and its row on the ledger, as a second
  // sender that is adding to it does.
  const held = db.session(
    `BEGIN; SELECT 1 FROM smarter_private.ca_owner_pages WHERE games IS NOT NULL FOR UPDATE;
     SELECT 1 FROM public.social_messages ORDER BY id DESC LIMIT 1 FOR UPDATE; SELECT pg_sleep(3); COMMIT;`
  );
  await new Promise((done) => setTimeout(done, 300));
  const at = Date.now();
  const timed = async (run: Promise<unknown>) => {
    await run;
    return Date.now() - at;
  };
  // The job, and an alert from outside whose page is sent at its own commit.
  const took = await Promise.all([
    timed(round()),
    timed(
      db.session(
        `SELECT pg_sleep(0.1); SELECT public.fn_record_operational_alert('alertmanager', 'locked-' || gen_random_uuid(), 'EngineDown', 'firing', 'critical', '{"summary": "Engine is down"}');`
      )
    ),
  ]);
  for (const ms of took) expect(ms).toBeLessThan(1500);
  expect(sent()).toBe(start + 4);
  expect(last()).toContain('Engine is down');
  await held;
  const summary = () =>
    db.one(
      `SELECT content FROM public.social_messages WHERE content LIKE '%HAVE SLOW HANDS%' ORDER BY id DESC LIMIT 1`
    );
  expect(summary()).toMatch(/^3 GAMES/);
  await round();
  expect(summary()).toMatch(/^4 GAMES/);
}, 30_000);

it('a summary he deleted is not added to, and the next slow game makes a new one after an hour', async () => {
  const start = sent();
  tables(50, 12);
  for (let n = 50; n < 53; n++) await slowTable(n);
  db.sql(
    `UPDATE public.social_messages SET is_deleted = true WHERE id = (SELECT max(id) FROM public.social_messages);`
  );
  age(20);
  await slowTable(53);
  expect(sent()).toBe(start + 3);
  age(45);
  await slowTable(54);
  expect(sent()).toBe(start + 4);
  expect(last()).toMatch(/^5 GAMES/);
});

it('a frozen or stopped table never counts against slow hands, nor they against it', async () => {
  const start = sent();
  tables(50, 12);
  for (let n = 50; n < 55; n++) await slowTable(n);
  expect(sent()).toBe(start + 3);
  const alert = (source: string, name: string, payload: object) =>
    db.sql(
      `SELECT public.fn_record_operational_alert('${source}', '${name}-' || gen_random_uuid(), '${name}', 'firing', 'critical', '${JSON.stringify({ summary: name, ...payload })}');`
    );
  for (const n of [61, 60]) alert('ca-stall-watch', 'TableStoppedDealing', { table_id: id(n) });
  alert('alertmanager', 'TournamentRestartLoop', { tournament_id: NIGHTLY });
  await round();
  expect(sent()).toBe(start + 6);
  // And after five stopped tables a slow one is still said.
  fresh();
  for (const n of [56, 57, 58, 59, 60])
    alert('ca-stall-watch', 'TableStoppedDealing', { table_id: id(n) });
  await round();
  const before = sent();
  await slowTable(50);
  expect(sent()).toBe(before + 1);
});

it('slow tables that are not his are sent without a name, and share one limit', async () => {
  const start = sent();
  slow('cash', 'fold', { table: THEIRS, name: 'POW 1/2' });
  await drain();
  slow('cash', 'rit', { table: THEIRS_2, name: 'POW 2/5' });
  await drain();
  expect(sent()).toBe(start + 1);
  expect(last()).not.toContain('POW');
  // They never use up the limit of one that is.
  slow('cash', 'fold', plo5);
  await drain();
  expect(sent()).toBe(start + 2);
});

it('many money problems at once are five messages and one summary', async () => {
  const start = sent();
  calm();
  for (const key of [
    'a',
    'b',
    'c',
    'd',
    'e',
    'sweep:fn_ca_orphaned_running_tournaments',
    `ledger-replay:promo_wallet:${id(7)}:balance`,
  ]) {
    finding(key);
    calm();
  }
  await drain();
  expect(sent()).toBe(start + 6);
  expect(last()).toContain('7 MONEY CHECKS FAILED');
  expect(last()).toContain('Sweep Orphaned Running Tournaments');
  expect(last()).toContain('Ledger Replay Promo Wallet Balance');
  expect(last()).not.toMatch(/could not be read|0000-4000/);
  expect(last()).toContain('/hub/club-arena/financial-incidents');
});

it('a second money problem is sent, the same one keeps its rules, and another tournament is another problem', async () => {
  const start = sent();
  finding('supply2');
  finding('rake2');
  await drain();
  expect(sent()).toBe(start + 2);
  // The same problem, closed and back within three hours.
  db.sql(`UPDATE public.ca_drift_incidents SET status = 'resolved' WHERE dedupe_key = 'supply2';`);
  calm();
  finding('supply2');
  await drain();
  expect(sent()).toBe(start + 2);
  finding(`unpaid:${id(61)}`, 5, 61);
  finding(`unpaid:${id(62)}`, 5, 62);
  finding(`unpaid:${id(62)}`, 5, 62);
  await drain();
  expect(sent()).toBe(start + 4);
});

it('the watch opens an alert for every game that is proven slow, and closes them all', () => {
  const plo = 'PLO4 0.25/0.50 Classic';
  expect(watchThreeGames(9)).toEqual([
    `${plo}, POW 1/2`,
    `${plo}, PLO5 1/2 Madness, POW 1/2`,
    `${plo}, PLO5 1/2 Madness, POW 1/2`,
    '',
  ]);
  // A slow evening in one tournament is one alert, whatever table it is at.
  db.sql(
    `INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES ('${id(12)}', 'Nightly Table 2', '${HIS_CLUB}', '${NIGHTLY}', 'running');`
  );
  for (const m of [0, 5, 10]) {
    grade(at(11, m), 'tournament', 'fold', [
      [id(11), 4000],
      [id(12), 3900],
      [id(12), 3800],
      [id(14), 2800],
      [id(14), 2700],
    ]);
    look(at(11, m));
  }
  expect(open()).toBe('Nightly 35K (NLH), Prime Time Free Buy (NLH)');
});

/** December 31 as the watch graded it, one window of five minutes after the other. */
const replay = async () => {
  const lines = fixture('slow-hands-20261231.txt')
    .split('\n')
    .filter((line) => line && !line.startsWith('#'));
  const shapes: Record<string, string> = {
    f: 'fold',
    a: 'all_in_showdown',
    c: 'showdown_checked_river',
    r: 'showdown_river_chips',
  };
  const games = lines.filter((line) => line.startsWith('game '));
  db.sql(
    `UPDATE public.financial_alerts SET resolved = true WHERE source = 'fn_ca_hand_gap_watch' AND NOT resolved; TRUNCATE public.ca_hand_gap_watch_history, public.hand_gap_grade;` +
      games
        .map((line) => {
          const [, n, type, name] = /^game (\d+) (\w) (.*)$/.exec(line)!;
          const club = type === 'x' ? OTHER_CLUB : HIS_CLUB;
          const event = type === 't' ? `'${id(600 + Number(n))}'` : 'NULL';
          return `${type === 't' ? `INSERT INTO public.tournaments (id, name, club_id, status) VALUES (${event}, '${name}', '${club}', 'RUNNING');` : ''}
            INSERT INTO public.tables (id, name, club_id, tournament_id, status) VALUES ('${id(500 + Number(n))}', '${name}', '${club}', ${event}, 'running');`;
        })
        .join('')
  );
  const windows = [...new Set(lines.filter((l) => /^\d{4} /.test(l)).map((l) => l.slice(0, 4)))];
  const log: string[] = [];
  let count = sent();
  let shown = '';
  // The watch runs four minutes after a window ends. Two quiet hours follow.
  for (let step = 0; step < windows.length + 24; step++) {
    const minutes = 20 * 60 + 30 + 5 * step;
    const end = `2027-01-01 02:30+00`;
    for (const line of lines.filter((l) => l.startsWith(`${windows[step]} `))) {
      const [, kind, shape, hands, over, p95, max, worst] = line.split(' ');
      db.sql(`INSERT INTO public.hand_gap_grade (window_end, kind, shape, graded, hands, unintended_p95_ms, unintended_p99_ms, over_budget, budget_ms, unintended_max_ms, worst_hands)
        VALUES ('${end}'::timestamptz + interval '${5 * step} minutes', '${kind === 'c' ? 'cash' : 'tournament'}', '${shapes[shape]}', true, ${hands}, ${p95}, ${p95}, ${over}, 250, ${max ?? p95},
          '${JSON.stringify(
            (worst ?? '')
              .split(',')
              .filter(Boolean)
              .map((x, n) => ({
                hand_id: id(900 + n),
                table_id: id(500 + Number(x.split(':')[0])),
                unintended_ms: Number(x.split(':')[1]),
              }))
          )}');`);
    }
    db.sql(
      `SELECT public.fn_ca_hand_gap_watch('${end}'::timestamptz + interval '${5 * step + 4} minutes');`
    );
    await round();
    const clock = `${Math.floor((minutes + 4) / 60) - 12}:${String((minutes + 4) % 60).padStart(2, '0')} PM`;
    const now = sent();
    if (now > count)
      for (const text of last(now - count).split(' ## ')) log.push(`${clock} NEW ${text}`);
    else if (shown && last() !== shown) log.push(`${clock} EDIT ${last()}`);
    count = now;
    shown = last();
    age(5);
  }
  return {
    log,
    alerts: Number(
      db.one(
        `SELECT count(*) FROM public.financial_alerts WHERE source = 'fn_ca_hand_gap_watch' AND severity = 'critical' AND context ? 'worst_hands' AND context->>'window_end' LIKE '2027-01-01%'`
      )
    ),
  };
};

it('December 31 again, from the real grades', async () => {
  const { log, alerts } = await replay();
  // Every slow game has its alert for the agents; he gets three messages.
  expect(alerts).toBe(17);
  expect(log.map((text) => text.split('\n')[0])).toEqual([
    '8:44 PM NEW UNINTENDED DELAY BETWEEN HANDS',
    '8:49 PM NEW UNINTENDED DELAY BETWEEN HANDS',
    '8:49 PM NEW 3 GAMES HAVE SLOW HANDS',
    '9:49 PM EDIT 10 GAMES HAVE SLOW HANDS',
  ]);
  expect(log[0]).toContain('Top tournament: Nightly 35K (NLH).');
  expect(log[1]).toContain('Top table: PLO4 0.25/0.50 Classic.');
  for (const game of [
    'Nightly 35K (NLH)',
    'PLO4 0.25/0.50 Classic',
    'PLO5 1/2 Madness',
    'Prime Time Free Buy (NLH)',
  ])
    expect(log[3]).toContain(game);
}, 120_000);

it('the weekly drill proves the second game and the second problem', async () => {
  db.sql(
    `INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('alertmanager', 'real', 'x', 'resolved', 'warning', '{}');`
  );
  await drain();
  const before = sent();
  const drill = JSON.parse(db.one(`SELECT ${DRILL}`));
  expect(drill.failing).toEqual([]);
  expect(drill.results.map((r: { arm: string }) => r.arm)).toContain('a_second_game_is_not_hidden');
  expect(sent()).toBe(before);
});
