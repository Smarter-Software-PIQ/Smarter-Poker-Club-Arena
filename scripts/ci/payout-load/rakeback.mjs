// The Monday payout, ticked by many schedulers at once while sessions are killed, against the same week paid
// quietly in a second copy. Both must hold the same payments to the cent.
import { rng, storm } from './storm.mjs';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const { default: pg } = await import(arg('pg', 'pg'));
const random = rng(Number(arg('seed', 1)));
const connections = Number(arg('connections', 8));
const killMs = Number(arg('kill-ms', 60));
const base = { host: arg('host'), port: Number(arg('port')), user: 'postgres' };
const failures = [];
const RUNNER = `SELECT set_config('client_min_messages','error',false),set_config('statement_timeout','1500s',false),set_config('lock_timeout','30s',false); SELECT smarter_private.weekly_payout_next_round() as answer;`;
const shard = (n) => `CALL smarter_private.weekly_prep_shard(${n},4)`;

async function week(db, loud) {
  const config = { ...base, database: db };
  const at = async (minute) => {
    const admin = new pg.Client(config);
    await admin.connect();
    await admin.query(
      `do $$begin execute format('alter database ${db} set rf.clock_offset=%L',(extract(epoch from ('${minute}'::timestamptz-pg_catalog.rf_real_clock()))::numeric(20,3))::text||' seconds');end$$`
    );
    await admin.end();
    const next = new pg.Client(config);
    next.on('error', () => {});
    await next.connect();
    await next.query('set client_min_messages=error');
    return next;
  };
  const seen = { asked: 0, killed: 0, refused: {}, retried: {}, minutes: 0, stages: [] };
  let done = 0;
  for (let m = 0; m < 90 && done < 3; m++) {
    const admin = await at(
      `2026-11-16 ${m < 4 ? '08' : String(10 + Math.floor((m - 4) / 60)).padStart(2, '0')}:${String(m < 4 ? 10 + m : (m - 4) % 60).padStart(2, '0')}:20+00`
    );
    // Every scheduler asks for the payout in the same minute. A payout killed every time would never finish, so it is left
    // alone in one minute of three. Preparation shards that start in the same instant give way to each other, and in this
    // small week they would do so every minute; in one minute of three they run one after another.
    const jobs = [0, 1, 2, 3].map((n) => ({
      kind: 'shard',
      sql: shard(n),
      copies: 1,
      whole: true,
      once: true,
      spare: m % 3 !== 0,
    }));
    const runner = {
      kind: 'runner',
      sql: RUNNER,
      copies: loud ? connections : 1,
      whole: true,
      once: true,
      spare: m % 3 === 2,
    };
    if (loud && m % 3 === 1) {
      for (const { sql } of jobs.splice(0)) await admin.query(sql);
    }
    const r = await storm({
      pg,
      config,
      admin,
      jobs: [...jobs, runner],
      connections: loud ? connections + 4 : 1,
      killMs: loud ? killMs : 0,
      random,
    });
    seen.asked += r.asked;
    seen.killed += r.killed;
    seen.minutes++;
    for (const k of ['refused', 'retried'])
      for (const [w, n] of Object.entries(r[k])) seen[k][w] = (seen[k][w] ?? 0) + n;
    for (const a of runner.answers ?? []) {
      const w = a?.stage
        ? a.stage + (a.waiting?.[0]?.reason ? ' ' + a.waiting[0].reason : '')
        : String(a);
      (seen.said ??= {})[w] = (seen.said[w] ?? 0) + 1;
    }
    for (const a of runner.answers ?? [])
      if (a?.stage && !/waiting|busy/.test(a.stage))
        seen.stages.push(`${a.stage}${a.round ? ` ${a.round}` : ''}`);
    if (done || seen.stages.includes('weekly_payout_finalized')) done++;
    await admin.end();
  }
  const admin = new pg.Client(config);
  await admin.connect();
  const state = (
    await admin.query(`select jsonb_build_object(
    'legs',(select jsonb_agg(x order by x::text) from (select jsonb_build_array(stage,from_type,from_entity_id,to_type,to_entity_id,club_id,amount) x from rr.legs where stage<>'seed') l),
    'balances',(select jsonb_agg(x order by x::text) from (select jsonb_build_array('member',club_id,user_id,chip_balance) x from club_members union all select jsonb_build_array('agent',club_id,user_id,agent_wallet_balance) from agents union all select jsonb_build_array('club',id,chip_treasury) from clubs union all select jsonb_build_array('union',union_id,chip_balance,rake_wallet) from union_wallets) b),
    'receipts',(select jsonb_agg(x order by x::text) from (select jsonb_build_array(invoice_type,status,gross_amount,net_amount,club_id) x from settlement_invoices) i),
    'payouts',(select jsonb_agg(x order by x::text) from (select jsonb_build_array(club_id,user_id,status,payout_amount) x from rakeback_period_payouts) p)) s`)
  ).rows[0].s;
  const proof = (
    await admin.query(`select jsonb_build_object('money',(select sum(chip_treasury) from clubs)+(select sum(agent_wallet_balance) from agents)+(select sum(chip_balance) from club_members)+(select sum(rake_wallet+chip_balance) from union_wallets),
    'keys used twice',(select count(*)-count(distinct idempotency_key) from chip_ledger where idempotency_key is not null),
    'unpaid periods',(select count(*) from rakeback_periods where status<>'paid'),'reserved',(select coalesce(sum(remaining),0) from smarter_private.weekly_payout_wallet_reserves),
    'runs',(select count(*) from weekly_accounting_payout_pauses),'financial receipts',(select count(*) from smarter_private.weekly_payout_financial_receipts),
    'negative',(select count(*) from agents where agent_wallet_balance<0)+(select count(*) from clubs where chip_treasury<0),
    'broken checksums',(select breaks from fn_ca_verify_ledger_chain(1000000))) p`)
  ).rows[0].p;
  await admin.end();
  return { seen, state, proof };
}
const quiet = await week(arg('quiet'), false);
const loud = await week(arg('db'), true);
for (const part of Object.keys(quiet.state))
  if (JSON.stringify(quiet.state[part]) !== JSON.stringify(loud.state[part])) {
    const a = new Set((quiet.state[part] ?? []).map((x) => JSON.stringify(x)));
    const extra = (loud.state[part] ?? []).filter((x) => !a.has(JSON.stringify(x)));
    failures.push(
      `${part} differ from the quiet week: ${quiet.state[part]?.length} and ${loud.state[part]?.length}; ${JSON.stringify(extra.slice(0, 3))}`
    );
  }
for (const [name, w] of [
  ['quiet', quiet],
  ['loud', loud],
]) {
  if (!w.seen.stages.includes('weekly_payout_finalized'))
    failures.push(`the ${name} week was never finished: ${JSON.stringify(w.seen)}`);
  for (const [k, want] of Object.entries({
    'keys used twice': 0,
    'unpaid periods': 0,
    reserved: 0,
    runs: 1,
    'financial receipts': 1,
    negative: 0,
    'broken checksums': 0,
  }))
    if (Number(w.proof[k]) !== want)
      failures.push(`${name}: ${k} is ${w.proof[k]}, expected ${want}`);
}
if (Number(quiet.proof.money) !== Number(loud.proof.money))
  failures.push('the two weeks hold different money');
const report = {
  path: 'rakeback',
  connections,
  payments: loud.state.legs?.length,
  payouts: loud.state.payouts?.length,
  quiet: quiet.seen,
  loud: loud.seen,
  proof: loud.proof,
  failures,
};
console.log(JSON.stringify(report, null, 1));
process.exit(failures.length ? 1 : 0);
