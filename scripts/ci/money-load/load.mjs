// Production's own money functions under many connections, with repeats, late retries, killed
// sessions and short lock waits. Prints one JSON report; exits 1 when any chip is unaccounted for.
import { randomUUID } from 'node:crypto';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const { default: pg } = await import(arg('pg', 'pg'));
const config = {
  host: arg('host'),
  port: Number(arg('port')),
  user: 'postgres',
  database: arg('db'),
};
const CONNECTIONS = Number(arg('connections', 38));
const SECONDS = Number(arg('seconds', 20));
const KILL_EVERY_MS = Number(arg('kill-ms', 250));
let seed = Number(arg('seed', 1));
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const cents = (low, high) =>
  (Math.floor(low * 100 + random() * (high - low) * 100) / 100).toFixed(2);

process.on('uncaughtException', (error) => {
  console.error(
    `${error.code ?? ''} ${error.message}\n${(error.where ?? error.stack ?? '').slice(0, 600)}`
  );
  process.exit(2);
});
const admin = new pg.Client(config);
await admin.connect();
const rows = async (sql, values) => (await admin.query(sql, values)).rows;
const one = async (sql, values) => Object.values((await rows(sql, values))[0])[0];
const people = await rows('select n, id, load.id($1||n) as session from load.who order by n', [
  'session ',
]);
const owner = people[0];
const players = people.slice(1);
const tables = (await rows('select id from tables where club_id=load.id($1)', ['union'])).map(
  (r) => r.id
);
const club = await one('select load.id($1)', ['club']);
const lease = await one('select load.id($1)', ['lease']);

const ENGINE = JSON.stringify({ role: 'service_role' });
const as = (who) => JSON.stringify({ role: 'authenticated', sub: who.id, session_id: who.session });

/** Every place a chip can be. The sum may never change. */
const EVERYWHERE = `select ((select coalesce(sum(chip_balance),0) from club_members)
 +(select coalesce(sum(agent_wallet_balance+promo_wallet_balance),0) from agents)
 +(select coalesce(sum(chip_treasury+promo_balance+insurance_balance),0) from clubs)
 +(select coalesce(sum(chip_balance),0) from club_wallets)
 +(select coalesce(sum(chip_balance+rake_wallet+bbj_wallet+promo_wallet+insurance_wallet),0) from union_wallets)
 +(select coalesce(sum(main_balance+backup_balance+promo_balance),0) from bbj_pools)
 +(select coalesce(sum(s.stack),0) from table_seats s join tables t on t.id=s.table_id where s.left_at is null and t.tournament_id is null)
 +(select coalesce(sum(prize_balance+bounty_balance+fee_balance),0) from tournament_escrow)
 +(select coalesce(sum((stack_result->>'rake')::numeric+(stack_result->>'bbj')::numeric),0) from hand_atomic_commits where post_commit_completed_at is null)
 +(select coalesce(sum(amount),0) from cash_rake_pending)
 +(select coalesce(sum(felt_amount),0) from hand_bank_obligation_pending))::text`;

const EVENT = `select fn_create_tournament(load.id('union'),jsonb_build_object('name',$1::text,'type','freezeout','gameVariant','NLH',
 'buyIn',20,'rake',2,'startingStack',1000,'maxPlayers',500,'minPlayers',2,'startTime',(now()+interval '40 minutes')::text,
 'blindStructure','[{"level":1,"smallBlind":50,"bigBlind":100,"ante":0,"durationMinutes":8}]'::jsonb,
 'payoutStructure','[{"place":1,"percentage":100}]'::jsonb,'lateRegistrationLevels',0,'payoutPercent',15))->>'tournament_id'`;
await admin.query('set client_min_messages=error');
await admin.query(`select set_config('request.jwt.claims',$1,false)`, [as(owner)]);
const events = [];
for (let n = 1; n <= 3; n++) events.push(await one(EVENT, [`Load Event ${n}`]));
await admin.query(`select set_config('request.jwt.claims',$1,false)`, [ENGINE]);
const opening = await one(EVERYWHERE);
await admin.query('select fn_ca_ledger_replay(5000)');

const operations = [];
const late = [];
const report = { attempts: 0, repeats: 0, killed: 0, errors: {} };
let handNumber = 5_000_000;
const operation = (kind, claims, sql, values, extra = {}) => {
  const made = { kind, key: randomUUID(), claims, sql, values, done: false, ...extra };
  made.values = values.map((v) => (v === 'KEY' ? made.key : v));
  operations.push(made);
  return made;
};
const answered = (made) => made.answer && (made.answer.ok ?? made.answer.success ?? true) !== false;

