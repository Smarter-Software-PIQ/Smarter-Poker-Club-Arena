// Lightning hands, spins, jackpots, each settled by production's own functions over many connections
// while sessions are killed and requests repeat. Prints one JSON report; exits 1 when anything is wrong.
import { EVERYWHERE, rng, storm } from './storm.mjs';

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
const UNITS = Number(arg('units', 40));
const connections = Number(arg('connections', 20));
const killMs = Number(arg('kill-ms', 60));
const random = rng(Number(arg('seed', 1)));
const pick = (list) => list[Math.floor(random() * list.length)];
const some = (low, high) => low + Math.floor(random() * (high - low + 1));

process.on('uncaughtException', (error) => {
  console.error(
    `${error.code ?? ''} ${error.message}\n${(error.where ?? error.stack ?? '').slice(0, 900)}`
  );
  console.error(JSON.stringify({ stages: report.stages, failures }, null, 1));
  process.exit(2);
});
const admin = new pg.Client(config);
await admin.connect();
await admin.query('set client_min_messages=error');
const ENGINE = JSON.stringify({ role: 'service_role' });
await admin.query(`select set_config('request.jwt.claims',$1,false)`, [ENGINE]);
const rows = async (sql, values) => (await admin.query(sql, values)).rows;
const one = async (sql, values) => Object.values((await rows(sql, values))[0])[0];
const report = { path: arg('path'), connections, stages: {} };
const failures = [];
const expect = async (name, sql, wanted = '0', values = []) => {
  const got = String(await one(sql, values));
  (report.proof ??= {})[name] = got;
  if (got !== String(wanted)) failures.push(`${name}: ${got}, expected ${wanted}`);
};
const stage = async (name, jobs) => {
  const at = Date.now();
  const r = await storm({ pg, config, admin, jobs, connections, killMs, random });
  report.stages[name] = { jobs: jobs.length, ...r, ms: Date.now() - at };
  for (const job of jobs)
    if (!(job.answers ?? []).some((a) => job.done(a)) && !job.mayRefuse)
      failures.push(
        `${name}: ${job.kind} never succeeded: ${JSON.stringify(job.answers?.at(-1) ?? job.errors?.at(-1)).slice(0, 300)}`
      );
  return jobs;
};
const engine = (kind, sql, values, extra = {}) => ({
  kind,
  sql,
  values,
  claims: ENGINE,
  copies: some(1, 3),
  done: (a) => a?.ok === true,
  ...extra,
});
const player = (n) =>
  JSON.stringify({ role: 'authenticated', sub: people[n].id, session_id: people[n].session });
const people = await rows(
  `select n, id, load.id('session '||n) as session from load.who order by n`
);
const lease = await one(`select load.id('lease')`);
const opening = await one(EVERYWHERE);

