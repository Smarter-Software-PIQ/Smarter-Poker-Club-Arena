/**
 * Generates server/src/engine/HorseHoldemPreflopExactEquity.data.ts (satelliteSeatEquityDecidesExactly, PLO lead-17
 * worker nlh-sat3, 2026-12-10): for every hero class H and villain class V of the 169 (NASH_PUSH_FOLD_V2.classes
 * order), with one combo of H fixed (the first of the class), the integer S(H, V) = the sum over every villain combo
 * of V sharing no card with it and every one of the C(48, 5) = 1,712,304 boards of 2 for a win and 1 for a tie,
 * scored with the engine's own evaluator (HorseEval.scoreHoldemPlus2Ids). Full enumeration: no sampling, no seed.
 *
 * Usage, from server/:
 *   npx tsx scripts/holdem-preflop-exact-equity-gen.ts                  enumerate everything (hours) and write the file
 *   npx tsx scripts/holdem-preflop-exact-equity-gen.ts --rows 0:3       enumerate hero rows 0..2 only; print, no write
 *   npx tsx scripts/holdem-preflop-exact-equity-gen.ts --from-tsv F     write the file from lines "H V n S" (class
 *     names) produced by the same enumeration elsewhere (server/scripts/holdem-preflop-exact-equity-twin.c: same order, same integers; rows of
 *     the upper triangle only are enough, the rest follows from S(V, H) = (2 P D - c(H) S(H, V)) / c(V) with P the
 *     compatible combo pairs, D = 1,712,304 and c the combos of a class). Every row it is given is re-checked here
 *     for the symmetry, and --verify K re-enumerates K seeded-random class pairs with the engine's evaluator.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { Card, CardRank, CardSuit } from '../src/types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from '../src/engine/HorseEval.js';
import { NASH_PUSH_FOLD_V2 } from '../src/engine/HorseNashPushFoldV2.data.js';

const VERSION = 'holdem-preflop-exact-equity-v1';
const BOARDS = 1712304;
const CLASSES: readonly string[] = NASH_PUSH_FOLD_V2.classes;
const RANKS = 'AKQJT98765432';
const SUITS: readonly CardSuit[] = ['hearts', 'diamonds', 'clubs', 'spades'];
const DECK: Card[] = [];
for (let r = 0; r < 13; r++)
  for (let s = 0; s < 4; s++) DECK.push({ rank: RANKS[r] as CardRank, suit: SUITS[s] });
const EVAL = DECK.map((c) => holdemCardId(c));

export function combosOf(cls: string): Array<[number, number]> {
  const r1 = RANKS.indexOf(cls[0]);
  const r2 = RANKS.indexOf(cls[1]);
  const out: Array<[number, number]> = [];
  if (cls.length === 2) {
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) out.push([r1 * 4 + i, r2 * 4 + j]);
  } else if (cls.endsWith('s')) {
    for (let s = 0; s < 4; s++) out.push([r1 * 4 + s, r2 * 4 + s]);
  } else {
    for (let a = 0; a < 4; a++)
      for (let b = 0; b < 4; b++) if (a !== b) out.push([r1 * 4 + a, r2 * 4 + b]);
  }
  return out;
}
const COMBOS = CLASSES.map(combosOf);
const bits = {
  once: 0,
  twice: 0,
  thrice: 0,
  four: 0,
  sm0: 0,
  sm1: 0,
  sm2: 0,
  sm3: 0,
  sc0: 0,
  sc1: 0,
  sc2: 0,
  sc3: 0,
  count: 0,
};

/** S(H, v) for every villain class v in `vs`, H's first combo fixed: full board enumeration. */
export function enumerateRow(
  h: number,
  vs: readonly number[]
): Map<number, { n: number; s: number }> {
  const [a, b] = COMBOS[h][0];
  const villains: Array<[number, number, number]> = [];
  for (const v of vs)
    for (const [x, y] of COMBOS[v])
      if (x !== a && x !== b && y !== a && y !== b) villains.push([v, x, y]);
  const acc = new Float64Array(villains.length);
  const deck: number[] = [];
  for (let id = 0; id < 52; id++) if (id !== a && id !== b) deck.push(id);
  const board = new Uint8Array(5);
  const n = deck.length;
  for (let i1 = 0; i1 < n; i1++)
    for (let i2 = i1 + 1; i2 < n; i2++)
      for (let i3 = i2 + 1; i3 < n; i3++)
        for (let i4 = i3 + 1; i4 < n; i4++)
          for (let i5 = i4 + 1; i5 < n; i5++) {
            const d = [deck[i1], deck[i2], deck[i3], deck[i4], deck[i5]];
            for (let k = 0; k < 5; k++) board[k] = EVAL[d[k]];
            packHoldemBoardBits(board, 5, bits as never);
            const hs = scoreHoldemPlus2Ids(bits as never, EVAL[a], EVAL[b], false);
            for (let k = 0; k < villains.length; k++) {
              const [, x, y] = villains[k];
              if (d.includes(x) || d.includes(y)) continue;
              const vs2 = scoreHoldemPlus2Ids(bits as never, EVAL[x], EVAL[y], false);
              acc[k] += hs > vs2 ? 2 : hs === vs2 ? 1 : 0;
            }
          }
  const out = new Map<number, { n: number; s: number }>();
  for (let k = 0; k < villains.length; k++) {
    const v = villains[k][0];
    const o = out.get(v) ?? { n: 0, s: 0 };
    o.n++;
    o.s += acc[k];
    out.set(v, o);
  }
  return out;
}

