import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  DRILL,
  HIS_CLUB,
  OWNER,
  PAGE,
  migration,
  startOwnerAlertRoute,
  type OwnerAlertRoute,
} from '../helpers/ownerAlertRoute';

/**
 * AN ALERT NEVER HOLDS UP THE WRITE THAT RAISED IT, on real isolated
 * PostgreSQL (owner order, Dan, 2026-12-31 22:49 Chicago).
 *
 * Money and game writes raise alerts inside their own transactions. The bodies
 * production held that night are installed first and each hazard is shown on
 * them: two writers that raise two kinds of alert in opposite order deadlock,
 * and a writer waits for another one's alert. The migration is installed whole
 * and the same writers run again.
 */
const fixture = (name: string) =>
  readFileSync(resolve(__dirname, '../fixtures/alert-route-drill', name), 'utf8');
const MIGRATION = migration('_an_alert_never_holds_up_the_write_that_raised_it.sql');
/** One statement of a migration, from its first words to the end mark after them. */
const cut = (text: string, from: string, end: string) => {
  const at = text.indexOf(from);
  return text.slice(at, text.indexOf(end, at + from.length) + end.length);
};
const RAISE =
  'public.fn_ca_raise_drift_incident(text,text,text,text,numeric,numeric,numeric,text,text,uuid,uuid,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text,boolean,jsonb)';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The account the installed functions know as the owner. */
const DAN = '47965354-0e56-43ef-931c-ddaab82af765';
/** The intake that copies each alert and incident to the inbox, with its one later edit. */
const sourceIntake = () => {
  const text = migration('20260917062322_');
  const made = text.slice(
    text.indexOf('CREATE TABLE operational_source_intake.snapshots'),
    text.indexOf('CREATE FUNCTION operational_source_intake.record_engine(')
  );
  return `CREATE SCHEMA operational_source_intake; ${made}
    CREATE TRIGGER a00_operational_source_intake AFTER INSERT OR UPDATE ON public.financial_alerts
      FOR EACH ROW EXECUTE FUNCTION public.fn_capture_operational_source_event();
    CREATE TRIGGER a00_operational_source_intake AFTER INSERT OR UPDATE ON public.ca_drift_incidents
      FOR EACH ROW EXECUTE FUNCTION public.fn_capture_operational_source_event();`;
};

let db: OwnerAlertRoute;
let seq = 0;
beforeAll(() => {
  db = startOwnerAlertRoute('alert-leaves-the-writer');
  db.sql(migration('20261231203636_'));
  db.sql(fixture('writer-stubs.sql'));
  db.sql(`${fixture('fn_ca_raise_drift_incident.8687f48f.sql')};`);
  // The whole path of a finding, as installed: what it pages and mirrors, and
  // the functions that write each row of it. Nothing that takes a lock is a
  // stand-in.
  db.sql(fixture('finding-chain.live-20270101.sql'));
  db.sql(`${fixture('fn_record_operational_alerts.sql')};`);
  db.sql(`${fixture('fn_ca_incident_notify.0abfd723.sql')};`);
  db.sql(`${fixture('fn_ca_financial_alert_to_incident.402fa9a8.sql')};`);
  db.sql(sourceIntake());
  db.sql(`CREATE TRIGGER trg_ca_financial_alert_incident AFTER INSERT ON public.financial_alerts
            FOR EACH ROW EXECUTE FUNCTION public.fn_ca_financial_alert_to_incident();
          CREATE TRIGGER zz_capture_owner_notification_destination BEFORE INSERT ON public.notifications
            FOR EACH ROW EXECUTE FUNCTION public.fn_capture_owner_notification_destination();
          UPDATE public.ca_incident_recipients SET user_id = '${DAN}' WHERE user_id = '${OWNER}';
          UPDATE public.clubs SET owner_id = '${DAN}' WHERE owner_id = '${OWNER}';`);
  const intake = migration('20261110000020_');
  db.sql(
    cut(
      intake,
      'CREATE FUNCTION smarter_private.reliability_trg_operational_alert_intake()',
      '$fn$;'
    ).replace(/\$fn\$/g, '$function$')
  );
  db.sql(`CREATE TRIGGER zzz_reliability_intake_insert AFTER INSERT ON public.operational_alert_events
            FOR EACH ROW EXECUTE FUNCTION smarter_private.reliability_trg_operational_alert_intake();`);
  const promo = migration('20261231021218_');
  db.sql(
    cut(promo, 'CREATE FUNCTION smarter_private.ca_promo_sweep_error_is_heard()', '$function$;')
  );
  db.sql(`CREATE TRIGGER ca_promo_sweep_error_is_heard_new AFTER INSERT ON public.ca_promo_profit_sweep_state
            FOR EACH ROW WHEN (NEW.last_error IS NOT NULL) EXECUTE FUNCTION smarter_private.ca_promo_sweep_error_is_heard();`);
}, 60_000);
afterAll(() => db?.stop());

