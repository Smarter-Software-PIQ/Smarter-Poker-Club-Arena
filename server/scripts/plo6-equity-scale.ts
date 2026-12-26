/**
 * PLO6's own equity scale: how equity spreads over random PLO6 hands on random flops against 1 to 4 opponents
 * (sweepF, 2026-12-25; option plo6ReadsItsOwnEquityScale, docs/horse-root-causes.d/plo6-value-bars-used-other-games-scale.md).
 *
 * PLO6 deals only: no played hand, no person, no other game. Each row is the percentile table (0 to 100) of
 * `simulateEquity` (the engine's own, 1,000 run-outs) over 20,000 random six-card hands with a random flop.
 *
 *   cd server && npx tsx scripts/plo6-equity-scale.ts            # prints PLO6_EQUITY_SCALE (HorsePlo6EquityScale.ts)
 *   cd server && npx tsx scripts/plo6-equity-scale.ts --check    # the committed table against 10,000 fresh deals
 * Deterministic: the same seed prints the same numbers. The table takes about ten minutes, the check five.
 */
import { plo6FlopEquities } from '../src/testing/plo6FlopEquities.js';

/** The value bars multiwayValueBar is asked for (HorseLogic.decidePostflop). */
const BARS = [0.52, 0.62, 0.8];

/** 101 percentiles (0 to 100), three decimals. */
export function percentiles(sorted: readonly number[]): number[] {
  return Array.from(
    { length: 101 },
    (_, k) => +sorted[Math.round((k / 100) * (sorted.length - 1))]!.toFixed(3)
  );
}

async function check(): Promise<void> {
  const { multiwayValueBar } = await import('../src/engine/HorseEval.js');
  const { PLO6_EQUITY_SCALE } = await import('../src/engine/HorsePlo6EquityScale.js');
  const e = plo6FlopEquities(10_000, 60_606);
  const over = (n: number, bar: number): number =>
    (100 * e[n]!.filter((x) => x >= bar).length) / e[n]!.length;
  let worst = 0;
  for (const bar of BARS)
    for (let n = 2; n <= 4; n++) {
      const want = over(1, bar);
      const own = multiwayValueBar(bar, n, PLO6_EQUITY_SCALE);
      const shared = multiwayValueBar(bar, n);
      worst = Math.max(worst, Math.abs(over(n, own) - want));
      console.log(
        `bar ${bar} v ${n}: heads-up ${want.toFixed(2)}% of hands clear it; own scale ${own.toFixed(3)} ` +
          `${over(n, own).toFixed(2)}%; shared scale ${shared.toFixed(3)} ${over(n, shared).toFixed(2)}%`
      );
    }
  console.log(`worst miss of the own scale: ${worst.toFixed(2)} points`);
  process.exitCode = worst <= 1.5 ? 0 : 1;
}

if (process.argv[1]?.endsWith('plo6-equity-scale.ts')) {
  if (process.argv.includes('--check')) await check();
  else {
    const e = plo6FlopEquities(Number(process.env.DEALS ?? 20_000), 20_261_225);
    for (let n = 1; n <= 4; n++) console.log(`  ${n}: [${percentiles(e[n]!).join(', ')}],`);
  }
}