const NEW = {
  async buyin() {
    return operation('buyin', ENGINE, 'select atomic_table_buyin($1,$2,$3,$4,false,$5,$6)', [
      pick(players).id,
      pick(tables),
      1 + Math.floor(random() * 6),
      cents(40, 400),
      club,
      'KEY',
    ]);
  },
  async cashout(client) {
    const seat = (
      await client.query(
        `select s.user_id,s.table_id,s.seat_number,s.occupancy_id from table_seats s join tables t on t.id=s.table_id
          where s.left_at is null and t.tournament_id is null order by random() limit 1`
      )
    ).rows[0];
    return (
      seat &&
      operation(
        'cashout',
        ENGINE,
        'select fn_cashout_seat_occupancy($1,$2,$3,$4,$5) as answer',
        [seat.user_id, seat.table_id, seat.seat_number, seat.occupancy_id, 'forced'],
        { occupancy: seat.occupancy_id }
      )
    );
  },
  async hand(client) {
    const table = pick(tables);
    const at = (
      await client.query(
        'select count(*)::int n, min(stack) low, (array_agg(user_id order by random()))[1] winner from table_seats where table_id=$1 and left_at is null',
        [table]
      )
    ).rows[0];
    if (at.n < 2 || Number(at.low) < 1) return null;
    const put = Math.min(Number(at.low), 1 + random() * 60);
    const stake = (Math.floor(put * 100) / 100).toFixed(2);
    const pot = Number(stake) * at.n;
    const rake = Math.max(0.01, Math.floor(pot * 5) / 100).toFixed(2);
    const drop = pot >= 20 ? '0.50' : '0';
    const number = ++handNumber;
    const [stacks, hand, owed, dealt] = (
      await client.query('select load.settle($1,$2,$3,$4,$5,$6) x', [
        table,
        number,
        at.winner,
        stake,
        rake,
        drop,
      ])
    ).rows[0].x;
    await client.query(`select set_config('request.jwt.claims',$1,false)`, [ENGINE]);
    const deal = (
      await client.query('select fn_cash_capture_hand_manifest($1,$2,$3,$4,$5) as answer', [
        table,
        number,
        JSON.stringify(dealt),
        'load-engine',
        lease,
      ])
    ).rows[0].answer;
    if (!deal?.funding_provenance_complete) return null; // somebody left or bought in while it was dealt
    return operation(
      'hand',
      ENGINE,
      'select fn_ca_commit_hand_settlement($1,$2,$3,$4,$5,null,0,$6,$7,$8,$9,$10) as answer',
      [
        table,
        number,
        JSON.stringify(stacks),
        rake,
        drop,
        JSON.stringify(hand),
        '[]',
        'load-engine',
        lease,
        JSON.stringify(owed),
      ],
      { table, number, drop }
    );
  },
  async send() {
    return operation(
      'send',
      as(owner),
      `select fn_agent_wallet_send($1,$2,$3,'player_wallet','Load',$4) as answer`,
      [club, pick(players).id, cents(0.01, 50), 'KEY']
    );
  },
  async claimBack() {
    const sent = operations.filter((o) => o.kind === 'send' && o.answer?.transaction_id);
    if (!sent.length) return null;
    const from = pick(sent.slice(-200));
    return operation(
      'claimBack',
      as(owner),
      `select fn_agent_wallet_claim_back($1,$2,$3,'Load',$4) as answer`,
      [club, from.answer.transaction_id, cents(0.01, Number(from.values[2])), 'KEY']
    );
  },
  async enter() {
    return operation(
      'enter',
      as(pick(players)),
      'select fn_register_for_tournament_request($1,$2) as answer',
      [pick(events), 'KEY']
    );
  },
  async leave() {
    return operation(
      'leave',
      as(pick(players)),
      'select fn_unregister_from_tournament($1,$2) as answer',
      [pick(events), 'KEY']
    );
  },
};
const MIX = [
  'buyin',
  'buyin',
  'buyin',
  'cashout',
  'cashout',
  'hand',
  'hand',
  'hand',
  'hand',
  'send',
  'send',
  'claimBack',
  'enter',
  'enter',
  'leave',
];

/** The hand's own later steps: its obligations, then the banking its projection does. */
const finishHand = (made) => {
  const step = operation(
    'bank',
    ENGINE,
    'select fn_ca_process_hand_post_commit_obligations($1) as answer',
    [made.answer.history_id]
  );
  late.push(step);
};

const pids = new Set();
const connect = async () => {
  const client = new pg.Client(config);
  client.on('error', () => {});
  await client.connect();
  await client.query(
    "set client_min_messages=error; set idle_in_transaction_session_timeout='20s'"
  );
  client.pid = client.processID;
  pids.add(client.pid);
  return client;
};

