/**
 * The node sets, bars and per-option cases of LAW aStagedOmahaOptionHasNoSlowTail (read its header first), shared by
 * the files that run them.
 *
 * ONE LAW, SEVERAL FILES (2026-12-25). Timing laws run one file at a time in one worker, so a file is the smallest
 * piece of that work a shard can be handed. The law grew by one case per staged option to 190 cases: 490 to 867
 * seconds in one file, the longest single thing in an engine pull request, and no number of shards could finish
 * before it. Its cases do not depend on each other, so they are dealt to TAIL_PARTS files. A new staged option lands
 * in one of them by itself; the law's own file proves that every option is in exactly one part and that every part
 * has its file. The pre-push guard ends a run that is silent for four minutes, and a file only speaks when it is done:
 * when a part grows past two minutes, raise TAIL_PARTS and add the file.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OPTION_SHADOW_STAGE } from './HorseOptionShadowStage.js';
import { barrelPlanRollDecide } from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  bothTailCosts,
  tailCostGaps,
  type measureTailCost,
  type TailBars,
} from '../testing/tailCost.js';

export const BARS: TailBars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };

/**
 * FOUND BY THIS LAW ON ITS FIRST RUN (2026-12-02; the first four default OFF, no switch row, none in watch): their own
 * computation is the tail (Mac, 180 nodes, quotients tail / max / alloc). Each is held to its own ceiling (twice
 * its measured tail and max) so it cannot grow, and must meet BARS before it takes a switch row: fix it, then take it
 * off this list. The list may only shrink (a new name here is refused below).
 */
export const KNOWN_SLOW_TAIL: Readonly<Record<string, { tail: number; max: number }>> =
  Object.freeze({
    // 2026-12-02 follow-up: 3.78 -> 2.57 (paired five-round median in the law; 1.62 measured alone). The board is now
    // read once per sample; what remains is its 700-sample x 3-runout equity (about 5 ms on the nodes it prices).
    omahaBigDrawBetIsPricedOnHisResponse: { tail: 2.57, max: 2.68 },
    // its flop call tree's measured-range sample (already on the integer fast score): 1.69-2.27 paired median, 2.47 with
    // the first version's per-node minimum. Not fixed; fix before a switch row.
    omahaFlopRealizationIsPriced: { tail: 2.47, max: 2.56 },
    // LIVE ON (lead-13 ruling 2026-12-02): 2.10 on a hosted shard with the per-node minimum; paired five-round median
    // 1.33-1.37 on the Mac (max 1.44-1.58). Kept here with its measured tail until its switch row is off (RETIRE: 0
    // acted receipts in 14 days), then dropped.
    omahaMathCorePlo5Flop: { tail: 1.37, max: 1.58 },
    // FOUND when the law was extended to hold'em (2026-12-03, both default OFF, no switch row): the paired median reads
    // 1.82-2.24 (on 5.8 ms where off is 1.7 ms) and 1.46-2.43; their own pricing is the tail. Fix before a switch row.
    holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced: { tail: 2.24, max: 1.98 },
    holdemMultiwayOpeningBluffIsPriced: { tail: 2.43, max: 2.6 },
  });
// Taken off (2026-12-02): omahaCbetRaiseIsPriced 7.75 -> 1.31 (its flop EV sample on the fast score, counts
// byte-identical); omahaMultiwayValueBetIsPriced 1.28-1.51 under the paired median (2.33 only with the per-node
// minimum of the first version of this law).
// omahaMultiwayValueBetIsPriced was NOT added back here (2026-12-11, coordinator ruling on #13153): it read tail
// 2.04-2.08 on CI once the meter read real time, and a staged option must take shadow, which an off-only one cannot.
// It is unstaged (HorseOptionShadowStage.ts) and held off-only (HorseOptionSwitch.ts) instead; re-staging it brings it
// back under these bars before it can take any switch row. The list stays at most 5.
export const KNOWN_SLOW_TAIL_MAX = 5;

export interface TailNode {
  k: string;
  tag: string;
  plan?: boolean;
  street: string;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}