const sent = () => Number(db.one('SELECT count(*) FROM public.social_messages'));
const last = () => db.one('SELECT content FROM public.social_messages ORDER BY id DESC LIMIT 1');
const drain = () => db.session('CALL smarter_private.ca_owner_pages_drain();');
const waiting = () =>
  Number(db.one('SELECT count(*) FROM smarter_private.ca_owner_page_outbox WHERE done_at IS NULL'));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** One alert of a kind, as SQL inside a writer's transaction. */
const KINDS: Record<string, (n: number) => [string, string, object]> = {
  tournament_frozen: (n) => [
    'financial-alerts-backfill',
    'fn_ca_bust_backlog_page',
    { original_event: { context: { tournament_id: id(n), backlog: 3, oldest_minutes: 9 } } },
  ],
  dealing: (n) => ['ca-stall-watch', 'TableStoppedDealing', { table_id: id(n) }],
  stage_held: (n) => ['ca-stall-watch', 'TournamentDayHeld', { tournament_id: id(n) }],
  money: () => ['owner-operational-notifications', 'financial_incident:drift', {}],
  restarts: () => ['engine-alerts-backfill', 'ClubArenaEngineKillStorm', {}],
};
const alert = (kind: string, n = ++seq) => {
  const [source, name, payload] = KINDS[kind](n);
  return `SELECT public.fn_record_operational_alert('${source}', 'w-${++seq}', '${name}', 'firing', 'critical', '${JSON.stringify({ summary: `${name} ${n}`, ...payload })}');`;
};
const pay = (wallet: number) => `UPDATE public.wallets SET chips = chips + 1 WHERE id = ${wallet};`;
const chips = () => db.one("SELECT string_agg(chips::text, ',' ORDER BY id) FROM public.wallets");
const finding = (key: string) =>
  `SELECT public.fn_ca_raise_drift_incident('hand-settlement', 'settlement_error', 'critical', '${key}', 2.5, 10, 12.5, 'ledger', 'hand', '${id(1)}', '${HIS_CLUB}', NULL, '${id(2)}', NULL, '${id(3)}', 's-1', ARRAY['${id(4)}']::uuid[], NULL, 'a leg is missing', false, '{"hand": "x"}');`;
/** Each writer is one transaction; the result is what became of each and how long it took. */
const write = async (...writers: string[]) => {
  const runs = await Promise.allSettled(
    writers.map(async (text, i) => {
      const at = Date.now();
      await db.session(`${i ? 'SELECT pg_sleep(0.3);' : ''} BEGIN; ${text} COMMIT;`);
      return Date.now() - at;
    })
  );
  return runs.map((run) =>
    run.status === 'fulfilled'
      ? run.value
      : /deadlock detected/.test(String(run.reason))
        ? 'deadlock'
        : String(run.reason)
  );
};
/** Pages of a finding to his bell, and what the incidents say about theirs. */
const told = () =>
  db.one("SELECT count(*) FROM public.notifications WHERE type = 'financial_incident'");
const incidents = (key: string) =>
  db.one(
    `SELECT string_agg(k.said, '; ' ORDER BY k.said) FROM (
       SELECT d.status || ' x' || d.occurrences || ' ' || string_agg(e.kind || CASE WHEN e.detail ? 'already_reported' THEN ' already' ELSE '' END, ',' ORDER BY e.id) AS said
         FROM public.ca_drift_incidents d JOIN public.ca_incident_events e ON e.incident_id = d.id
        WHERE d.dedupe_key LIKE '${key}%' GROUP BY d.id) k`
  );