/** One try. A lost connection or a lost answer leaves the operation unknown, to be asked again with its own key. */
const attempt = async (client, made) => {
  report.attempts++;
  if (made.tries) report.repeats++;
  made.tries = (made.tries ?? 0) + 1;
  const held = random() < 0.25;
  try {
    if (held) await client.query('begin');
    await client.query(
      `select set_config('request.jwt.claims',$1,${held}), set_config('lock_timeout',$2,${held})`,
      [made.claims, random() < 0.15 ? '40ms' : '8s']
    );
    const answer = (await client.query(made.sql, made.values)).rows[0]?.answer ?? {};
    if (held) {
      await client.query('select pg_sleep($1)', [random() * 0.03]);
      await client.query('commit');
    }
    const first = !made.done;
    made.answer = answered({ answer }) || !answered(made) ? answer : made.answer;
    made.applied ||= answered({ answer });
    made.done = true;
    if (made.kind === 'hand' && made.applied && first) finishHand(made);
    if (answer.sqlstate)
      report.errors[`returned ${answer.sqlstate}`] =
        (report.errors[`returned ${answer.sqlstate}`] ?? 0) + 1;
    if (answer.retryable || ['40P01', '55P03', '40001'].includes(answer.sqlstate))
      made.done = false;
  } catch (error) {
    const code = error.code ?? 'connection lost';
    const known = ['P0001', '22023', '55000', '28000', '42501', '23505', '23514', '22003'].includes(
      code
    );
    const name = code === 'P0001' ? `P0001 ${error.message.split(/[:0-9]/)[0].slice(0, 48)}` : code;
    report.errors[name] = (report.errors[name] ?? 0) + 1;
    made.lastError = `${code} ${error.message}`;
    if (known && !made.applied) made.done = true;
    if (!known) made.done = made.applied ?? false;
    if (
      client._ending ||
      client._queryable === false ||
      ['57P01', 'connection lost', 'ECONNRESET', '25P03'].includes(code)
    )
      return false;
    if (held) await client.query('rollback').catch(() => {});
  }
  if (!made.done && made.tries < 200) late.push(made);
  return client._queryable !== false;
};

const deadline = Date.now() + SECONDS * 1000;
const worker = async () => {
  let client = await connect();
  while (Date.now() < deadline || late.length) {
    let made = null;
    try {
      if (late.length && (Date.now() >= deadline || random() < 0.45)) {
        made = late.splice(Math.floor(random() * late.length), 1)[0];
      } else if (Date.now() < deadline) {
        made = await NEW[pick(MIX)](client);
        if (made && random() < 0.35)
          late.push(made); // the same request again, maybe at the same moment
        else if (made && random() < 0.1) setTimeout(() => late.push(made), 500 + random() * 3000); // and much later
      }
    } catch {
      made = null;
      if (client._queryable === false || client._ending) {
        pids.delete(client.pid);
        client = await connect();
      }
      continue;
    }
    if (!made) {
      await new Promise((r) => setTimeout(r, 5));
      continue;
    }
    if (!(await attempt(client, made))) {
      if (!made.done) late.push(made);
      pids.delete(client.pid);
      await client.end().catch(() => {});
      client = await connect();
    }
  }
  await client.end();
};
const killer = setInterval(async () => {
  if (Date.now() > deadline) return;
  const busy = await rows(
    `select pid from pg_stat_activity where pid=any($1) and (state='active' or state='idle in transaction') order by random() limit 1`,
    [[...pids]]
  );
  if (busy[0] && (await one('select pg_terminate_backend($1)', [busy[0].pid]))) report.killed++;
}, KILL_EVERY_MS);
const started = Date.now();
await Promise.all(Array.from({ length: CONNECTIONS }, worker));
clearInterval(killer);
await new Promise((r) => setTimeout(r, 200));

// Everything asked once more, long after it was answered.
const again = await connect();
for (const made of operations.filter((o) => o.done && random() < 0.1)) {
  const was = made.applied;
  await attempt(again, made);
  if (
    was === undefined &&
    made.applied &&
    !['enter', 'leave', 'buyin', 'claimBack', 'send', 'bank'].includes(made.kind)
  )
    made.lateFirst = true;
}
while (late.length) await attempt(again, late.shift());
for (const { id } of await rows('select hand_id as id from hand_atomic_commits')) {
  await admin.query('select fn_ca_bank_pending_cash_rake($1)', [id]);
  await admin.query('select fn_ca_bank_pending_hand_obligations($1)', [id]);
  await admin.query('select fn_ca_bank_pending_hand_obligations($1)', [id]);
}
await again.end();
report.seconds = Math.round((Date.now() - started) / 1000);
report.connections = CONNECTIONS;