const PATHS = {
  async spins() {
    const games = await rows(
      `select n, load.id('spin '||n) id, load.id('launch '||n) launch, (array[1,5,10,25])[1+n%4] buy from generate_series(1,$1) n`,
      [UNITS]
    );
    await stage(
      'open',
      games.map((g) => engine('open', 'select load.spin_open($1,$2) as answer', [g.id, g.buy]))
    );
    for (const g of games)
      g.table = await one('select id from tables where tournament_id=$1', [g.id]);
    const seats = [];
    let next = 0; // in turn, because nobody may sit at more than four tables
    for (const g of games) {
      g.seats = [0, 1, 2].map(() => 1 + (next++ % (people.length - 1)));
      g.seats.forEach((n, i) =>
        seats.push({
          ...engine('seat', 'select fn_take_seat_and_buy_in($1,$2) as answer', [g.table, i + 1]),
          claims: player(n),
          done: (a) => a?.ok === true || a?.already_seated === true,
          // Nobody else asks for this seat: the seat door answers "seat_taken" for a lock wait that ran out too.
          again: (a) => a?.reason === 'seat_taken',
          game: g,
          n,
        })
      );
    }
    await stage('seats', seats);
    const taken = await rows(
      `select t.tournament_id id, count(*)::int n from table_seats s join tables t on t.id=s.table_id where s.left_at is null and t.tournament_id is not null group by 1`
    );
    if (taken.length !== games.length || taken.some((t) => t.n !== 3))
      failures.push('a spin did not fill');
    await stage(
      'lease',
      games.map((g) =>
        engine(
          'lease',
          `select to_jsonb(l) as answer from claim_tournament_lease_v2($1,'load-engine','load-proof',$2,30) l`,
          [g.id, lease],
          { done: (a) => a != null }
        )
      )
    );
    await stage(
      'begin',
      games.map((g) =>
        engine('begin', 'select fn_begin_tournament_launch_atomic($1,$2,now(),$3) as answer', [
          g.id,
          g.launch,
          lease,
        ])
      )
    );
    await stage(
      'draw',
      games.map((g) =>
        engine(
          'draw',
          'select fn_spin_draw_and_settle_atomic($1,$2,$3,load.spin_rules($4)) as answer',
          [g.id, g.launch, lease, g.buy],
          { copies: some(2, 5) }
        )
      )
    );
    await stage(
      'launch',
      games.map((g) =>
        engine('launch', 'select fn_complete_tournament_launch_atomic($1,$2,$3) as answer', [
          g.id,
          g.launch,
          lease,
        ])
      )
    );
    for (const g of games) {
      await admin.query('select load.spin_played($1)', [g.id]);
      g.winner = await one(
        `select user_id from tournament_players where tournament_id=$1 and status='playing'`,
        [g.id]
      );
    }
    await stage(
      'finish',
      games.map((g) =>
        engine('finish', `select fn_claim_tournament_finish($1,$2,'load') as answer`, [
          g.id,
          g.winner,
        ])
      )
    );
    const paid = await stage(
      'pay',
      games.map((g) =>
        engine(
          'pay',
          `select fn_complete_tournament_terminal($1,$2,'places') as answer`,
          [g.id, g.winner],
          { copies: some(2, 5) }
        )
      )
    );
    for (const job of paid)
      if (new Set((job.answers ?? []).filter((a) => a?.ok).map((a) => JSON.stringify(a))).size > 1)
        failures.push('two answers to one spin payout differ');
    await stage(
      'pay late',
      paid.map((job) => ({ ...job, answers: [], copies: 1 }))
    );
    await expect(
      'spins completed',
      `select count(*) from tournaments where variant='spin' and status='COMPLETED'`,
      UNITS
    );
    await expect(
      'spins without one draw and one contribution',
      `select count(*) from tournaments t where variant='spin' and ((select count(*) from spin_reserve_ledger where tournament_id=t.id and kind='jackpot_draw')<>1 or (select count(*) from spin_reserve_ledger where tournament_id=t.id and kind='contribution')<>1)`
    );
    await expect(
      'spins whose winners did not get exactly the drawn prize, once each',
      `select count(*) from tournaments t where variant='spin' and exists (select 1 from
         (select p.user_id, round(t.prize_pool*(x->>'percentage')::numeric/100,2) due from jsonb_array_elements(t.payout_structure::jsonb) x join tournament_players p on p.tournament_id=t.id and p.position=(x->>'place')::int) d
         full join (select user_id, sum(amount) got, count(*) n from wallet_transactions where related_entity_id=t.id and type='credit' and category='prize' group by 1) g using(user_id)
         where d.due is distinct from g.got or g.n<>1)`
    );
    await expect(
      'spin prize legs against the prize',
      `select count(*) from tournaments t where variant='spin' and prize_pool<>(select sum(amount) from chip_ledger where tournament_id=t.id and category='tournament_prize')`
    );
    await expect(
      'escrow left behind',
      `select coalesce(sum(prize_balance+bounty_balance+fee_balance),0)::numeric(12,2) from tournament_escrow`,
      '0.00'
    );
    await expect(
      'reserve against its ledger',
      `select balance-5000-(select sum(amount) from spin_reserve_ledger)=0 from spin_bonus_pools`,
      'true'
    );
    await expect(
      'fee banked once',
      `select (select sum(rake_wallet) from union_wallets)=(select sum(3*buy_in_amount*0.08) from tournaments where variant='spin')`,
      'true'
    );
  },

  async jackpots() {
    const hits = [];
    for (let n = 1; n <= UNITS; n++) {
      const t = 1 + (n % 8);
      const seated = await rows(
        'select user_id, seat_number, occupancy_id from table_seats where table_id=load.id($1) and left_at is null order by seat_number',
        [`table ${t}`]
      );
      const [loser, winner, ...others] = seated.map((s) => s.user_id).sort(() => random() - 0.5);
      const gone = people[48 + t].id;
      const strangers = (await rows(`select load.id('stranger 1') a, load.id('stranger 2') b`))[0];
      const dealt = [loser, winner, ...others, gone, ...(n % 3 ? [] : [strangers.a, strangers.b])];
      await admin.query('set session_replication_role=replica');
      await admin.query(
        `insert into hand_history(id,table_id,hand_number,pot_size,small_blind,big_blind,rake_amount,bbj_amount,game_variant,players,winners,actions,community_cards,started_at,ended_at)
         select gen_random_uuid(),load.id($1),$2,100,1,2,0,0,'nlh',(select jsonb_agg(jsonb_build_object('userId',u)) from unnest($3::uuid[]) u),'[]','[]','{2c,3d,4h,5s,9c}',now(),now()`,
        [`table ${t}`, 9_000_000 + n, dealt]
      );
      await admin.query('set session_replication_role=origin');
      hits.push({
        n,
        t,
        mini: n % 2 === 0,
        dealt,
        seated: seated.map((s) => s.user_id),
        loser,
        winner,
      });
    }
    const ask = (h) => ({
      kind: h.mini ? 'mini' : 'main',
      claims: ENGINE,
      copies: some(2, 5),
      done: (a) => a?.applied || a?.already_paid,
      hit: h,
      sql: h.mini
        ? `select to_jsonb(p) as answer from fn_bbj_mini_payout(load.id('pool'),load.id($1),$2,'load',$3,$4,$5,$6) p`
        : `select to_jsonb(p) as answer from bbj_atomic_payout_v2(load.id('pool'),load.id($1),$2,5,$3,$4,$5,$6) p`,
      values: [`table ${h.t}`, 9_000_000 + h.n, h.loser, h.winner, h.dealt, h.seated],
    });
    const leaving = (
      await rows(
        `select user_id,table_id,seat_number,occupancy_id from table_seats where left_at is null order by random() limit 12`
      )
    ).map((s) =>
      engine(
        'cashout',
        `select fn_cashout_seat_occupancy($1,$2,$3,$4,'forced') as answer`,
        [s.user_id, s.table_id, s.seat_number, s.occupancy_id],
        { done: () => true, mayRefuse: true }
      )
    );
    const paid = await stage('pay', [...hits.map(ask), ...leaving]);
    for (const job of paid.filter((j) => j.hit)) {
      const applied = job.answers.filter((a) => a?.applied).length;
      if (applied > 1) failures.push(`hit ${job.hit.n} was applied ${applied} times`);
    }
    await expect(
      'shares kept for people without a club wallet',
      'select count(*) from bbj_unclaimed_shares where paid_at is null',
      2 * Math.floor(UNITS / 3)
    );
    // One of them joins the club: the next repeat of each hit pays what was kept, once.
    await admin.query(
      `set session_replication_role=replica; insert into club_members(club_id,user_id,role,status,chip_balance) values(load.id('club'),load.id('stranger 1'),'player','active',0); set session_replication_role=origin`
    );
    await stage(
      'pay late',
      hits.map((h) => ask(h))
    );
    await expect(
      'shares still kept',
      'select count(*) from bbj_unclaimed_shares where paid_at is null',
      Math.floor(UNITS / 3)
    );
    await expect(
      'the joined player was paid what was kept',
      `select chip_balance=(select sum(amount) from bbj_unclaimed_shares where user_id=load.id('stranger 1') and paid_at is not null) from club_members where user_id=load.id('stranger 1')`,
      'true'
    );
    await expect('hits recorded once', `select count(*) from bbj_payouts`, UNITS);
    await expect(
      'hits whose shares do not add up to the cent',
      `select count(*) from bbj_payouts p where total_amount<>loser_share+winner_share+table_share or total_amount<>(select coalesce(sum(amount),0) from bbj_payout_recipients where payout_id=p.id)+(select coalesce(sum(amount),0) from bbj_unclaimed_shares where payout_id=p.id and paid_at is null)`
    );
    await expect(
      'jackpot bank against its journal',
      `select 590000.48-(select main_balance+backup_balance+promo_balance from bbj_pools)=(select sum(case when from_type='bbj_pool' then amount else -amount end) from chip_ledger where from_type='bbj_pool' or to_type='bbj_pool')`,
      'true'
    );
  },

  async lightning() {
    const hands = [];
    for (let n = 1; n <= UNITS; n++) {
      const put = some(2, 20),
        rake = Math.max(0.01, Math.floor((put * 3 + 1) * 5) / 100),
        bbj = put > 7 ? 0.5 : 0;
      const d = await one('select load.ln_deal($1,$2,$3,$4)', [`h${n}`, put, rake, bbj]);
      hands.push({
        n,
        rake,
        bbj,
        d,
        args: { p_results: d.results, p_rake: rake, p_bbj: bbj, p_hand_row: d.row },
      });
    }
    const settle = (h) =>
      engine(
        'settle',
        `select fn_lightning_settle_hand($1,$1,load.id('table 1'),'load-engine',$2,$3,$4,$5,$6) as answer`,
        [h.d.hand, lease, JSON.stringify(h.d.results), h.rake, h.bbj, JSON.stringify(h.d.row)],
        { copies: some(1, 4), hand: h, done: (a) => a?.ok === true }
      );
    const keep = (h) =>
      engine(
        'keep',
        `select to_jsonb(fn_lightning_keep_unsettled_hand($1,$1,load.id('table 1'),'load',$2)) as answer`,
        [h.d.hand, JSON.stringify(h.args)],
        { copies: 1, done: () => true }
      );
    const kept = (h) =>
      engine('kept', 'select fn_lightning_settle_kept_hand($1) as answer', [h.d.hand], {
        copies: some(1, 3),
        hand: h,
        mayRefuse: true,
      });
    const half = hands.filter((h) => h.n % 2);
    await stage('keep', half.map(keep));
    const reap = Array.from({ length: 12 }, () =>
      engine('reap', 'select fn_lightning_reap_formations() as answer', [], {
        copies: 1,
        done: () => true,
      })
    );
    const jobs = await stage('settle', [...hands.map(settle), ...half.map(kept), ...reap]);
    for (const h of hands) {
      const first = jobs
        .filter((j) => j.hand === h)
        .flatMap((j) => j.answers ?? [])
        .filter((a) => a?.ok);
      if (new Set(first.map((a) => a.hand_history_id)).size !== 1)
        failures.push(`hand ${h.n} was recorded more than once`);
    }
    await stage(
      'settle late',
      hands.map((h) => ({ ...settle(h), copies: 1 }))
    );
    await stage(
      'bank',
      (await rows('select hand_id from hand_atomic_commits')).map((r) =>
        engine(
          'bank',
          'select fn_ca_process_hand_post_commit_obligations($1) as answer',
          [r.hand_id],
          { done: () => true }
        )
      )
    );
    for (const { hand_id } of await rows('select hand_id from hand_atomic_commits')) {
      await admin.query('select fn_ca_bank_pending_cash_rake($1)', [hand_id]);
      for (let i = 0; i < 2; i++)
        await admin.query('select fn_ca_bank_pending_hand_obligations($1)', [hand_id]);
    }
    await expect(
      'hands settled once',
      `select count(*) from lightning_hand h join hand_atomic_commits c on c.hand_id=h.hand_history_id where settled_at is not null and voided_at is null`,
      UNITS
    );
    await expect(
      'stacks against every hand played',
      `select count(*) from table_seats s where left_at is null and stack<>400+coalesce((select sum(net_result) from lightning_hand_player where player_id=s.user_id),0)`
    );
    await expect(
      'hands whose players, fee and drop do not add up',
      `select count(*) from lightning_hand h where (select sum(stack_before-stack_after) from lightning_hand_player where hand_id=h.hand_id)<>(settle_receipt->>'rake')::numeric+(settle_receipt->>'bbj')::numeric`
    );
    await expect(
      'hands without exactly one fee and their drop',
      `select count(*) from hand_atomic_commits c where (select count(*) from rake_records where hand_id=c.hand_id)<>1 or (select coalesce(sum(amount),0) from bbj_contributions where hand_id=c.hand_id)<>(c.stack_result->>'bbj')::numeric`
    );
    await expect(
      'settlement marks left behind',
      'select count(*) from lightning_settlement_marker'
    );
  },
};
await PATHS[report.path]();
await expect('chips everywhere', EVERYWHERE, opening);
await expect(
  'player wallets that differ from their journal',
  `select count(*) from club_members m where m.club_id=load.id('club') and chip_balance <> case when user_id in (select id from load.who) then 5000 else 0 end
  + coalesce((select sum(amount) from chip_ledger where to_type='player_wallet' and to_entity_id=m.user_id),0) - coalesce((select sum(amount) from chip_ledger where from_type='player_wallet' and from_entity_id=m.user_id),0)`
);
await expect(
  'chips on the tables against their journal',
  `select (select coalesce(sum(case when to_type='table_stack' then amount else 0 end)-sum(case when from_type='table_stack' then amount else 0 end),0) from chip_ledger)
  = (select coalesce(sum(s.stack),0) from table_seats s join tables t on t.id=s.table_id where s.left_at is null and t.tournament_id is null)`,
  'true'
);
await expect(
  'journal rows with a broken checksum',
  'select breaks from fn_ca_verify_ledger_chain(10000000)'
);
await expect(
  'payments journalled twice under one key',
  `select count(*) from (select idempotency_key from chip_ledger where idempotency_key is not null group by 1 having count(*)>1) x`
);
report.failures = failures;
console.log(JSON.stringify(report, null, 1));
await admin.end();
process.exit(failures.length ? 1 : 0);