const queued = () =>
  db.one('SELECT count(*) FROM smarter_private.ca_incident_raise_queue WHERE filed_at IS NULL');
/** A critical financial alert, as a hand or a payout raises it. */
const moneyAlert = (n: number, message = 'A payout did not reach its winner') =>
  `INSERT INTO public.financial_alerts (id, severity, source, message, context) VALUES ('${id(n)}', 'critical', 'Tournament.payout', '${message}', '{"amount": 5, "club_id": "${HIS_CLUB}"}');`;
const NAP = 'SELECT pg_sleep(1);';
const fresh = () =>
  db.sql(`UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0, held_since_page = 0;
          TRUNCATE smarter_private.ca_owner_pages, smarter_private.ca_owner_game_firings;
          UPDATE public.ca_drift_incidents SET status = 'resolved', created_at = now() - interval '1 hour' WHERE created_at > now() - interval '1 hour';`);
// Each test starts with an empty queue and no page on record.
let installed = false;
beforeEach(async () => {
  if (installed) await drain();
  fresh();
});

it('BEFORE: the installed bodies are the ones production held, and each hazard is real', async () => {
  expect([PAGE, DRILL, RAISE].map(db.image)).toEqual([
    '91c50c3508f6fc698b2373d2f6244153',
    'eb65d85bd07b2449238614797c147a19',
    '8687f48f6ebd164536a561a5d4e57dfb',
  ]);
  // Two payouts that raise two kinds of alert in opposite order: one is lost.
  const before = chips();
  const two = await write(
    pay(1) + alert('tournament_frozen') + NAP + alert('money'),
    pay(2) + alert('money') + NAP + alert('tournament_frozen')
  );
  expect(two.filter((x) => x === 'deadlock')).toHaveLength(1);
  expect(
    chips()
      .split(',')
      .filter((c, i) => c !== before.split(',')[i])
  ).toHaveLength(1);
  // An alert and a wallet in opposite order.
  fresh();
  expect(await write(pay(3) + NAP + alert('money'), alert('money') + NAP + pay(3))).toContain(
    'deadlock'
  );
  // A writer waits for another one's alert for as long as that one stays open.
  fresh();
  const behind = await write(alert('money') + 'SELECT pg_sleep(2.5);', pay(4) + alert('money'));
  expect(behind[1]).toBeGreaterThan(2000);
  // The same through the incident a finding folds into.
  const filed = await write(finding('k1') + 'SELECT pg_sleep(2.5);', pay(5) + finding('k1'));
  expect(filed[1]).toBeGreaterThan(2000);
  expect(await write(finding('k2') + NAP + pay(6), pay(6) + NAP + finding('k2'))).toSatisfy(
    (x: unknown[]) => x.includes('deadlock') || x.some((t) => Number(t) > 1500)
  );
}, 60_000);

it('BEFORE: a financial alert waits for its cause group, and a page waits for the one ahead of it', async () => {
  const same = await write(moneyAlert(701) + 'SELECT pg_sleep(2.5);', pay(1) + moneyAlert(702));
  expect(same[1]).toBeGreaterThan(2000);
  // The finding ahead is undone; the one behind it waited, and paged him.
  const start = Number(told());
  const pages = await write(
    finding(`leg:${id(71)}`) + 'SELECT pg_sleep(2.5); ROLLBACK;',
    pay(2) + finding(`leg:${id(72)}`)
  );
  expect(pages[1]).toBeGreaterThan(2000);
  expect(Number(told())).toBe(start + 1);
}, 30_000);

it('installs whole, sends nothing and keeps what was already handled handled', async () => {
  const before = [sent(), db.one('SELECT count(*) FROM public.notifications')];
  db.sql(MIGRATION);
  installed = true;
  await drain();
  expect([sent(), db.one('SELECT count(*) FROM public.notifications')]).toEqual(before);
  expect(waiting()).toBe(0);
  expect(db.image(PAGE)).toBe('91c50c3508f6fc698b2373d2f6244153');
  for (const table of ['ca_owner_page_outbox', 'ca_incident_raise_queue'])
    expect(
      db.one(`SELECT has_table_privilege('authenticated', 'smarter_private.${table}', 'SELECT')`)
    ).toBe('f');
});

