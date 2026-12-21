/**
 * PREFLOP RAISE READS THE FLOOR RECORD, SIMULATED OPPONENTS (readsB2-24, 2026-12-20): bar B10 of
 * plo-lead16-01BNteGa/readsB2-24/BARS-B2.md for preflopRaiseReadsTheFloorRecordWindowed.
 *
 *   cd server
 *   npx tsx src/scripts/floorPfrReadOpponentLeague.ts --seed=20261222 --pairs=3000
 *
 * Three scripted opponents of StyleReadLeagueField run through ExploiterLeague's cell against production Horses (NLH,
 * six seats, 100 bb), the whole cell once with the option OFF and once ON, same seed and deals: lp_tight (tight
 * value-only: vpip 0.15, pfr 0.12, never bluffs), lp_maniac (vpip 0.59, pfr 0.37) and lp_time_shifter (the selective and
 * the maniac gear alternating every 200 of its hands). ON lays the scripted seat's floor pfr window on the Horses'
 * decision state, as the worker's read view would: the newest 400 of its hands (the league has no clock, so the 24 h
 * limit never binds), counted from its own preflop actions. OFF lays nothing. The league's OFF read is the league's
 * shared memory, not a production per-Horse entry (reported as such). Paired per deal (onPair), SE from the pair
 * differences. Development measurement only: no database, no scheduler, no writer. Ends with an explicit exit.
 */
process.env.EQUITY_GOVERNOR = 'off';
process.env.SUPABASE_URL = 'https://supabase.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'floor-pfr-league-offline-placeholder';

const args = new Map(
  process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=') as [string, string])
);
const seed = Number(args.get('seed') ?? 20261222);
const pairs = Number(args.get('pairs') ?? 3000);
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(pairs) || pairs < 1)
  throw new Error('--seed and --pairs are whole numbers');
const MIN_PAIRS = 3000;
const WINDOW = 400;
const EXPLOITER_ID = 'league-human-1';

const { runExploiterCell, exploiterSpotHelpers: H } =
  await import('../benchmark/ExploiterLeague.js');
const { styleLeagueField } = await import('../benchmark/StyleReadLeagueField.js');

const meanSe = (xs: number[]): { mean: number; se: number; n: number } => {
  const n = xs.length;
  const m = xs.reduce((a, x) => a + x, 0) / Math.max(1, n);
  const v = xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, n - 1);
  return { mean: m, se: Math.sqrt(v / Math.max(1, n)), n };
};
const notAbove = (m: number, se: number, n: number): string =>
  n < MIN_PAIRS ? `NOT YET (n ${n} < ${MIN_PAIRS})` : m > 2 * se ? 'FAIL' : 'PASS';

type Run = { perPair: number[]; clock: number[]; foldShare: number; faced: number };
async function run(name: string, on: boolean): Promise<Run> {
  const base = styleLeagueField()[name]!;
  const recent: number[] = [];
  let hands = 0;
  let raisedThisHand = false;
  let started = false;
  const window = new Map<string, { hands: number; pfr: number }>();
  const clockAtPair: number[] = [];
  const perPair: number[] = [];
  const policy = (s: Parameters<typeof base>[0], horse: Parameters<typeof base>[1]) => {
    if (s.stage === 'preflop' && !H.iActedThisStreet(s)) {
      // a new hand of the scripted seat: the hand before it is complete and joins its floor window
      if (started) {
        recent.push(raisedThisHand ? 1 : 0);
        if (recent.length > WINDOW) recent.shift();
        window.set(EXPLOITER_ID, { hands: recent.length, pfr: recent.reduce((a, x) => a + x, 0) });
      }
      started = true;
      raisedThisHand = false;
      hands++;
    }
    const d = base(s, horse);
    if (
      s.stage === 'preflop' &&
      (d.action === 'raise' || d.action === 'bet' || d.action === 'all_in')
    )
      raisedThisHand = true;
    return d;
  };
  const r = await runExploiterCell({
    exploiter: 'reg_tag',
    variant: 'nlh',
    seats: 6,
    stackBB: 100,
    pairs,
    seed,
    memory: 'on',
    horseOpts: on ? { preflopRaiseReadsTheFloorRecordWindowed: true } : {},
    policy,
    sandboxes: on ? (sbE) => void (sbE.floorPfrReads = window) : undefined,
    onPair: (_p, e) => {
      perPair.push(e);
      clockAtPair.push(hands);
    },
  });
  const pre = r.streets.preflop;
  const faced = pre.fold + pre.call + pre.raise;
  return { perPair, clock: clockAtPair, foldShare: faced ? pre.fold / faced : 0, faced };
}

const lines: string[] = [];
const results: Record<string, unknown> = {};
for (const name of ['lp_tight', 'lp_maniac', 'lp_time_shifter']) {
  const off = await run(name, false);
  const on = await run(name, true);
  const d = on.perPair.map((x, i) => (x - off.perPair[i]!) * 100);
  const all = meanSe(d);
  results[name] = {
    off: meanSe(off.perPair.map((x) => x * 100)),
    on: meanSe(on.perPair.map((x) => x * 100)),
    diff: all,
  };
  if (name === 'lp_tight')
    lines.push(
      `B10a tight value-only (lp_tight) bb/100 ON - OFF ${all.mean.toFixed(2)} +/- ${all.se.toFixed(2)} (pairs ${all.n}): ${notAbove(all.mean, all.se, all.n)}`
    );
  if (name === 'lp_maniac') {
    const se = Math.hypot(
      Math.sqrt((on.foldShare * (1 - on.foldShare)) / Math.max(1, on.faced)),
      Math.sqrt((off.foldShare * (1 - off.foldShare)) / Math.max(1, off.faced))
    );
    const fd = on.foldShare - off.foldShare;
    lines.push(
      `B10b aggressive (lp_maniac) Horses' preflop fold share facing its wagers ON ${on.foldShare.toFixed(4)} (n ${on.faced}) - OFF ${off.foldShare.toFixed(4)} (n ${off.faced}) = ${fd.toFixed(4)} +/- ${se.toFixed(4)}: ${notAbove(fd, se, all.n)}; its bb/100 ON - OFF ${all.mean.toFixed(2)} +/- ${all.se.toFixed(2)}: ${notAbove(all.mean, all.se, all.n)}`
    );
    results[name] = {
      ...(results[name] as object),
      foldShare: { on: on.foldShare, off: off.foldShare, diff: fd, se },
    };
  }
  if (name === 'lp_time_shifter') {
    const after = d.filter((_, i) => off.clock[i]! >= 200 && off.clock[i]! % 200 < 100);
    const a = meanSe(after);
    lines.push(
      `B10c style switcher (lp_time_shifter) bb/100 ON - OFF over the first 100 hands after each switch ${a.mean.toFixed(2)} +/- ${a.se.toFixed(2)} (pairs ${a.n}): ${notAbove(a.mean, a.se, all.n)}; over all pairs ${all.mean.toFixed(2)} +/- ${all.se.toFixed(2)}: ${notAbove(all.mean, all.se, all.n)}`
    );
    results[name] = { ...(results[name] as object), afterSwitch: a };
  }
}
for (const l of lines) console.log(l);
console.log(`RESULT_JSON ${JSON.stringify({ seed, pairs, results })}`);
process.exit(0);
export {};
