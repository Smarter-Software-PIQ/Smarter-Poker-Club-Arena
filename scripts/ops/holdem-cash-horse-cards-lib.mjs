/**
 * THE HAND WALK OF THE NLH CASH TABLES MEASURED ON THE HORSES' OWN PLAY (PLO/NLH lane worker cashtwo25, 2026-12-22).
 * Shared by scripts/ops/holdem-cash-four-bet-range-fit.mjs and scripts/ops/holdem-cash-turn-wager-range-fit.mjs. Reads
 * the rows of pull kind 'nlh-cash-horse-cards' (server/scripts/holdem-cash-horse-cards/horse-cards-pull.sql): public actions, the
 * first node's seats, the board, and per seat the account, whether it is a Horse, its all-in-adjusted result and a
 * HORSE's own cards. A person's cards are never in a row.
 *
 * walkHand(row) replays the chips of one hand from its public actions and returns every voluntary decision with the
 * state it was made in; a hand whose replayed pot disagrees with a public node's pot is refused (null), never repaired.
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';

const RANKS = 'AKQJT98765432';
const SUIT_OF = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const FORCED = new Set([
  'sb',
  'bb',
  'ante',
  'post',
  'post_bb',
  'post_sb',
  'dead_blind',
  'bb_ante',
  'big_blind',
  'small_blind',
  'missed_blind',
]);
const STAGE = { p: 0, f: 1, t: 2, r: 3 };

/** 'Qd', '10h', '3spades' or { rank, suit } -> { rank, suit } in the engine's card shape; null when it is not a card. */
export function cardOf(x) {
  let rank;
  let suit;
  if (x && typeof x === 'object') {
    rank = String(x.rank ?? '');
    suit = String(x.suit ?? '');
  } else if (typeof x === 'string' && x.length >= 2) {
    const m = /^(10|[2-9TJQKA])(.+)$/i.exec(x);
    if (!m) return null;
    rank = m[1];
    suit = m[2];
  } else return null;
  rank = rank === '10' ? 'T' : rank.toUpperCase();
  suit = SUIT_OF[suit[0]?.toLowerCase()] ?? null;
  return RANKS.includes(rank) && rank.length === 1 && suit ? { rank, suit } : null;
}

/** The 169-class name of two cards ('QQ', 'AKs', 'AKo'), or null. */
export function classOf(cards) {
  if (!Array.isArray(cards) || cards.length !== 2 || !cards[0] || !cards[1]) return null;
  const a = RANKS.indexOf(cards[0].rank);
  const b = RANKS.indexOf(cards[1].rank);
  if (a < 0 || b < 0) return null;
  if (a === b) return cards[0].suit === cards[1].suit ? null : `${RANKS[a]}${RANKS[b]}`;
  const hi = RANKS[Math.min(a, b)];
  const lo = RANKS[Math.max(a, b)];
  return `${hi}${lo}${cards[0].suit === cards[1].suit ? 's' : 'o'}`;
}

/** The seats still in the hand, in postflop acting order (first to act first). */
export function postflopOrder(seats, button) {
  return [...seats].sort(
    (x, y) => ((x - button - 1 + 1000) % 1000) - ((y - button - 1 + 1000) % 1000)
  );
}

/**
 * One hand -> { id, t, bb, hh, speed, dealt, board, seat: { [seat]: { uid, horse, ev, cards } }, start: { [seat]: chips },
 * straddled, decisions: [{ i, seat, street, action, pot, toCall, invested, stack, stacks, live, fullRaises, aggressor,
 * allIn (seats all in before it), put, aggressive, wagersThisStreet (aggressive actions of the street before it) }] }.
 */