it('two writers that raise alerts in opposite order both commit, and every page goes out', async () => {
  const start = sent();
  const before = chips();
  const runs = await write(
    pay(1) + alert('tournament_frozen') + NAP + alert('money'),
    pay(2) + alert('money') + NAP + alert('tournament_frozen')
  );
  expect(runs.every((ms) => Number(ms) < 2500)).toBe(true);
  expect(
    chips()
      .split(',')
      .filter((c, i) => c !== before.split(',')[i])
  ).toHaveLength(2);
  // Nothing was sent inside a writer; the sender does it after the commit.
  expect([sent(), waiting()]).toEqual([start, 4]);
  await drain();
  // Two tournaments and one money problem said twice.
  expect([sent(), waiting()]).toEqual([start + 3, 0]);
  // An alert and a wallet in opposite order.
  expect(
    (await write(pay(3) + NAP + alert('money'), alert('money') + NAP + pay(3))).every(
      (x) => typeof x === 'number'
    )
  ).toBe(true);
}, 30_000);

it('several kinds each, in opposite order, from many writers at once', async () => {
  const start = sent();
  const order = ['tournament_frozen', 'dealing', 'stage_held', 'money', 'restarts'];
  const writer = (kinds: string[], wallet: number) =>
    pay(wallet) + kinds.map((kind) => alert(kind) + 'SELECT pg_sleep(0.2);').join('');
  const runs = await write(
    ...Array.from({ length: 8 }, (_, i) =>
      writer(i % 2 ? [...order].reverse() : [...order.slice(i), ...order.slice(0, i)], i + 1)
    )
  );
  expect(runs.filter((x) => typeof x !== 'number')).toEqual([]);
  expect(Math.max(...runs.map(Number))).toBeLessThan(3000);
  expect(waiting()).toBe(40);
  await drain();
  expect(waiting()).toBe(0);
  // Eight games of each of three kinds are five messages and a summary; the
  // two kinds about the platform are one each.
  expect(sent()).toBe(start + 3 * 6 + 2);
}, 60_000);

it('a storm of writers is not slowed by its own alerts', async () => {
  const start = sent();
  const before = chips();
  // One writer stays open the whole time, with every kind raised.
  const long = db.session(
    `BEGIN; ${Object.keys(KINDS)
      .map((kind) => alert(kind))
      .join('')} ${finding('storm')} SELECT pg_sleep(6); COMMIT;`
  );
  await pause(500);
  const at = Date.now();
  const runs = await Promise.allSettled(
    Array.from({ length: 40 }, (_, i) =>
      db.session(
        `SET lock_timeout = '1s'; BEGIN; ${pay((i % 9) + 1)} ${alert('dealing')} ${finding('storm')} COMMIT;`
      )
    )
  );
  const took = Date.now() - at;
  expect(runs.filter((run) => run.status === 'rejected')).toEqual([]);
  expect(took).toBeLessThan(5000);
  const sum = (text: string) => text.split(',').reduce((a, c) => a + Number(c), 0);
  expect(sum(chips()) - sum(before)).toBe(40);
  // The pages of the forty do not wait for the long writer either.
  await drain();
  expect(sent()).toBe(start + 6);
  expect(last()).toContain('40 GAMES HAVE STOPPED');
  await long;
  for (let i = 0; i < 3; i++) await drain();
  // Every finding is on the one incident: the long writer's and all forty.
  expect(
    db.one(
      `SELECT occurrences FROM public.ca_drift_incidents WHERE dedupe_key = 'storm' AND status = 'open'`
    )
  ).toBe('41');
  expect(db.one(`SELECT count(*) FROM public.ca_incident_file_failures`)).toBe('0');
}, 60_000);