export const NODES: TailNode[] = gunzipSync(
  readFileSync(join(__dirname, 'HorseOptionTailCost.states.ndjson.gz'))
)
  .toString('utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as TailNode);

export const HOLDEM_NODES: TailNode[] = gunzipSync(
  readFileSync(join(__dirname, 'HorseHoldemTailCost.states.ndjson.gz'))
)
  .toString('utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as TailNode);

/**
 * The hold'em staged options, with the companions the stage passes: every entry staged in a game other than PLO4/PLO5.
 * FOUND 2026-12-05 (lane MCSEED): the filter read 'no game 4/5', so an entry staged in both families
 * (horseEstimatesAreSeededPerNode: PLO4/PLO5 and NLH cash / Lightning / tournament) was timed on the Omaha nodes only
 * and its hold'em tail was never measured. A mixed entry is now timed on both node sets.
 */
export const HOLDEM_STAGED = Object.entries(OPTION_SHADOW_STAGE)
  .filter(([, e]) => e.games.some((g) => g !== 4 && g !== 5))
  .map(([name, e]) => ({ name, companions: [...(e.companions ?? [])] }));

/** The staged options re-decided in PLO4/PLO5 after the flop, with the companions the stage passes. */
export const STAGED = Object.entries(OPTION_SHADOW_STAGE)
  .filter(
    ([, e]) =>
      e.games.some((g) => g === 4 || g === 5) &&
      (!e.streets || e.streets.some((s) => s === 'flop' || s === 'turn' || s === 'river'))
  )
  .map(([name, e]) => ({ name, companions: [...(e.companions ?? [])] }));

export const decide = (n: TailNode, opts: Record<string, unknown>) =>
  barrelPlanRollDecide(n, opts, 1, n.plan, false, false);

export const TAIL_PARTS = 8;

/** The options of one part (1-based): every TAIL_PARTS-th, so each part gets the same mix as the list grows. */
export const tailPart = <T>(options: readonly T[], part: number): T[] =>
  options.filter((_, i) => i % TAIL_PARTS === part - 1);

/**
 * One timed case per staged option of `part`. The caller passes measureTailCost itself: a file is run alone, away
 * from other workers, because its own text calls a measuring helper (src/testing/timingLaws.ts).
 */
export function tailCases(
  part: number,
  options: readonly { name: string; companions: string[] }[],
  nodes: readonly TailNode[],
  label: string,
  measure: (
    off: (n: TailNode) => unknown,
    on: (n: TailNode) => unknown
  ) => ReturnType<typeof measureTailCost>
): void {
  for (const { name, companions } of tailPart(options, part))
    it(`${name}: tail, max and allocation within the bars`, () => {
      const on = { [name]: true, ...Object.fromEntries(companions.map((c) => [c, true])) };
      const off = Object.fromEntries(companions.map((c) => [c, true]));
      const known = KNOWN_SLOW_TAIL[name];
      const bars = known ? { ...BARS, tail: 2 * known.tail, max: 2 * known.max } : BARS;
      const rounds = () =>
        measure(
          (n) => decide(n, off),
          (n) => decide(n, { ...off, ...on })
        );
      let m = rounds();
      // Over a bar: measured again, and judged on both (bothTailCosts).
      if (tailCostGaps(m, bars).gaps.length) m = bothTailCosts(m, rounds());
      const r = tailCostGaps(m, bars);
      const top = (v: number[]) => Math.max(...v).toFixed(1);
      console.info(
        `[tail ${name}] ${nodes.length} ${label}, ${m.rounds.length} rounds: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)} alloc ${r.alloc.toFixed(2)} allocTail ${r.allocTail.toFixed(2)} spread ${r.tailSpread.toFixed(2)} (max ms on ${top(m.on.map((s) => s.ms))} off ${top(m.off.map((s) => s.ms))})${known ? ' KNOWN_SLOW_TAIL' : ''}`
      );
      expect(r.gaps).toEqual([]);
    }, 300_000);
}
