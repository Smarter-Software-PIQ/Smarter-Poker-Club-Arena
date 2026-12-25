/**
 * HorseAllInOrFoldSolved.data.ts: how a table plays All-In-Or-Fold when every player prices (PLO lead-24 worker aof24, 2026-12-22;
 * holdemAllInOrFoldIsPricedOnMeasuredRanges). Fictitious play over the option's own cells and its own price (aofAllInValue), starting from
 * the measured ranges, on the real states of nodes.txt (stacks and places written by fit.py; no player, no card): in each round every
 * class of every state answers the average so far, and the average moves toward the answers. No draw: the same file every time.
 * Usage (from server/): npx tsx scripts/holdem-all-in-or-fold-ranges-fit/solve.ts [--nodes <nodes.txt>] [--rounds 18] --out <table.ts>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ocBandOf } from '../../src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.js';
import {
  ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT,
  ALL_IN_OR_FOLD_MEASURED,
  aofAllInValue,
  type AofCell,
  type AofPlace,
  type AofSpot,
  type AofTables,
} from '../../src/engine/HorseAllInOrFoldPrice.js';

const arg = (name: string, fallback?: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i > 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
};
const rounds = Number(arg('rounds', '18'));
const num = (s: string): number[] => s.split(',').map(Number);
const states = readFileSync(
  arg('nodes', fileURLToPath(new URL('./nodes.txt', import.meta.url))),
  'utf8'
)
  .trim()
  .split('\n')
  .map((line) => {
    const [cell, own, live, pot, ante, shoverBehind, allIn, behind] = line.split('|') as string[];
    const [table, index] = num(cell!);
    const spot: Omit<AofSpot, 'heroClass'> = {
      stackBB: Number(own),
      inBB: Number(live),
      potBB: Number(pot),
      ante: ante === '1',
      shoverBehind: Number(shoverBehind),
      lossWeight: ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT,
      allIn: allIn
        ? allIn.split(';').map((x) => {
            const [kind, a, b, big, stackBB] = num(x) as [number, number, number, number, number];
            const place: AofPlace =
              kind === 0
                ? { kind: 'first', behind: a, depthBB: b }
                : kind === 1
                  ? { kind: 'one', shoverBehind: a, sizeBB: b, bigBlind: big === 1 }
                  : kind === 2
                    ? { kind: 'two', sizeBB: b, bigBlind: big === 1 }
                    : { kind: 'blind' };
            return { place, stackBB };
          })
        : [],
      behind: behind
        ? behind.split(';').map((x) => {
            const [stackBB, inBB, big] = num(x) as [number, number, number];
            return { stackBB, inBB, bigBlind: big === 1 };
          })
        : [],
    };
    return { table: table!, index: index!, spot };
  })
  .filter((s) => s.spot.allIn.length <= 3 && s.spot.stackBB > s.spot.inBB);

const cell = (rate: Float64Array): AofCell => ({
  rate,
  band: ocBandOf(rate),
  players: Number.POSITIVE_INFINITY,
  against: new Array(169),
});
const average = [
  ALL_IN_OR_FOLD_MEASURED.firstIn,
  ALL_IN_OR_FOLD_MEASURED.answerOne,
  ALL_IN_OR_FOLD_MEASURED.answerTwo,
].map((t) => t.map((c) => Float64Array.from(c.rate)));
/** All in where it wins, fold where it loses, half way at the line: a tenth of a big blind wide. */
const answer = (value: number): number => Math.max(0, Math.min(1, 0.5 + value * 10));
for (let round = 0; round < rounds; round++) {
  const [firstIn, answerOne, answerTwo] = average.map((t) => t.map(cell)) as [
    AofCell[],
    AofCell[],
    AofCell[],
  ];
  const tables: AofTables = { firstIn, answerOne, answerTwo };
  const sums = new Map<string, { sum: Float64Array; n: number; table: number; index: number }>();
  for (const s of states) {
    const key = `${s.table},${s.index}`;
    let at = sums.get(key);
    if (!at)
      sums.set(key, (at = { sum: new Float64Array(169), n: 0, table: s.table, index: s.index }));
    at.n++;
    for (let h = 0; h < 169; h++)
      at.sum[h]! += answer(aofAllInValue({ ...s.spot, heroClass: h }, tables) ?? 0);
  }
  // the first rounds leave the measured play behind quickly; then the plain average of the answers
  const step = round < 4 ? 1 / (round + 1.25) : 1 / (round - 1);
  let moved = 0;
  let count = 0;
  for (const at of sums.values()) {
    const rate = average[at.table]![at.index]!;
    for (let h = 0; h < 169; h++) {
      const best = at.sum[h]! / at.n;
      moved += Math.abs(best - rate[h]!);
      count++;
      rate[h]! += step * (best - rate[h]!);
    }
  }
  console.error(
    `round ${round + 1}: mean distance from the best answer ${(moved / count).toFixed(4)}`
  );
}
const table = (name: string, doc: string, t: Float64Array[]): string => {
  const bytes = Buffer.alloc(t.length * 169);
  t.forEach((r, c) => r.forEach((x, k) => (bytes[c * 169 + k] = Math.round(x * 250))));
  const s = bytes.toString('base64');
  const lines = Array.from(
    { length: Math.ceil(s.length / 96) },
    (_, i) => `  '${s.slice(i * 96, i * 96 + 96)}',\n`
  );
  return `/** ${doc} */\nexport const ${name}: string = [\n${lines.join('')}].join('');\n`;
};
writeFileSync(
  arg('out'),
  `/**
 * GENERATED by server/scripts/holdem-all-in-or-fold-ranges-fit/solve.ts (PLO lead-24 worker aof24, 2026-12-22) for
 * holdemAllInOrFoldIsPricedOnMeasuredRanges. Do not edit by hand. Solved, not measured: ${rounds} rounds of every player pricing with the option's
 * own price, from HorseAllInOrFoldRanges.data.ts, on ${states.length} real states (nodes.txt beside the generator). Same cells and bytes as that file.
 */
` +
    table('ALL_IN_OR_FOLD_SOLVED_FIRST_IN', 'First in.', average[0]!) +
    table('ALL_IN_OR_FOLD_SOLVED_ANSWER_ONE', 'Over one all-in.', average[1]!) +
    table('ALL_IN_OR_FOLD_SOLVED_ANSWER_TWO', 'Over two or more.', average[2]!)
);