it('a finding whose incident is locked is filed after the commit, with everything it said', async () => {
  const runs = await write(
    finding('k3') + 'SELECT pg_sleep(2);',
    pay(5) + finding('k3') + finding('k4')
  );
  expect(Number(runs[1])).toBeLessThan(1500);
  expect(
    db.one(`SELECT count(*) FROM smarter_private.ca_incident_raise_queue WHERE filed_at IS NULL`)
  ).toBe('1');
  await drain();
  expect(
    db.one(
      `SELECT string_agg(concat_ws('/', dedupe_key, occurrences, discrepancy_amount, metadata->>'hand', wallet_ids[1] = '${id(4)}', table_id = '${id(2)}'), ',' ORDER BY dedupe_key) FROM public.ca_drift_incidents WHERE status = 'open'`
    )
  ).toBe('k3/2/2.5/x/t/t,k4/1/2.5/x/t/t');
  expect(
    db.one(`SELECT count(*) FROM smarter_private.ca_incident_raise_queue WHERE filed_at IS NULL`)
  ).toBe('0');
  // Opposite order, with a wallet in the cycle.
  expect(
    (await write(finding('k5') + NAP + pay(6), pay(6) + NAP + finding('k5'))).every(
      (x) => typeof x === 'number'
    )
  ).toBe(true);
  expect(db.one('SHOW lock_timeout')).toBe('0');
}, 30_000);

it('a page that waits for the one ahead of it is queued with its finding, never lost', async () => {
  // One row per finding in the notify ledger: another game, the same kind of finding.
  const two = (end: string, n: number) =>
    write(
      finding(`page${n}:${id(n)}`) + `SELECT pg_sleep(2); ${end}`,
      pay(1) + finding(`page${n}:${id(n + 1)}`)
    );
  let start = Number(told());
  let runs = await two('ROLLBACK;', 73);
  expect(Number(runs[1])).toBeLessThan(1500);
  // The first one never happened, so the second one's page is the only one.
  expect([told(), queued(), incidents('page73')]).toEqual([String(start), '1', '']);
  await drain();
  expect([told(), queued(), incidents('page73')]).toEqual([
    String(start + 1),
    '0',
    'open x1 created,notified',
  ]);
  // Both happened: he is told once, and the second says it was already said.
  start = Number(told());
  runs = await two('', 75);
  expect(Number(runs[1])).toBeLessThan(1500);
  await drain();
  expect([told(), queued(), incidents('page75')]).toEqual([
    String(start + 1),
    '0',
    'open x1 created,notified; open x1 created,notified already,notified',
  ]);
  expect(
    db.one(`SELECT count(*) FROM public.ca_incident_events WHERE kind = 'notify_failed'`)
  ).toBe('0');
}, 30_000);

it('a finding whose mirror alert meets a lock is queued whole', async () => {
  const runs = await write(
    'LOCK TABLE public.financial_alerts IN SHARE ROW EXCLUSIVE MODE; SELECT pg_sleep(2);',
    pay(1) + finding('mirror')
  );
  expect(Number(runs[1])).toBeLessThan(1500);
  expect(queued()).toBe('1');
  await drain();
  expect(incidents('mirror')).toBe('open x1 created,notified');
  expect(
    db.one(
      `SELECT count(*) FROM public.financial_alerts f JOIN public.ca_drift_incidents d ON f.context->>'incident_id' = d.id::text WHERE d.dedupe_key = 'mirror'`
    )
  ).toBe('1');
}, 30_000);

it('a financial alert never waits for its cause group, and reaches the incident after the commit', async () => {
  const text = 'A prize was not credited';
  const runs = await write(
    moneyAlert(711, text) + 'SELECT pg_sleep(2);',
    pay(1) + moneyAlert(712, text) + moneyAlert(713, text)
  );
  expect(Number(runs[1])).toBeLessThan(1500);
  expect(queued()).toBe('2');
  await drain();
  const members = () =>
    db.one(
      `SELECT d.occurrences || ':' || string_agg(right(e.detail->>'alert_id', 3), ',' ORDER BY e.detail->>'alert_id') FROM public.ca_drift_incidents d JOIN public.ca_incident_events e ON e.incident_id = d.id AND e.detail ? 'alert_id' WHERE d.suspected_cause = '${text}' GROUP BY d.id`
    );
  expect([queued(), members()]).toEqual(['0', '3:711,712,713']);
  expect(db.one('SELECT count(*) FROM smarter_private.ca_financial_alert_retry')).toBe('0');
  // Opposite order, with a wallet in the cycle.
  expect(
    (await write(moneyAlert(714, text) + NAP + pay(6), pay(6) + NAP + moneyAlert(715, text))).every(
      (x) => typeof x === 'number'
    )
  ).toBe(true);
  await drain();
  expect(members()).toBe('5:711,712,713,714,715');
}, 30_000);

