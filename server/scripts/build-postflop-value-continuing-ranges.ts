/**
 * Builds server/src/engine/HorsePostflopValueContinuingRanges.data.ts (horsePostflopIsPricedNeverRolled, default OFF)
 * from showdown hand-history rows (read-only pulls, gzip JSON lines of public.hand_history: gv, cc, pl [{seat, userId,
 * isHorse}], ba [{seat, stage, action, amount, origin}], showdown_reveal {userId: cards}).
 *
 * THE RULE (the option guard's cellFor / shownCellsOfHand, docs/ops/horse-option-guard-v2.md): every PERSON whose cards
 * were shown contributes, per street, the board-relative strength of his holding on that street's board (the share of
 * 150 random holdings it beats on that board, ties half) to:
 *   bet | <size>                  a bet or raise of his that was called on the street (by the size of what it added);
 *   cont:<role>:<faced>:<answer>  a call or raise of his facing a bet, raise or jam (role: aggr when he had bet first
 *                                 on the street), by the size of the line he faced.
 * A cell's strength histogram (tenths) counts EACH PERSON ONCE (the mean of each person's own histogram); a cell is
 * written only with at least 4 people, at least 10 hands (the guard's PRIOR_N) and no person holding more than 30% of its hands. Horses' hands are not used.
 * Hold'em only (the engine reads the Omaha prices it already has).
 *
 * usage (from server/): npx tsx scripts/build-postflop-value-continuing-ranges.ts <histDir> <from> <to> [--out file]
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { Card } from '../src/types.js';
import { scoreHoldem } from '../src/engine/HorseEval.js';

const [dir, from, to] = process.argv.slice(2);
const outArg = process.argv.indexOf('--out');
const OUT =
  outArg > 0 ? process.argv[outArg + 1] : 'src/engine/HorsePostflopValueContinuingRanges.data.ts';
if (!dir || !from || !to) throw new Error('usage: <histDir> <from> <to> [--out file]');
const MIN_PEOPLE = 4;
const MIN_HANDS = 10;
const MAX_SHARE = 0.3;
const BINS = 10;
const PCT_K = 150;

const SUITS: Record<string, Card['suit']> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
  clubs: 'clubs',
  diamonds: 'diamonds',
  hearts: 'hearts',
  spades: 'spades',
};
function cardOf(x: unknown): Card | null {
  if (x && typeof x === 'object') {
    const o = x as { rank?: string; suit?: string };
    const r = o.rank === '10' ? 'T' : String(o.rank ?? '').toUpperCase();
    const s = SUITS[String(o.suit ?? '').toLowerCase()];
    return '23456789TJQKA'.includes(r) && r.length === 1 && s
      ? { rank: r as Card['rank'], suit: s }
      : null;
  }
  const m = /^(10|[2-9TJQKA])(c|d|h|s|clubs|diamonds|hearts|spades)$/i.exec(String(x ?? '').trim());
  if (!m) return null;
  const r = m[1] === '10' ? 'T' : m[1].toUpperCase();
  return { rank: r as Card['rank'], suit: SUITS[m[2].toLowerCase()] };
}
const key = (c: Card) => `${c.rank}${c.suit[0]}`;
const DECK: Card[] = [];
for (const r of '23456789TJQKA')
  for (const s of ['clubs', 'diamonds', 'hearts', 'spades'] as const)
    DECK.push({ rank: r as Card['rank'], suit: s });
function rngOf(seedText: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619);
  let t = h >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const scoreOn = (hole: Card[], board: Card[]) => {
  const cs = hole.concat(board);
  return scoreHoldem(cs, cs.length, false);
};
function percentileOn(hole: Card[], board: Card[]): number {
  const used = new Set(hole.concat(board).map(key));
  const rest = DECK.filter((c) => !used.has(key(c)));
  const rnd = rngOf(`pct|${hole.map(key).join(',')}|${board.map(key).join(',')}`);
  const me = scoreOn(hole, board);
  let sc = 0;
  for (let i = 0; i < PCT_K; i++) {
    const a = rest.slice();
    for (let q = 0; q < 2; q++) {
      const j = q + Math.floor(rnd() * (a.length - q));
      [a[q], a[j]] = [a[j], a[q]];
    }
    const o = scoreOn(a.slice(0, 2), board);
    sc += me > o ? 1 : me === o ? 0.5 : 0;
  }
  return sc / PCT_K;
}
const bucketOf = (f: number) =>
  f <= 0.36 ? '<=33' : f <= 0.58 ? '34-55' : f <= 0.83 ? '56-80' : f <= 1.05 ? '81-100' : '>pot';
const STREETS = ['preflop', 'flop', 'turn', 'river'];
const BOARD_N: Record<string, number> = { flop: 3, turn: 4, river: 5 };
const FORCED = new Set([
  'sb',
  'bb',
  'post',
  'post_sb',
  'post_bb',
  'blind',
  'straddle',
  'ante',
  'bomb_ante',
  'dead',
]);

// cell -> person -> percentiles
const cells = new Map<string, Map<string, number[]>>();
const add = (cell: string, u: string, p: number) => {
  if (!cells.has(cell)) cells.set(cell, new Map());
  const m = cells.get(cell)!;
  if (!m.has(u)) m.set(u, []);
  m.get(u)!.push(p);
};
let hands = 0;
let used = 0;
for (const f of readdirSync(dir)
  .filter((x) => x.startsWith('part'))
  .sort()) {
  for (const line of gunzipSync(readFileSync(join(dir, f)))
    .toString('utf8')
    .split('\n')) {
    if (!line.trim()) continue;
    const h = JSON.parse(line);
    hands++;
    if (h.gv !== 'nlh' || String(h.created_at) < from || String(h.created_at) >= to) continue;
    const board = (h.cc ?? []).map(cardOf).filter(Boolean) as Card[];
    const shown = (h.showdown_reveal ?? h.shown ?? {}) as Record<string, unknown[]>;
    if (board.length !== 5 || !Object.keys(shown).length) continue;
    const seatOf = new Map<number, { userId: string; isHorse: boolean }>(
      (h.pl ?? []).map((p: { seat: number; userId: string; isHorse: boolean }) => [p.seat, p])
    );
    // the walk (the option guard's walkHand): call amounts add, bet/raise/all_in amounts are street "to" amounts
    type W = {
      seat: number;
      st: string;
      kind: string | null;
      act: string;
      toCall: number;
      aggressive: boolean;
      bucket: string | null;
    };
    const walked: W[] = [];
    const inv = new Map<number, number>();
    let stc = new Map<number, number>();
    let street = '';
    for (const a of h.ba ?? []) {
      const st = String(a.stage);
      const ac = String(a.action) === 'allin' ? 'all_in' : String(a.action);
      if (ac.startsWith('rit')) continue;
      if (st !== street && STREETS.includes(st)) {
        street = st;
        stc = new Map();
      }
      const amt = Number(a.amount) || 0;
      const top = Math.max(0, ...stc.values());
      const mine = stc.get(a.seat) ?? 0;
      const toCall = Math.max(0, top - mine);
      let pot = 0;
      for (const v of inv.values()) pot += v;
      const d: W = {
        seat: a.seat,
        st,
        kind: null,
        act: ac,
        toCall,
        aggressive: false,
        bucket: null,
      };
      if (ac === 'return') inv.set(a.seat, (inv.get(a.seat) ?? 0) - amt);
      else if (ac === 'ante' || ac === 'bomb_ante') inv.set(a.seat, (inv.get(a.seat) ?? 0) + amt);
      else if (FORCED.has(ac) || ac === 'call') {
        inv.set(a.seat, (inv.get(a.seat) ?? 0) + amt);
        stc.set(a.seat, mine + amt);
        if (ac === 'call') d.kind = 'call';
      } else if (ac === 'bet' || ac === 'raise' || ac === 'all_in') {
        let ad = amt - mine;
        if (ad < 0) ad = amt;
        inv.set(a.seat, (inv.get(a.seat) ?? 0) + ad);
        stc.set(a.seat, Math.max(mine, mine + ad));
        if (ad > toCall + 1e-9) {
          d.aggressive = true;
          d.kind = toCall <= 1e-9 ? 'bet' : 'raise';
          d.bucket = bucketOf((ad - toCall) / Math.max(pot + toCall, 1e-9));
        } else d.kind = 'call';
      } else if (ac === 'check') d.kind = 'check';
      else if (ac === 'fold') d.kind = 'fold';
      if (FORCED.has(ac) || a.origin === 'forced') d.kind = null;
      walked.push(d);
    }
    let any = false;
    walked.forEach((d, j) => {
      if (!d.kind || !BOARD_N[d.st]) return;
      const p = seatOf.get(d.seat);
      if (!p || !p.userId || p.isHorse || !shown[p.userId]) return;
      const hole = (shown[p.userId] ?? []).map(cardOf).filter(Boolean) as Card[];
      if (hole.length !== 2) return;
      const bd = board.slice(0, BOARD_N[d.st]);
      const gs = `nlh:${d.st}`;
      let pct: number | null = null;
      const P = () => (pct ??= percentileOn(hole, bd));
      if ((d.kind === 'bet' || d.kind === 'raise') && d.bucket) {
        for (const e of walked.slice(j + 1)) {
          if (e.st !== d.st || e.act === 'return') break;
          if (e.kind === 'call') {
            add(`${gs}|bet|${d.bucket}`, p.userId, P());
            any = true;
            break;
          }
          if (e.aggressive) break;
        }
      }
      if ((d.kind === 'call' || d.kind === 'raise') && d.toCall > 0) {
        let fl: W | null = null;
        for (let k = j - 1; k >= 0 && walked[k].st === d.st; k--)
          if (walked[k].aggressive) {
            fl = walked[k];
            break;
          }
        let role = 'open';
        for (let k = j - 1; k >= 0 && walked[k].st === d.st; k--)
          if (walked[k].seat === d.seat && walked[k].aggressive) {
            role = 'aggr';
            break;
          }
        if (fl && fl.bucket) {
          const fac = fl.act === 'all_in' ? 'jam' : fl.kind;
          add(`${gs}|cont:${role}:${fac}:${d.kind}|${fl.bucket}`, p.userId, P());
          any = true;
        }
      }
    });
    if (any) used++;
  }
}
const out: Record<string, { w: number[]; people: number; n: number }> = {};
let refused = 0;
for (const [cell, per] of [...cells.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  const n = [...per.values()].reduce((s, x) => s + x.length, 0);
  const top = Math.max(...[...per.values()].map((x) => x.length));
  if (per.size < MIN_PEOPLE || n < MIN_HANDS || top / n > MAX_SHARE) {
    refused++;
    continue;
  }
  const w = new Array(BINS).fill(0);
  for (const xs of per.values())
    for (const p of xs) w[Math.min(BINS - 1, Math.floor(p * BINS))] += 1 / xs.length / per.size;
  out[cell] = { w: w.map((x) => Math.round(x * 1e4) / 1e4), people: per.size, n };
}
const body = `/**
 * GENERATED by server/scripts/build-postflop-value-continuing-ranges.ts (horsePostflopIsPricedNeverRolled, default
 * OFF; read only by HorsePostflopIsPricedNeverRolled.ts). Hold'em: the board-relative strength (tenths) of the hands
 * PEOPLE showed after continuing against a bet / raise (cont:<role>:<faced>:<answer>) and of their called bets (bet),
 * per street and size cell; each person counted once; cells with fewer than ${MIN_PEOPLE} people, fewer than ${MIN_HANDS} hands or one person over
 * ${MAX_SHARE * 100}% of the hands are not written. Showdown hands ${from} to ${to} (UTC), strictly before the grade days.
 * No identity, no Horse card.
 */
export const POSTFLOP_VALUE_CONTINUING_RANGES = Object.freeze({
  from: ${JSON.stringify(from)},
  to: ${JSON.stringify(to)},
  showdownHands: ${used},
  minPeople: ${MIN_PEOPLE},
  minHands: ${MIN_HANDS},
  maxShare: ${MAX_SHARE},
  cells: Object.freeze(${JSON.stringify(out, null, 2)} as Record<string, { w: number[]; people: number; n: number }>),
});
`;
writeFileSync(OUT, body);
console.log(
  `rows ${hands}, hands used ${used}, cells written ${Object.keys(out).length}, refused ${refused}`
);
