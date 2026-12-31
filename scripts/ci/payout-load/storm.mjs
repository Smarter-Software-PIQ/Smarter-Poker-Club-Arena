// Many connections asking for the same payouts at the same moment, again later, and after being killed.
export const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const AGAIN = [
  '57P01',
  '57P05',
  '25P03',
  '40P01',
  '40001',
  '55P03',
  '57014',
  '08006',
  'ECONNRESET',
  'EPIPE',
  'lost',
];

/**
 * Every job {kind, claims, sql, values, copies, settled(answer)} is asked `copies` times at once, and again
 * whenever its answer was lost or `again(answer)` says it was not a real one, unless it is a scheduled one (`once`), whose next minute asks again.
 */
export async function storm({
  pg,
  config,
  admin,
  jobs,
  connections = 20,
  killMs = 60,
  random,
  settings = '',
}) {
  const report = { asked: 0, answered: 0, killed: 0, retried: {}, refused: {} };
  const queue = jobs.flatMap((job) => Array.from({ length: job.copies ?? 1 }, () => job));
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
  const pids = new Set();
  let open = 0;
  const connect = async () => {
    const client = new pg.Client(config);
    client.on('error', () => {});
    await client.connect();
    await client.query(`set client_min_messages=error; ${settings}`);
    pids.add(client.processID);
    return client;
  };
  const worker = async () => {
    let client = await connect();
    while (queue.length || open) {
      const job = queue.shift();
      if (!job) {
        await new Promise((r) => setTimeout(r, 3));
        continue;
      }
      open++;
      report.asked++;
      // On a slow machine one job could be killed for ever; after five times it is left to finish.
      if (job.spare || (job.kills ?? 0) >= 5) pids.delete(client.processID);
      else pids.add(client.processID);
      const held = !job.whole && random() < 0.3;
      try {
        if (held) await client.query('begin');
        await client.query(
          "select set_config('request.jwt.claims',$1,$2), set_config('lock_timeout',$3,$2)",
          [job.claims ?? '', held, !job.whole && random() < 0.1 ? '30ms' : '20s']
        );
        const result = await client.query(job.sql, job.values);
        const answer = (Array.isArray(result) ? result.at(-1) : result).rows[0]?.answer;
        if (held) {
          await client.query('select pg_sleep($1)', [random() * 0.02]);
          await client.query('commit');
        }
        const again = job.again?.(answer) && (job.tries = (job.tries ?? 0) + 1) < 400;
        if (again || (answer?.retryable === true && answer.ok === false)) {
          report.retried[answer.reason] = (report.retried[answer.reason] ?? 0) + 1;
          await new Promise((r) => setTimeout(r, 3 + random() * 10));
          queue.push(job);
          continue;
        }
        (job.answers ??= []).push(answer);
        report.answered++;
      } catch (error) {
        const code = error.code ?? 'lost';
        const lost = client._ending || client._queryable === false;
        if (lost || ['57P01', '57P05', '25P03'].includes(code)) {
          job.kills = (job.kills ?? 0) + 1;
          pids.delete(client.processID);
          await client.end().catch(() => {});
          client = await connect();
        }
        if (lost || AGAIN.includes(code)) {
          report.retried[code] = (report.retried[code] ?? 0) + 1;
          job.tries = (job.tries ?? 0) + 1;
          if (job.once) continue;
          if (job.tries > 400)
            throw new Error(`${job.kind} was never answered: ${code} ${error.message}`);
          if (!lost && !held) await new Promise((r) => setTimeout(r, 5 + random() * 40));
          queue.splice(Math.floor(random() * (queue.length + 1)), 0, job);
        } else {
          const why = `${job.kind}: ${code} ${error.message.slice(0, 160)}`;
          report.refused[why] = (report.refused[why] ?? 0) + 1;
          (job.errors ??= []).push(why);
        }
        if (held) await client.query('rollback').catch(() => {});
      } finally {
        open--;
      }
    }
    pids.delete(client.processID);
    await client.end();
  };
  const killer = killMs
    ? setInterval(async () => {
        try {
          const { rows } = await admin.query(
            `select pid from pg_stat_activity where pid=any($1) and state in ('active','idle in transaction') order by random() limit 1`,
            [[...pids]]
          );
          if (
            rows[0] &&
            (await admin.query('select pg_terminate_backend($1) as gone', [rows[0].pid])).rows[0]
              .gone
          )
            report.killed++;
        } catch {
          /* the next tick tries again */
        }
      }, killMs)
    : null;
  await Promise.all(Array.from({ length: connections }, worker));
  clearInterval(killer);
  return report;
}

/** Every place a chip can be. The sum may never change except by a recorded mint. */
export const EVERYWHERE = `select ((select coalesce(sum(chip_balance),0) from club_members)
 +(select coalesce(sum(agent_wallet_balance+promo_wallet_balance),0) from agents)
 +(select coalesce(sum(chip_treasury+promo_balance+insurance_balance),0) from clubs)
 +(select coalesce(sum(chip_balance),0) from club_wallets)
 +(select coalesce(sum(chip_balance+rake_wallet+bbj_wallet+promo_wallet+insurance_wallet),0) from union_wallets)
 +(select coalesce(sum(main_balance+backup_balance+promo_balance),0) from bbj_pools)
 +(select coalesce(sum(balance),0) from spin_bonus_pools)
 +(select coalesce(sum(s.stack),0) from table_seats s join tables t on t.id=s.table_id where s.left_at is null and t.tournament_id is null)
 +(select coalesce(sum(prize_balance+bounty_balance+fee_balance),0) from tournament_escrow)
 +(select coalesce(sum((stack_result->>'rake')::numeric+(stack_result->>'bbj')::numeric),0) from hand_atomic_commits where post_commit_completed_at is null)
 +(select coalesce(sum(amount),0) from cash_rake_pending)
 +(select coalesce(sum(felt_amount),0) from hand_bank_obligation_pending))::text as n`;