export function walkHand(row) {
  const bb = Number(row?.bb);
  if (!(bb > 0) || !Array.isArray(row.acts) || !Array.isArray(row.seats0)) return null;
  const seat = {};
  for (const f of row.facts ?? []) {
    const cards = Array.isArray(f[4]) ? f[4].map(cardOf) : null;
    seat[f[0]] = {
      uid: String(f[1]),
      horse: f[2] === true,
      ev: f[3] === null || f[3] === undefined ? null : Number(f[3]),
      cards:
        f[2] === true &&
        cards &&
        cards.length === 2 &&
        cards.every(Boolean) &&
        classOf(cards) !== null
          ? cards
          : null,
    };
  }
  const stack = {};
  for (const r of row.seats0) stack[r[0]] = Number(r[1]) + Number(r[2] ?? 0);
  const total = {};
  const start = {};
  let street = 0;
  let sc = {};
  let cur = 0;
  let pot = 0;
  let fullRaises = 0;
  let lastRaise = 0;
  let aggressor = null;
  let wagers = 0;
  let straddled = false;
  const folded = new Set();
  const allIn = new Set();
  const decisions = [];
  const board = (row.board ?? []).map(cardOf);
  if (board.some((c) => !c)) return null;
  for (let i = 0; i < row.acts.length; i++) {
    const [s, action, rawAmount, stg, nodePot, dead, isFull] = row.acts[i];
    const amount = Number(rawAmount ?? 0);
    if (action === 'return') {
      total[s] = (total[s] ?? 0) - amount;
      pot -= amount;
      continue;
    }
    const st = STAGE[stg] ?? street;
    if (st !== street) {
      street = st;
      sc = {};
      cur = 0;
      aggressor = null;
      wagers = 0;
      lastRaise = 0;
    }
    if (!(s in stack)) return null;
    if (action === 'straddle') straddled = true;
    if (FORCED.has(action) || action === 'straddle') {
      const put = Math.min(amount, stack[s]);
      stack[s] -= put;
      total[s] = (total[s] ?? 0) + put;
      pot += put;
      if (
        !(dead === true || action === 'ante' || action === 'bb_ante' || action === 'dead_blind')
      ) {
        sc[s] = (sc[s] ?? 0) + put;
        cur = Math.max(cur, sc[s]);
        if (street === 0) lastRaise = Math.max(lastRaise, sc[s]);
      }
      continue;
    }
    const mine = sc[s] ?? 0;
    const toCall = Math.min(Math.max(cur - mine, 0), stack[s]);
    if (nodePot !== null && nodePot !== undefined && Math.abs(Number(nodePot) - pot) > 0.011)
      return null;
    const d = {
      i,
      seat: s,
      street,
      action,
      pot,
      toCall,
      invested: total[s] ?? 0,
      stack: stack[s],
      stacks: { ...stack },
      live: Object.keys(stack)
        .map(Number)
        .filter((x) => !folded.has(x)),
      fullRaises,
      aggressor,
      allIn: new Set(allIn),
      wagersThisStreet: wagers,
      put: 0,
      aggressive: false,
    };
    decisions.push(d);
    let put = 0;
    if (action === 'fold') folded.add(s);
    else if (action === 'check') put = 0;
    else if (action === 'call') put = toCall;
    else if (action === 'bet') put = Math.min(amount, stack[s]);
    else if (action === 'raise') put = Math.min(Math.max(amount - mine, 0), stack[s]);
    else if (action === 'all_in') put = stack[s];
    else return null;
    d.put = put;
    if (put > 0) {
      sc[s] = mine + put;
      stack[s] -= put;
      total[s] = (total[s] ?? 0) + put;
      pot += put;
      if (sc[s] > cur + 1e-9) {
        const by = sc[s] - cur;
        const full =
          action !== 'all_in'
            ? true
            : isFull === true || (isFull == null && by >= lastRaise - 1e-9);
        d.aggressive = true;
        d.fullRaise = full;
        cur = sc[s];
        aggressor = s;
        wagers += 1;
        if (full) {
          lastRaise = by;
          if (street === 0) fullRaises += 1;
        }
      }
      if (stack[s] <= 1e-9) allIn.add(s);
    }
  }
  for (const s of Object.keys(stack)) start[s] = stack[s] + (total[s] ?? 0);
  return {
    id: String(row.id),
    t: String(row.t),
    bb,
    button: Number(row.btn),
    hh: row.hh === true,
    speed: row.speed === 'lightning' ? 'lightning' : 'table',
    dealt: Number(row.dealt) || Object.keys(stack).length,
    board,
    seat,
    start,
    straddled,
    decisions,
  };
}

/** Every row of an ndjson or ndjson.gz file. */
export async function* rowsOf(file) {
  const input = file.endsWith('.gz')
    ? createReadStream(file).pipe(createGunzip())
    : createReadStream(file);
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const t = line.trim();
    if (t) yield JSON.parse(t);
  }
}

/** Mean and its standard error with clusters: [values], [cluster of each]. */
export function clusteredMean(values, clusters) {
  const n = values.length;
  if (n === 0) return { mean: null, se: null, n: 0, clusters: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const g = new Map();
  values.forEach((v, i) => g.set(clusters[i], (g.get(clusters[i]) ?? 0) + (v - mean)));
  const G = g.size;
  if (G < 2) return { mean, se: null, n, clusters: G };
  let ss = 0;
  for (const x of g.values()) ss += x * x;
  return { mean, se: Math.sqrt(((ss / (n * n)) * G) / (G - 1)), n, clusters: G };
}

export const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