it('an alert that is resolved before its finding is filed opens no incident', async () => {
  const text = 'A bounty was not paid';
  const held = db.session(`BEGIN; ${moneyAlert(721, text)} SELECT pg_sleep(2); ROLLBACK;`);
  await pause(300);
  db.sql(pay(1) + moneyAlert(722, text));
  db.sql(`UPDATE public.financial_alerts SET resolved = true WHERE id = '${id(722)}';`);
  await held;
  expect(queued()).toBe('1');
  await drain();
  expect([
    queued(),
    db.one(`SELECT count(*) FROM public.ca_drift_incidents WHERE suspected_cause = '${text}'`),
  ]).toEqual(['0', '0']);
}, 30_000);

it('the promo sweep alert that meets a lock is queued, and says only what is still so', async () => {
  const refuse = (n: number) =>
    `INSERT INTO public.ca_promo_profit_sweep_state (club_id, user_id, last_error) VALUES ('${HIS_CLUB}', '${id(n)}', 'refused');`;
  const firing = () =>
    db.one(
      `SELECT count(*) FROM public.operational_alert_events WHERE alertname = 'PromoUnlockSweepFailing' AND status = 'firing'`
    );
  const runs = await write(refuse(1) + 'SELECT pg_sleep(2); ROLLBACK;', pay(1) + refuse(2));
  expect(Number(runs[1])).toBeLessThan(1500);
  expect([queued(), firing()]).toEqual(['1', '0']);
  await drain();
  expect([queued(), firing()]).toEqual(['0', '1']);
  db.sql(
    `INSERT INTO smarter_private.ca_incident_raise_queue (args) SELECT args || jsonb_build_object('inbox_alert', (args->'inbox_alert') || '{"status": "resolved"}') FROM smarter_private.ca_incident_raise_queue ORDER BY id DESC LIMIT 1;`
  );
  await drain();
  expect([queued(), firing()]).toEqual(['0', '1']);
}, 30_000);

it('one finding that cannot be filed is on record and never stops the ones behind it', async () => {
  db.sql(
    `INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES ('{"alert_raised": "not an id"}'), (jsonb_build_object('p_source', 'behind', 'p_severity', 'critical', 'p_dedupe_key', 'behind', 'p_discrepancy', 1));`
  );
  await drain();
  expect([queued(), incidents('behind')]).toEqual(['0', 'open x1 created,notified']);
  expect(
    db.one(
      `SELECT count(*) FROM public.ca_incident_file_failures WHERE source = 'ca_incident_raise_file'`
    )
  ).toBe('1');
  db.sql(`DELETE FROM public.ca_incident_file_failures WHERE source = 'ca_incident_raise_file';`);
});

it('the reliability intake gives way at once and keeps the delivery for its own replay', async () => {
  const same = alert('money');
  const runs = await write(alert('money') + 'SELECT pg_sleep(2);', pay(7) + same);
  expect(Number(runs[1])).toBeLessThan(1500);
  expect(
    db.one(
      'SELECT sqlstate FROM smarter_private.reliability_intake_rejections ORDER BY id DESC LIMIT 1'
    )
  ).toBe('55P03');
}, 30_000);

/** One delivery from outside, through the function the intake calls: one transaction. */
const deliver = (...events: [string, string, object][]) =>
  `SELECT public.fn_record_operational_alerts($j$${JSON.stringify(
    events.map(([source, alertname, payload]) => ({
      source,
      alertname,
      event_key: `out-${++seq}`,
      status: 'firing',
      severity: 'critical',
      payload: {
        alert: { labels: { alertname }, annotations: { summary: `${alertname} fired` } },
        ...payload,
      },
    }))
  )}$j$::jsonb);`;