function nOf(h: number, v: number): number {
  const [a, b] = COMBOS[h][0];
  let c = 0;
  for (const [x, y] of COMBOS[v]) if (x !== a && x !== b && y !== a && y !== b) c++;
  return c;
}

function write(table: Uint32Array, source: string): void {
  const b64 = Buffer.from(table.buffer).toString('base64');
  const lines: string[] = [];
  for (let k = 0; k < b64.length; k += 100) lines.push(`  '${b64.slice(k, k + 100)}',`);
  const here = dirname(fileURLToPath(import.meta.url));
  writeFileSync(
    join(here, '..', 'src', 'engine', 'HorseHoldemPreflopExactEquity.data.ts'),
    `/**
 * GENERATED by server/scripts/holdem-preflop-exact-equity-gen.ts. Do not edit by hand.
 * ${source}.
 * For hero class H (row) and villain class V (column), in the class order of HorseNashPushFoldV2.data
 * (NASH_PUSH_FOLD_V2.classes), with the first combo of H fixed: S(H, V) = the sum over every villain combo of V sharing no card with it and every one of
 * the C(48, 5) = ${BOARDS} boards of 2 for a win and 1 for a tie (full enumeration, no sampling), as little-endian
 * uint32, base64. The exact equity of H against V is S / (2 x n x ${BOARDS}), n = the compatible villain combos.
 */
export const HOLDEM_PREFLOP_EXACT_EQUITY_VERSION = '${VERSION}' as const;
export const HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS = ${BOARDS};
export const HOLDEM_PREFLOP_EXACT_EQUITY_U32_BASE64: string = [
${lines.join('\n')}
].join('');
`
  );
}

const args = process.argv.slice(2);
const flag = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
if (flag('--from-tsv')) {
  const idx = new Map(CLASSES.map((c, i) => [c, i]));
  const table = new Uint32Array(169 * 169);
  const have = new Uint8Array(169 * 169);
  for (const line of readFileSync(flag('--from-tsv') as string, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const [hc, vc, n, s] = line.split('\t');
    const h = idx.get(hc) as number;
    const v = idx.get(vc) as number;
    if (h === undefined || v === undefined) throw new Error(`unknown class in ${line}`);
    if (Number(n) !== nOf(h, v)) throw new Error(`combo count ${line} vs ${nOf(h, v)}`);
    table[h * 169 + v] = Number(s);
    have[h * 169 + v] = 1;
  }
  let derived = 0;
  for (let h = 0; h < 169; h++)
    for (let v = 0; v < 169; v++) {
      const k = h * 169 + v;
      const kt = v * 169 + h;
      const ch = COMBOS[h].length;
      const cv = COMBOS[v].length;
      const pairs = nOf(h, v) * ch; // compatible combo pairs (= nOf(v, h) * cv)
      if (pairs !== nOf(v, h) * cv) throw new Error(`pair count ${CLASSES[h]} ${CLASSES[v]}`);
      if (have[k] && have[kt]) {
        if (ch * table[k] + cv * table[kt] !== 2 * pairs * BOARDS)
          throw new Error(`symmetry ${CLASSES[h]} ${CLASSES[v]}`);
      } else if (have[kt] && !have[k]) {
        const t = 2 * pairs * BOARDS - cv * table[kt];
        if (t % ch !== 0) throw new Error(`not divisible ${CLASSES[h]} ${CLASSES[v]}`);
        table[k] = t / ch;
        derived++;
      } else if (!have[k]) throw new Error(`missing ${CLASSES[h]} ${CLASSES[v]}`);
    }
  const K = Number(flag('--verify') ?? 0);
  let state = 0x20261210 >>> 0;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  for (let i = 0; i < K; i++) {
    const h = next() % 169;
    const v = next() % 169;
    const got = enumerateRow(h, [v]).get(v) ?? { n: 0, s: 0 };
    const ok = got.n === nOf(h, v) && got.s === table[h * 169 + v];
    process.stderr.write(
      `verify ${CLASSES[h]} ${CLASSES[v]} ${got.s} ${table[h * 169 + v]} ${ok ? 'OK' : 'MISMATCH'}\n`
    );
    if (!ok) throw new Error('verify mismatch');
  }
  write(
    table,
    `Full enumeration, packaged from the C twin's lines (${derived} cells by symmetry); ${K} pairs re-enumerated`
  );
  process.stderr.write(`written; derived ${derived}\n`);
} else {
  const rows = flag('--rows');
  const [r0, r1] = rows ? rows.split(':').map(Number) : [0, 169];
  const table = new Uint32Array(169 * 169);
  const all = Array.from({ length: 169 }, (_, i) => i);
  for (let h = r0; h < r1; h++) {
    const row = enumerateRow(h, all);
    for (const [v, o] of row) {
      table[h * 169 + v] = o.s;
      if (rows) process.stdout.write(`${CLASSES[h]}\t${CLASSES[v]}\t${o.n}\t${o.s}\n`);
    }
  }
  if (!rows) write(table, 'full enumeration');
}