const by = {};
for (const made of operations) {
  const k = (by[made.kind] ??= { asked: 0, applied: 0, refused: 0, unknown: 0 });
  k.asked++;
  if (made.applied) k.applied++;
  else if (made.done) k.refused++;
  else k.unknown++;
}
report.operations = by;
report.functions = Object.fromEntries(
  (
    await rows(
      `select p.oid::regprocedure::text f, md5(pg_get_functiondef(p.oid)) m from pg_proc p where pronamespace='public'::regnamespace
        and proname = any($1) order by 1`,
      [
        'atomic_table_buyin atomic_table_buyin_before_maintenance_announcement_gate fn_cashout_seat_occupancy atomic_seat_cashout_locked atomic_credit_wallet_and_log fn_cash_capture_hand_manifest fn_ca_commit_hand_settlement fn_ca_settle_hand_stacks_absolute fn_ca_process_hand_post_commit_obligations fn_ca_bank_pending_cash_rake fn_ca_bank_pending_hand_obligations atomic_distribute_rake bbj_record_contribution fn_agent_wallet_send fn_agent_wallet_send_core_20260830 fn_agent_wallet_claim_back fn_agent_wallet_claim_back_phase2_core_20260831 fn_register_for_tournament_request fn_register_for_tournament_before_atomic_capacity_20260907 fn_unregister_from_tournament fn_ca_unregister_tournament_player_exact atomic_deduct_wallet_and_log fn_ca_chip_ledger_enrich fn_club_members_ledger_writer'.split(
          ' '
        ),
      ]
    )
  ).map(({ f, m }) => [f.split('(')[0], m])
);
if (process.argv.includes('--why')) {
  report.why = {};
  for (const o of operations.filter((o) => !o.applied)) {
    const w = `${o.kind}: ${(o.lastError ?? JSON.stringify(o.answer)).slice(0, 260)}`;
    report.why[w] = (report.why[w] ?? 0) + 1;
  }
}

const keys = (kind, applied) =>
  operations.filter((o) => o.kind === kind && !!o.applied === applied).map((o) => o.key);