const down: [string, string, object] = ['alertmanager', 'EngineDown', {}];
const outside: [string, string, object] = [
  'hetzner-network-watch',
  'EngineUnreachableFromOutside',
  {},
];
const loop = (n: number): [string, string, object] => [
  'alertmanager',
  'TournamentRestartLoop',
  { tournament_id: id(n) },
];
const cron = (active: boolean) => db.sql(`UPDATE cron.job SET active = ${active};`);

it('with pg_cron stopped an alert from outside is still sent, and once when it returns', async () => {
  const start = sent();
  cron(false);
  try {
    await db.session(deliver(down));
    expect([sent(), waiting()]).toEqual([start + 1, 0]);
    expect(last()).toContain('EngineDown fired');
    await db.session(deliver(outside));
    expect([sent(), waiting()]).toEqual([start + 2, 0]);
    // One batch with three alerts, two about the same kind.
    await db.session(deliver(loop(901), loop(902), ['alertmanager', 'PokerDiskLow', {}]));
    expect([sent(), waiting()]).toEqual([start + 4, 0]);
    // An alert of a money write has nobody to send it while the job is stopped.
    db.sql(alert('money'));
    expect([sent(), waiting()]).toEqual([start + 4, 1]);
  } finally {
    cron(true);
  }
  await drain();
  await drain();
  expect([sent(), waiting()]).toEqual([start + 5, 0]);
});

it('two deliveries at once in opposite order both send, and neither waits for the other kind', async () => {
  cron(false);
  try {
    const start = sent();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        db.session(
          i % 2 ? deliver(loop(910 + i), down, outside) : deliver(outside, down, loop(910 + i))
        )
      )
    );
    expect([sent(), waiting()]).toEqual([start + 8, 0]);
  } finally {
    cron(true);
  }
}, 30_000);

it('an alert from outside whose page meets a lock is recorded at once and left to the job', async () => {
  const start = sent();
  const held = db.session(
    `BEGIN; SELECT 1 FROM public.social_conversations FOR UPDATE; SELECT pg_sleep(2.5); COMMIT;`
  );
  await pause(300);
  const at = Date.now();
  await db.session(deliver(loop(921)));
  expect(Date.now() - at).toBeLessThan(1500);
  expect([sent(), waiting()]).toEqual([start, 1]);
  await held;
  db.sql(
    `UPDATE smarter_private.ca_owner_page_outbox SET next_try_at = now() WHERE done_at IS NULL;`
  );
  await drain();
  await drain();
  expect([sent(), waiting()]).toEqual([start + 1, 0]);
}, 30_000);

it('one busy incident never keeps the other findings from being filed in the same round', async () => {
  const held = db.session(`BEGIN; ${finding('busy')} SELECT pg_sleep(4); COMMIT;`);
  await pause(300);
  const queue = (key: string) =>
    `INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('p_source', 'behind-${key}', 'p_severity', 'critical', 'p_dedupe_key', '${key}', 'p_discrepancy', 1));`;
  db.sql(['busy', 'f1', 'busy', 'f2', 'f3', 'busy', 'f4'].map(queue).join(''));
  await drain();
  expect(queued()).toBe('3');
  expect(
    db.one(
      `SELECT string_agg(dedupe_key, ',' ORDER BY dedupe_key) FROM public.ca_drift_incidents WHERE source LIKE 'behind-%' AND status = 'open'`
    )
  ).toBe('f1,f2,f3,f4');
  await held;
  await drain();
  expect([
    queued(),
    db.one(
      `SELECT occurrences FROM public.ca_drift_incidents WHERE dedupe_key = 'busy' AND status = 'open'`
    ),
  ]).toEqual(['0', '4']);
}, 30_000);

it('the ten second job sends pages, also when the read guard beside it fails', async () => {
  const start = sent();
  const command = db.one('SELECT command FROM cron.job WHERE active');
  expect(command).toBe('CALL smarter_private.ca_ten_second_round()');
  db.sql(alert('tournament_frozen'));
  await db.session(`${command};`);
  expect(sent()).toBe(start + 1);
  const guard = 'smarter_private.fn_ca_bulk_read_gives_way(integer)';
  db.sql(`ALTER FUNCTION ${guard} RENAME TO gone;`);
  db.sql(alert('tournament_frozen'));
  await expect(db.session(`${command};`)).rejects.toThrow(/gives_way/);
  expect(sent()).toBe(start + 2);
  db.sql(`ALTER FUNCTION smarter_private.gone(integer) RENAME TO fn_ca_bulk_read_gives_way;`);
});

