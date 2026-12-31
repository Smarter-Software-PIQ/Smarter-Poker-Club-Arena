// Plants one money error at a time in a finished world, runs every scheduled money check exactly as its job
// calls it, and lists the checks that speak up only because of the plant. Everything planted is rolled back.
// The checksum check is left out: it sees that
// the plant edited an old journal row, which a faulty payout never does.
export const CHECKS = [
  'fn_rake_bbj_audit(2)',
  'fn_ca_conservation_sweep()',
  'fn_ca_settlement_correctness_check()',
  'fn_ca_tournament_conservation_confirm()',
  'fn_ca_duplicate_structure_payout_check(24)',
  'fn_spin_unpaid_check(7)',
  'fn_spin_chip_conservation_check(6)',
  'fn_spin_fairness_check(7)',
  'fn_tournament_rake_settlement_check(30,7)',
  'fn_tournament_money_conservation(1,1.0,200)',
  'fn_tournament_payout_sweep(30,false,150000)',
  '(select count(*) from fn_cash_pot_conservation_check(8))',
  '(select count(*) from fn_payout_guarantee_check(2))',
  'fn_ca_ledger_replay(5000)',
  '(select count(*) from reconcile_ledger_nightly())',
  'fn_ca_quick_reconcile()',
  'fn_ca_negative_balance_watch()',
  'fn_ca_suspense_regression_check()',
  'fn_ca_trial_balance_watch()',
  'fn_ca_escrow_balance_drift(1)',
  'fn_uncollected_entry_check(60)',
  'fn_rake_attribution_drift_audit(2)',
  `fn_rake_law_check('2 hours'::interval)`,
  'fn_rakeback_settler_stranded_source_check()',
  'fn_ca_replay_terminal_receipts(26,4000)',
  'fn_union_integrity_sweep_all()',
  'fn_post_commit_stranded_watchdog()',
  'fn_lightning_prime_time_check()',
];
const SAID = `select coalesce(jsonb_object_agg(k,v),'{}') as said from (
  select 'alert '||source||' | '||left(message,150) k, jsonb_build_object('severity',max(severity),'n',count(*)) v from financial_alerts where resolved is not true group by 1
  union all select 'incident '||source||' | '||dedupe_key||' | '||left(coalesce(suspected_cause,''),150), jsonb_build_object('severity',max(severity),'n',count(*)) from ca_drift_incidents where status<>'resolved' group by 1) x`;

export async function speakUp(client, plant = '') {
  await client.query('begin isolation level repeatable read');
  try {
    if (plant) {
      await client.query('set local session_replication_role=replica');
      await client.query(plant);
      await client.query('set local session_replication_role=origin');
    }
    const errors = {};
    for (const check of CHECKS) {
      await client.query('savepoint one');
      try {
        await client.query(`select ${check}`);
        await client.query('release savepoint one');
      } catch (error) {
        errors[check] = error.message.slice(0, 200);
        await client.query('rollback to savepoint one');
      }
    }
    return { said: (await client.query(SAID)).rows[0].said, errors };
  } finally {
    await client.query('rollback');
  }
}

/** Run as a script: every plant of one path must make at least one check speak up, and none may speak without one. */
if (process.argv[1]?.endsWith('checks.mjs')) {
  const arg = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
  const { default: pg } = await import(arg('pg'));
  const { PLANTS } = await import('./plants.mjs');
  const client = new pg.Client({
    host: arg('host'),
    port: Number(arg('port')),
    user: 'postgres',
    database: arg('db'),
  });
  await client.connect();
  await client.query(
    `set client_min_messages=error; select set_config('request.jwt.claims','{"role":"service_role"}',false)`
  );
  const clean = await speakUp(client);
  const failures = Object.entries(clean.errors).map(
    ([check, why]) => `${check} could not run: ${why}`
  );
  for (const name of Object.keys(clean.said))
    if (
      /fn_ca_(jackpot|weekly)_payout_check|fn_ca_lightning_stack_check|fn_payout_guarantee_check|fn_rake_bbj_audit/.test(
        name
      )
    )
      failures.push(`said without a plant: ${name}`);
  const caught = {};
  for (const [plant, sql] of Object.entries(PLANTS[arg('path')])) {
    const { said } = await speakUp(client, sql);
    caught[plant] = [
      ...new Set(
        Object.keys(said)
          .filter(
            (k) =>
              JSON.stringify(said[k]) !== JSON.stringify(clean.said[k]) &&
              !k.startsWith('alert drift_incident')
          )
          .map((k) =>
            k
              .split(' | ')[0]
              .split(' ')[1]
              .replace('fn_ca_conservation_sweep:', '')
              .replace('financial_alerts:', '')
          )
      ),
    ];
    if (!caught[plant].length) failures.push(`no scheduled check reports ${plant}`);
  }
  await client.end();
  console.log(JSON.stringify({ path: arg('path'), caught, failures }, null, 1));
  process.exit(failures.length ? 1 : 0);
}