const failures = [];
const expect = async (name, sql, values, wanted = '0') => {
  const got = String(await one(sql, values));
  (report.proof ??= {})[name] = got;
  if (got !== wanted) failures.push(`${name}: ${got}, expected ${wanted}`);
};
// The proof itself is proved: one cent slipped into one wallet must fail it.
if (process.argv.includes('--plant-a-cent')) {
  await admin.query('begin; set local session_replication_role=replica');
  await admin.query('update club_members set chip_balance=chip_balance+0.01 where user_id=$1', [
    players[0].id,
  ]);
  await admin.query('commit');
}
if (Object.values(by).some((k) => k.unknown)) failures.push('an operation was never answered');
await expect('chips everywhere', EVERYWHERE, [], opening);
await expect(
  'player wallets that differ from their journal',
  `select count(*) from club_members m where chip_balance <> 5000
     + coalesce((select sum(amount) from chip_ledger where to_type='player_wallet' and to_entity_id=m.user_id),0)
     - coalesce((select sum(amount) from chip_ledger where from_type='player_wallet' and from_entity_id=m.user_id),0)
   and m.club_id=load.id('club')`
);
await expect(
  'agent wallet against its journal',
  `select agent_wallet_balance - 1000000 - coalesce((select sum(amount) from chip_ledger where to_type='agent_wallet'),0)
     + coalesce((select sum(amount) from chip_ledger where from_type='agent_wallet'),0) = 0 from agents where user_id=load.id('owner')`,
  [],
  'true'
);
await expect(
  'chips on the tables against their journal',
  `select (select coalesce(sum(case when to_type='table_stack' then amount else 0 end)-sum(case when from_type='table_stack' then amount else 0 end),0) from chip_ledger)
     = (select coalesce(sum(s.stack),0) from table_seats s join tables t on t.id=s.table_id where s.left_at is null and t.tournament_id is null)`,
  [],
  'true'
);
await expect(
  'event money against its journal',
  `select (select coalesce(sum(case when to_type='prize_liability' then amount else 0 end)-sum(case when from_type='prize_liability' then amount else 0 end),0) from chip_ledger)
     = (select coalesce(sum(prize_balance+bounty_balance+fee_balance),0) from tournament_escrow)`,
  [],
  'true'
);
await expect(
  'balances below zero',
  `select (select count(*) from club_members where chip_balance<0)+(select count(*) from table_seats where stack<0)
     +(select count(*) from agents where agent_wallet_balance<0)+(select count(*) from union_wallets where rake_wallet<0 or chip_balance<0)
     +(select count(*) from bbj_pools where main_balance<0 or backup_balance<0 or promo_balance<0)`
);
await expect(
  'answered buy-ins not applied exactly once',
  `select count(*) from unnest($1::text[]) k where (select count(*) from cash_participant_funding_receipts where operation_kind='buyin' and operation_key=k)<>1`,
  [keys('buyin', true)]
);
await expect(
  'refused buy-ins that left anything behind',
  `select count(*) from unnest($1::text[]) k where exists(select 1 from cash_participant_funding_receipts where operation_key=k)
     or exists(select 1 from transaction_idempotency_keys where key=k::uuid) or exists(select 1 from entry_purchase_idempotency_receipts where idempotency_key=k)`,
  [keys('buyin', false)]
);
await expect(
  'cash-outs paid more than once',
  `select count(*) from (select idempotency_key from chip_ledger where idempotency_key like 'cashout:occupancy:%' group by 1 having count(*)>1) x`
);
await expect(
  'left seats without exactly one receipt',
  `select count(*) from unnest($1::uuid[]) o where (select count(*) from seat_cashout_receipts where occupancy_id=o)<>1`,
  [
    [
      ...new Set(
        operations.filter((o) => o.kind === 'cashout' && o.applied).map((o) => o.occupancy)
      ),
    ],
  ]
);
for (const [kind, type] of [
  ['send', 'agent_wallet_send'],
  ['claimBack', '%claim%'],
]) {
  await expect(
    `answered ${kind}s not applied exactly once`,
    `select count(*) from unnest($1::text[]) k where (select count(*) from chip_transactions where transaction_type like $2 and metadata->>'op_id'=k)<>1`,
    [keys(kind, true), type]
  );
  await expect(
    `refused ${kind}s that left anything behind`,
    `select count(*) from unnest($1::text[]) k where exists(select 1 from chip_transactions where metadata->>'op_id'=k)`,
    [keys(kind, false)]
  );
}
const settled = operations.filter((o) => o.kind === 'hand' && o.applied);
const refused = operations.filter((o) => o.kind === 'hand' && !o.applied);
await expect(
  'hands settled',
  'select count(*) from hand_atomic_commits',
  [],
  String(settled.length)
);
await expect(
  'settled hands without exactly one fee, one bank receipt and their drop',
  `select count(*) from hand_atomic_commits c where (select count(*) from rake_records where hand_id=c.hand_id)<>1
     or (select count(*) from accounting_cash_bank_receipts b join rake_records r on r.id=b.rake_record_id where r.hand_id=c.hand_id)<>1
     or (select coalesce(sum(amount),0) from bbj_contributions where hand_id=c.hand_id)<>(c.stack_result->>'bbj')::numeric
     or (select coalesce(sum(weighted_rake_credit),0) from rake_attributions where hand_id=c.hand_id)<>(c.stack_result->>'rake')::numeric`
);
await expect(
  'refused hands that left anything behind',
  `select count(*) from unnest($1::bigint[]) n where exists(select 1 from hand_history where hand_number=n) or exists(select 1 from hand_atomic_commits where hand_number=n)`,
  [refused.map((o) => o.number)]
);
await expect(
  'event seats that did not pay exactly their price',
  `select count(*) from (select tournament_id t,user_id u from tournament_players union select related_entity_id,user_id from wallet_transactions where category in ('tournament_buyin','refund')) x
    where (select coalesce(sum(case type when 'debit' then amount else -amount end),0) from wallet_transactions w where w.related_entity_id=x.t and w.user_id=x.u and category in ('tournament_buyin','refund'))
      <> (select buy_in_amount+buy_in_fee from tournaments where id=x.t)*(select count(*) from tournament_players p where p.tournament_id=x.t and p.user_id=x.u)`
);
await expect(
  'requests left half answered',
  'select count(*) from entry_purchase_idempotency_receipts where response is null'
);
await expect(
  'journal rows with a broken checksum',
  'select breaks from fn_ca_verify_ledger_chain(10000000)'
);
await expect(
  'accounts the nightly replay cannot explain',
  `select fn_ca_ledger_replay(5000)->>'disagree'`
);
report.journalRows = Number(await one('select count(*) from chip_ledger'));
report.failures = failures;
console.log(JSON.stringify(report, null, 1));
await admin.end();
process.exit(failures.length ? 1 : 0);