it('a write that is undone takes its page with it', async () => {
  const start = sent();
  db.sql(`BEGIN; ${pay(8)} ${alert('money')} ROLLBACK;`);
  await drain();
  expect([sent(), waiting()]).toEqual([start, 0]);
});

it('a page that meets a lock is tried again and sent once, and two senders send one', async () => {
  const start = sent();
  db.sql(alert('tournament_frozen') + alert('money'));
  const held = db.session(
    `BEGIN; SELECT 1 FROM public.ca_owner_page_state WHERE kind = 'money' FOR UPDATE; SELECT pg_sleep(3); COMMIT;`
  );
  await pause(300);
  await drain();
  // The other page did not wait behind it.
  expect([sent(), waiting()]).toEqual([start + 1, 1]);
  expect(
    db.one(
      `SELECT attempts || ':' || left(last_error, 5) FROM smarter_private.ca_owner_page_outbox WHERE done_at IS NULL`
    )
  ).toBe('1:55P03');
  await held;
  db.sql(
    `UPDATE smarter_private.ca_owner_page_outbox SET next_try_at = now() WHERE done_at IS NULL;`
  );
  await Promise.all([drain(), drain(), drain()]);
  expect([sent(), waiting()]).toEqual([start + 2, 0]);
}, 30_000);

it('an alert that could not be queued is recorded, and its page is found', async () => {
  const start = sent();
  db.sql('ALTER TABLE smarter_private.ca_owner_page_outbox RENAME TO gone;');
  try {
    db.sql(pay(9) + alert('tournament_frozen'));
  } finally {
    db.sql('ALTER TABLE smarter_private.gone RENAME TO ca_owner_page_outbox;');
  }
  expect([sent(), waiting()]).toEqual([start, 0]);
  await drain();
  expect(sent()).toBe(start + 1);
  await drain();
  expect(sent()).toBe(start + 1);
});

it('pages that are not being sent are heard by the agents, and sent by the hourly watch', () => {
  const start = sent();
  const heard = () =>
    db.one(
      `SELECT count(*) || ':' || max(status) FROM public.operational_alert_events WHERE alertname = 'OwnerPagesNotSent'`
    );
  const watch = () => db.one('SELECT public.fn_ca_guard_defs_watch()');
  db.sql(`UPDATE cron.job SET active = false WHERE jobname = 'ca-bulk-read-gives-way-10s';`);
  db.sql(alert('tournament_frozen'));
  db.sql(
    `UPDATE smarter_private.ca_owner_page_outbox SET queued_at = now() - interval '6 minutes' WHERE done_at IS NULL;`
  );
  watch();
  watch();
  expect([sent(), waiting(), heard()]).toEqual([start + 1, 0, '1:firing']);
  const drill = JSON.parse(db.one('SELECT public.fn_ca_alert_route_drill()'));
  expect(drill.failing).toContain('pages_are_sent_after_the_commit');
  db.sql(`UPDATE cron.job SET active = true WHERE jobname = 'ca-bulk-read-gives-way-10s';`);
  watch();
  expect(heard()).toBe('1:resolved');
});

it('the weekly drill passes through the queue and leaves nothing in it', async () => {
  db.sql(
    `INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload) VALUES ('alertmanager', 'real', 'x', 'resolved', 'warning', '{}');`
  );
  await drain();
  const before = [sent(), db.one('SELECT count(*) FROM smarter_private.ca_owner_page_outbox')];
  const drill = JSON.parse(db.one('SELECT public.fn_ca_alert_route_drill()'));
  expect(drill.failing).toEqual([]);
  expect(drill.results.map((r: { arm: string }) => r.arm)).toContain(
    'pages_are_sent_after_the_commit'
  );
  expect(drill.results.length).toBeGreaterThanOrEqual(13);
  expect([sent(), db.one('SELECT count(*) FROM smarter_private.ca_owner_page_outbox')]).toEqual(
    before
  );
});
