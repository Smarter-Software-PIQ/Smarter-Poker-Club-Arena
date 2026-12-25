/**
 * Option guard v2, pricing (read-only, pure). One implementation of the OFF-line estimate used by the option guard
 * (horse-option-guard.mjs), its replay layer and the weekly all-live-options report (horse-live-options-report.mjs).
 *
 * THE PRICING RULE (lane lead-18, Dec 10 turn-gap finding): an estimate of a line the live hand did not take is priced
 * on the actual board against THE OPPONENT'S OWN called-and-shown hands of the same street, line (bet, raise, call,
 * check) and size cell. Each shown hand is placed on this board at its board-relative strength (the share of random
 * same-size holdings it beat on its own board at that street) and the Horse's equity against holdings of that strength
 * on THIS board is counted exactly (river: one comparison; turn: every river card; flop and preflop: a fixed seeded
 * sample of run-outs). Bets and raises are never pooled, and a multiway spot is never priced as heads-up.
 * When he has fewer than PRIOR_N shown hands in the cell, the cell is filled up to PRIOR_N with an each-player-once
 * prior: the mean over the OTHER players of the same group (people, or Horses) of each player's own cell mean, every
 * player counted once, refused when fewer than PRIOR_MIN_PLAYERS players have the cell. Frequencies (fold to a bet,
 * bet when checked to) follow the same rule on counts.
 *
 * Line values, in big blinds, are the Horse's chips from the decision onward (what it gets back minus what it puts in
 * from here; chips already in the pot are sunk):
 *   fold                       0
 *   call   (facing C, pot P)   eq_bet x (P + C) - C              eq_bet: his own bet/raise cell
 *   check  (pot P)             closes the street: eq_check x P   (eq_check: his checking cell)
 *                              he acts after: (1 - f_bet) eq_check P + f_bet max(0, eq_bet (P + 2b) - b)
 *   bet / raise / all-in of A  f_fold P + (1 - f_fold) (eq_call (P + 2A - C) - A)     (A: chips the Horse adds)
 * No further betting after the line, no re-raise: every estimate says so in its `model` field.
 * Nothing here reads a database, a switch or a Horse decision; nothing here is read by one.
 * docs/ops/horse-option-guard-v2.md
 */

export const RANKS = '23456789TJQKA';
const SUIT_OF = { c: 0, d: 1, h: 2, s: 3, clubs: 0, diamonds: 1, hearts: 2, spades: 3 };
export const PRIOR_N = 10;
export const PRIOR_MIN_PLAYERS = 4;
export const STREETS = Object.freeze(['preflop', 'flop', 'turn', 'river']);
export const BOARD_SIZE = Object.freeze({ preflop: 0, flop: 3, turn: 4, river: 5 });

/** A card as 0..51 (rank * 4 + suit), -1 when it is not a card. Accepts 'As', '10h', '8hearts', {rank, suit}. */
export function cardOf(c) {
  let r;
  let s;
  if (c && typeof c === 'object') {
    r = String(c.rank ?? '');
    s = String(c.suit ?? '');
  } else {
    const t = String(c ?? '').trim();
    const m = /^(10|[2-9TJQKAtjqka])(clubs|diamonds|hearts|spades|[cdhsCDHS])$/.exec(t);
    if (!m) return -1;
    r = m[1];
    s = m[2];
  }
  r = r === '10' ? 'T' : r.toUpperCase();
  const ri = RANKS.indexOf(r);
  const si = SUIT_OF[s.length === 1 ? s.toLowerCase() : s.toLowerCase()];
  if (ri < 0 || si === undefined || r.length !== 1) return -1;
  return ri * 4 + si;
}
export const cardsOf = (list) =>
  Array.isArray(list) ? list.map(cardOf).filter((c) => c >= 0) : [];

const P13 = [28561, 2197, 169, 13, 1];
/** Five cards -> a number; higher is better. Category x 13^5 + kickers. The definition: eval5 below returns exactly
 * these values from two tables filled by this function (tests/unit/horseOptionGuardV2.test.ts compares them). */
export function eval5Reference(a, b, c, d, e) {
  const cs = [a, b, c, d, e];
  const cnt = new Array(13).fill(0);
  let mask = 0;
  const s0 = a & 3;
  let flush = true;
  for (const x of cs) {
    const r = x >> 2;
    cnt[r]++;
    mask |= 1 << r;
    if ((x & 3) !== s0) flush = false;
  }
  let straight = -1;
  let bits = 0;
  for (let m = mask; m; m &= m - 1) bits++;
  if (bits === 5) {
    if (mask === 0b1000000001111) straight = 3;
    else {
      const hi = 31 - Math.clz32(mask);
      if (hi >= 4 && mask === 0x1f << (hi - 4)) straight = hi;
    }
  }
  const base = 371293;
  if (straight >= 0 && flush) return 8 * base + straight;
  const groups = [];
  for (let r = 12; r >= 0; r--) if (cnt[r]) groups.push([cnt[r], r]);
  groups.sort((x, y) => y[0] - x[0] || y[1] - x[1]);
  let k = 0;
  for (let i = 0; i < groups.length; i++) k += groups[i][1] * P13[i];
  const g0 = groups[0][0];
  const g1 = groups.length > 1 ? groups[1][0] : 0;
  if (g0 === 4) return 7 * base + k;
  if (g0 === 3 && g1 === 2) return 6 * base + k;
  if (flush) {
    let kk = 0;
    const rs = cs.map((x) => x >> 2).sort((x, y) => y - x);
    for (let i = 0; i < 5; i++) kk += rs[i] * P13[i];
    return 5 * base + kk;
  }
  if (straight >= 0) return 4 * base + straight;
  if (g0 === 3) return 3 * base + k;
  if (g0 === 2 && g1 === 2) return 2 * base + k;
  if (g0 === 2) return 1 * base + k;
  return k;
}

/**
 * eval5Reference by table (the guard's pricing spent three quarters of its time in the reference: a first live run
 * did not finish). A hand that is not a flush is its five ranks in any order (13^5 entries); a flush is its rank mask
 * (8192 entries). Both tables are filled from eval5Reference on first use, so every value is the reference's value.
 */
let NOFLUSH = null;
let FLUSH = null;
function fillTables() {
  NOFLUSH = new Int32Array(371293);
  FLUSH = new Int32Array(8192);
  for (let a = 0; a < 13; a++)
    for (let b = 0; b < 13; b++)
      for (let c = 0; c < 13; c++)
        for (let d = 0; d < 13; d++)
          for (let e = 0; e < 13; e++) {
            // five of one rank is not a hand; suits 0,1,2,3,0 make a flush only then
            if (a === b && b === c && c === d && d === e) continue;
            // suits chosen so that no five are suited: the fifth card repeats suit 0 only beside a different suit
            NOFLUSH[a * 28561 + b * 2197 + c * 169 + d * 13 + e] = eval5Reference(
              a * 4,
              b * 4 + 1,
              c * 4 + 2,
              d * 4 + 3,
              e * 4
            );
          }
  for (let m = 0; m < 8192; m++) {
    const rs = [];
    for (let r = 0; r < 13; r++) if (m & (1 << r)) rs.push(r);
    if (rs.length === 5) FLUSH[m] = eval5Reference(rs[0] * 4, rs[1] * 4, rs[2] * 4, rs[3] * 4, rs[4] * 4);
  }
}
export function eval5(a, b, c, d, e) {
  if (NOFLUSH === null) fillTables();
  const s = a & 3;
  if ((b & 3) === s && (c & 3) === s && (d & 3) === s && (e & 3) === s)
    return FLUSH[(1 << (a >> 2)) | (1 << (b >> 2)) | (1 << (c >> 2)) | (1 << (d >> 2)) | (1 << (e >> 2))];
  return NOFLUSH[(a >> 2) * 28561 + (b >> 2) * 2197 + (c >> 2) * 169 + (d >> 2) * 13 + (e >> 2)];
}

/** Best hand: Hold'em (two hole cards: any five of seven) or Omaha (exactly two hole cards and three board cards). */
export function bestOf(hole, board) {
  let best = -1;
  if (board.length < 3) return -1;
  if (hole.length === 2) {
    const all = hole.concat(board);
    const n = all.length;
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++)
        for (let k = j + 1; k < n; k++)
          for (let l = k + 1; l < n; l++)
            for (let m = l + 1; m < n; m++) {
              const v = eval5(all[i], all[j], all[k], all[l], all[m]);
              if (v > best) best = v;
            }
    return best;
  }
  const nb = board.length;
  for (let i = 0; i < hole.length; i++)
    for (let j = i + 1; j < hole.length; j++)
      for (let a = 0; a < nb; a++)
        for (let b = a + 1; b < nb; b++)
          for (let c = b + 1; c < nb; c++) {
            const v = eval5(hole[i], hole[j], board[a], board[b], board[c]);
            if (v > best) best = v;
          }
  return best;
}

/** Deterministic generator (mulberry32) seeded from a string. */
export function rng(seedText) {
  let h = 2166136261;
  for (const ch of String(seedText)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let t = h >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function sample(rnd, pool, k) {
  const a = pool.slice();
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rnd() * (a.length - i));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}
const DECK = Array.from({ length: 52 }, (_, i) => i);
const restOf = (used) => {
  const u = new Set(used);
  return DECK.filter((c) => !u.has(c));
};

export const RUNOUTS = 40;
/** The Horse's equity against one holding on a board of 0..5 cards (exact on the turn and river, seeded sample before). */
export function equityVs(hc, opp, board, seedText = '') {
  if (board.length === 5) {
    const a = bestOf(hc, board);
    const b = bestOf(opp, board);
    return a > b ? 1 : a === b ? 0.5 : 0;
  }
  const rest = restOf(hc.concat(opp, board));
  if (board.length === 4) {
    let s = 0;
    for (const c of rest) {
      const bd = board.concat([c]);
      const a = bestOf(hc, bd);
      const b = bestOf(opp, bd);
      s += a > b ? 1 : a === b ? 0.5 : 0;
    }
    return s / rest.length;
  }
  const rnd = rng(`eq|${seedText}|${hc.join(',')}|${opp.join(',')}|${board.join(',')}`);
  const need = 5 - board.length;
  let s = 0;
  for (let i = 0; i < RUNOUTS; i++) {
    const bd = board.concat(sample(rnd, rest, need));
    const a = bestOf(hc, bd);
    const b = bestOf(opp, bd);
    s += a > b ? 1 : a === b ? 0.5 : 0;
  }
  return s / RUNOUTS;
}

/** A holding's strength on a board: its made hand from the flop on; before the flop, its equity against one random
 * holding over a fixed sample of boards. */
const _strength = new Map();
export function strengthOn(hole, board) {
  if (board.length >= 3) return bestOf(hole, board);
  const key = `${hole.join(',')}`;
  if (_strength.has(key)) return _strength.get(key);
  const rnd = rng(`pre|${key}`);
  const rest = restOf(hole);
  let s = 0;
  const N = 24;
  for (let i = 0; i < N; i++) {
    const draw = sample(rnd, rest, hole.length + 5);
    const opp = draw.slice(0, hole.length);
    const bd = draw.slice(hole.length);
    const a = bestOf(hole, bd);
    const b = bestOf(opp, bd);
    s += a > b ? 1 : a === b ? 0.5 : 0;
  }
  if (_strength.size > 50000) _strength.clear();
  _strength.set(key, s / N);
  return s / N;
}

/** Board-relative strength: the share of random same-size holdings this holding beats on this board (ties half). */
const _pct = new Map();
export function percentileOn(hole, board, k = 150) {
  const key = `${hole.join(',')}|${board.join(',')}`;
  if (_pct.has(key)) return _pct.get(key);
  const rnd = rng(`pct|${key}`);
  const rest = restOf(hole.concat(board));
  const me = strengthOn(hole, board);
  let sc = 0;
  for (let i = 0; i < k; i++) {
    const o = strengthOn(sample(rnd, rest, hole.length), board);
    sc += me > o ? 1 : me === o ? 0.5 : 0;
  }
  if (_pct.size > 50000) _pct.clear();
  _pct.set(key, sc / k);
  return sc / k;
}

/** M random holdings on THIS board: [percentile within the sample, the Horse's equity against it]. */
export function equityTable(hc, board, m = 120, seedText = '') {
  const rnd = rng(`tab|${seedText}|${hc.join(',')}|${board.join(',')}`);
  const rest = restOf(hc.concat(board));
  const hs = [];
  for (let i = 0; i < m; i++) hs.push(sample(rnd, rest, hc.length));
  const st = hs.map((h) => strengthOn(h, board));
  const order = [...hs.keys()].sort((x, y) => st[x] - st[y]);
  const rank = new Array(m).fill(0);
  for (let i = 0; i < m; ) {
    let j = i;
    while (j + 1 < m && st[order[j + 1]] === st[order[i]]) j++;
    for (let q = i; q <= j; q++) rank[order[q]] = (i + j) / 2 / Math.max(m - 1, 1);
    i = j + 1;
  }
  return hs.map((h, i) => [rank[i], equityVs(hc, h, board, seedText)]);
}
/** The Horse's equity against holdings of percentile p on this board (mean of the k nearest). */
export function equityAt(table, p, k = 8) {
  // the same k entries as a stable sort of the whole table by distance (ties kept in table order), found by a binary
  // search on a copy sorted by percentile (kept on the table): the bootstrap prices every cell entry many times
  let srt = equityAtIndex.get(table);
  if (!srt) {
    srt = table.map(([r, e], i) => [r, e, i]).sort((a, b) => a[0] - b[0] || a[2] - b[2]);
    equityAtIndex.set(table, srt);
  }
  const n = srt.length;
  if (n <= k) return equityAtSlow(table, p, k);
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (srt[mid][0] < p) lo = mid + 1;
    else hi = mid;
  }
  // collect the k nearest, then every entry tied with the k-th distance, then order as the stable sort would
  let a = lo - 1;
  let b = lo;
  const got = [];
  while (got.length < k && (a >= 0 || b < n)) {
    const da = a >= 0 ? p - srt[a][0] : Infinity;
    const db = b < n ? srt[b][0] - p : Infinity;
    if (da <= db) got.push(srt[a--]);
    else got.push(srt[b++]);
  }
  const dk = Math.max(...got.map((x) => Math.abs(x[0] - p)));
  while (a >= 0 && p - srt[a][0] <= dk) got.push(srt[a--]);
  while (b < n && srt[b][0] - p <= dk) got.push(srt[b++]);
  got.sort((x, y) => Math.abs(x[0] - p) - Math.abs(y[0] - p) || x[2] - y[2]);
  let sum = 0;
  for (let i = 0; i < k; i++) sum += got[i][1];
  return sum / k;
}
const equityAtIndex = new WeakMap();
/** The reference form of equityAt (a full stable sort); the fast form must return exactly what this returns. */
export function equityAtSlow(table, p, k = 8) {
  const near = table
    .map(([r, e]) => [Math.abs(r - p), e])
    .sort((a, b) => a[0] - b[0])
    .slice(0, k);
  return near.reduce((s, [, e]) => s + e, 0) / near.length;
}

/** Size bucket of a bet or raise: what it adds beyond the call, over the pot after the call. */
export function sizeBucket(f) {
  return f <= 0.36 ? '<=33' : f <= 0.58 ? '34-55' : f <= 0.83 ? '56-80' : f <= 1.05 ? '81-100' : '>pot';
}
export const BUCKET_MID = Object.freeze({
  '<=33': 0.3,
  '34-55': 0.5,
  '56-80': 0.68,
  '81-100': 0.95,
  '>pot': 1.4,
});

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
const DEAD = new Set(['ante', 'bomb_ante']);
const TO = new Set(['bet', 'raise', 'all_in', 'allin']);

/**
 * Walk a hand's actions ([seat, action, amount, stage, origin] in order, amounts as "to" amounts per street) with the
 * money state. Each entry: { i (index in the input), seat, act, street, origin, invBefore, potBefore, toCall, added,
 * aggressive (adds beyond the call), kind (bet | raise | call | check | fold | null), bucket (for bet/raise) }.
 */
export function walkHand(acts) {
  const inv = new Map();
  let stc = new Map();
  let street = null;
  const out = [];
  (acts ?? []).forEach((x, i) => {
    const [seat, ac0, amount, st, origin] = x;
    const ac = ac0 === 'allin' ? 'all_in' : String(ac0);
    if (ac.startsWith('rit')) return;
    if (st !== street && STREETS.includes(st)) {
      street = st;
      stc = new Map();
    }
    const amt = Number(amount) || 0;
    const top = Math.max(0, ...stc.values());
    const mine = stc.get(seat) ?? 0;
    const toCall = Math.max(0, top - mine);
    let pot = 0;
    for (const v of inv.values()) pot += v;
    const d = {
      i,
      seat,
      top,
      act: ac,
      street: st,
      origin,
      invBefore: inv.get(seat) ?? 0,
      potBefore: pot,
      toCall,
      added: 0,
      aggressive: false,
      kind: null,
      bucket: null,
      forced: FORCED.has(ac) || origin === 'forced',
    };
    if (ac === 'return') inv.set(seat, (inv.get(seat) ?? 0) - amt);
    else if (DEAD.has(ac)) inv.set(seat, (inv.get(seat) ?? 0) + amt);
    else if (FORCED.has(ac) || ac === 'call') {
      inv.set(seat, (inv.get(seat) ?? 0) + amt);
      stc.set(seat, mine + amt);
      d.added = amt;
      if (ac === 'call') d.kind = 'call';
    } else if (TO.has(ac)) {
      let add = amt - mine;
      if (add < 0) add = amt;
      d.added = add;
      inv.set(seat, (inv.get(seat) ?? 0) + add);
      stc.set(seat, Math.max(mine, mine + add));
      if (add > toCall + 1e-9) {
        d.aggressive = true;
        d.kind = toCall <= 1e-9 ? 'bet' : 'raise';
        d.bucket = sizeBucket((add - toCall) / Math.max(pot + toCall, 1e-9));
      } else d.kind = 'call';
    } else if (ac === 'check') d.kind = 'check';
    else if (ac === 'fold') d.kind = 'fold';
    out.push(d);
  });
  return out;
}

/**
 * The aggression a player faces at walked[j]: the last bet or raise on the street before him, as a line type
 * ('jam' = an all-in that raises, 'raise', 'bet') with its size bucket; null when nothing was bet on the street.
 * He folds to a jam and to a raise of the same size at very different rates (verify19, Dec 11: 23% vs 43% for one
 * player), so every response and every continuing range is kept per line type.
 */
export function facedLine(walked, j) {
  const e = walked[j];
  for (let k = j - 1; k >= 0; k--) {
    const d = walked[k];
    if (d.street !== e.street) break;
    if (d.aggressive) return { fac: d.act === 'all_in' ? 'jam' : d.kind, bucket: d.bucket, seat: d.seat };
  }
  return null;
}
/** Did this seat bet or raise earlier on the street before walked[j]? ('aggr': he bet and now faces a raise) */
export function roleAt(walked, j) {
  const e = walked[j];
  for (let k = j - 1; k >= 0; k--) {
    const d = walked[k];
    if (d.street !== e.street) break;
    if (d.seat === e.seat && d.aggressive) return 'aggr';
  }
  return 'open';
}

/** Seats still in the hand (not folded) just before entry j, among seats that acted or posted. */
export function liveSeatsBefore(walked, j) {
  const seen = new Set();
  const folded = new Set();
  for (let q = 0; q < j && q < walked.length; q++) {
    seen.add(walked[q].seat);
    if (walked[q].act === 'fold') folded.add(walked[q].seat);
  }
  return [...seen].filter((s) => !folded.has(s));
}

/**
 * Shown cells from one showdown hand: every player whose cards were shown contributes, per street, the percentile of
 * his holding on that street's board to each line he took: 'bet' / 'raise' (by size bucket, only when called by
 * someone on that street), 'call' (by the size bucket of the bet he called), 'check' (his first action on the street
 * was a check). Preflop lines use bucket 'any'.
 * hand: { id, cc (board), shown: { userId: cards }, pl: [{ s, u, h }], act }
 * add(u, isHorse, street, line, bucket, handId, pct)
 */
export function shownCellsOfHand(hand, add) {
  const board = cardsOf(hand.cc ?? []);
  if (board.length !== 5 || !pricedGame(hand.gv)) return;
  const seatOf = new Map((hand.pl ?? []).map((p) => [p.s, p]));
  const walked = walkHand(hand.act);
  const shown = hand.shown ?? {};
  for (const [j, d] of walked.entries()) {
    if (d.forced || !STREETS.includes(d.street)) continue;
    const p = seatOf.get(d.seat);
    if (!p || !p.u || !shown[p.u]) continue;
    const hole = cardsOf(shown[p.u]);
    if (hole.length < 2) continue;
    const bd = board.slice(0, BOARD_SIZE[d.street]);
    const pre = d.street === 'preflop';
    const firstOnStreet = !walked
      .slice(0, j)
      .some((e) => e.seat === d.seat && e.street === d.street && !e.forced);
    let line = null;
    let bucket = pre ? 'any' : d.bucket;
    if (d.kind === 'bet' || d.kind === 'raise') {
      let called = false;
      for (const e of walked.slice(j + 1)) {
        if (e.street !== d.street || e.act === 'return') break;
        if (e.kind === 'call') {
          called = true;
          break;
        }
        if (e.aggressive) break;
      }
      if (called) line = d.kind;
    } else if (d.kind === 'call' && d.toCall > 0) {
      line = 'call';
      if (!pre) {
        // the size of the bet he called: the last aggression on the street before him
        const ag = walked
          .slice(0, j)
          .reverse()
          .find((e) => e.street === d.street && e.aggressive);
        bucket = ag ? ag.bucket : null;
      }
    } else if (d.kind === 'check' && firstOnStreet) {
      line = 'check';
      bucket = 'any';
    }
    if (line && bucket) add(p.u, !!p.h, gameStreet(hand.gv, d.street), line, bucket, hand.id, percentileOn(hole, bd));
    // the range he CONTINUES with against a bet, raise or jam, kept apart by what he faced and by whether he had bet
    // first: a call of a raise after his own bet is a different range from a call of a bet (verify19, Dec 11)
    if ((d.kind === 'call' || d.kind === 'raise') && d.toCall > 0) {
      const fl = facedLine(walked, j);
      if (fl) {
        const cl = `cont:${roleAt(walked, j)}:${fl.fac}:${d.kind}`;
        add(p.u, !!p.h, gameStreet(hand.gv, d.street), cl, pre ? 'any' : fl.bucket, hand.id, percentileOn(hole, bd));
      }
    }
  }
}

/**
 * A player's record is kept per game: his river bets in Hold'em say nothing about his river bets in five-card Omaha.
 * The street part of every cell and frequency key is `<game>:<street>`.
 */
export const gameStreet = (gv, street) => `${String(gv ?? '?')}:${street}`;
/** Games this file can price: high-only Hold'em and Omaha. A hi-lo game (plo8) is refused, never priced as high-only. */
export const pricedGame = (gv) => /^(nlh|plo4|plo5|plo6)$/.test(String(gv ?? ''));

/** An empty shown-cell store; add(u, isHorse, game:street, line, bucket, hand id, percentile). */
export function newCellStore() {
  const cells = new Map(); // key u|game:street|line|bucket -> [{ id, p, t }] (t = when the hand was dealt, ms)
  const group = new Map(); // u -> isHorse
  const byCell = new Map(); // game:street|line|bucket -> Map(u -> entries)   (the same arrays as `cells`)
  const byLine = new Map(); // game:street|line -> Map(u -> [entries arrays])
  const add = (u, isHorse, st, line, b, id, p, t) => {
    group.set(u, isHorse);
    const k = `${u}|${st}|${line}|${b}`;
    if (!cells.has(k)) {
      const list = [];
      cells.set(k, list);
      const ck = `${st}|${line}|${b}`;
      if (!byCell.has(ck)) byCell.set(ck, new Map());
      byCell.get(ck).set(u, list);
      const lk = `${st}|${line}`;
      if (!byLine.has(lk)) byLine.set(lk, new Map());
      if (!byLine.get(lk).has(u)) byLine.get(lk).set(u, []);
      byLine.get(lk).get(u).push(list);
    }
    cells.get(k).push({ id, p, t });
  };
  return { cells, group, byCell, byLine, add };
}
/** Build the shown-cell store from showdown hands. */
export function buildCells(hands) {
  const store = newCellStore();
  for (const h of hands ?? []) {
    const t = Date.parse(h.ca ?? '');
    shownCellsOfHand(h, (...a) => store.add(...a, t));
  }
  return store;
}

/**
 * What a decision may read of a store: never the hand being priced, and with `before` set (forwardSources) only hands
 * dealt before that instant. A hand whose time is unknown is then not read.
 */
const readable = (store, excludeId) => (x) =>
  x.id !== excludeId && (store.before === undefined || x.t < store.before);

/**
 * The opponent's cell for a priced line, as equity weights: { own: [p...], prior: [[p...] per other player], source }.
 * Excludes the hand being priced. Widening order: his own exact cell; the prior from the exact cell; the prior from
 * the street and line at any size (named in source). Refused (null) when neither he nor the prior has the cell.
 */
export function cellFor(store, u, isHorse, street, line, bucket, excludeId) {
  const may = readable(store, excludeId);
  const exact = (who) => (store.cells.get(`${who}|${street}|${line}|${bucket}`) ?? []).filter(may);
  const own = exact(u).map((x) => x.p);
  // the players who have the cell at all (an index: the store was scanned whole for every priced line before)
  const priorOf = (index, key) => {
    const players = [];
    for (const [w, held] of index.get(key) ?? []) {
      if (w === u || store.group.get(w) !== isHorse) continue;
      const xs = [];
      for (const list of Array.isArray(held[0]) ? held : [held]) for (const x of list) if (may(x)) xs.push(x.p);
      if (xs.length) players.push(xs);
    }
    return players.length >= PRIOR_MIN_PLAYERS ? players : null;
  };
  if (own.length >= PRIOR_N) return { own, prior: null, source: `own cell n ${own.length}` };
  let prior = priorOf(store.byCell, `${street}|${line}|${bucket}`);
  let src = 'prior same cell';
  if (!prior) {
    prior = priorOf(store.byLine, `${street}|${line}`);
    src = 'prior same street and line';
  }
  if (!prior) return own.length >= 3 ? { own, prior: null, source: `own cell n ${own.length} (thin, no prior)` } : null;
  return { own, prior, source: `own ${own.length} + ${src} (${prior.length} players, each once)` };
}

/** Equity of the Horse's hand against a cell on this board: own mean filled up to PRIOR_N with the prior; and the
 * estimate's variance (the own part's resampling variance). */
export function cellEquity(table, cell) {
  const eqs = cell.own.map((p) => equityAt(table, p));
  const n = eqs.length;
  const own = n ? eqs.reduce((s, x) => s + x, 0) / n : 0;
  let eq = own;
  let w = 1;
  if (cell.prior && n < PRIOR_N) {
    const per = cell.prior.map((xs) => xs.reduce((s, p) => s + equityAt(table, p), 0) / xs.length);
    const pr = per.reduce((s, x) => s + x, 0) / per.length;
    w = n / PRIOR_N;
    eq = w * own + (1 - w) * pr;
  }
  const v = n > 1 ? eqs.reduce((s, x) => s + (x - own) ** 2, 0) / (n - 1) / n : 0;
  return { eq, var: w * w * v, n };
}

/**
 * Per-player response counts from hands (the same walk as the cells): rows [u, isHorse, street, situation, bucket,
 * response, n]. Situations: facing_bet / facing_raise (he already bet or raised on the street; preflop: any raise
 * above the big blind), checked_to (after the flop, nothing to call). Bucket: what he faces over the pot before it.
 */
export function frequencyRowsOfHands(hands) {
  const n = new Map();
  for (const h of hands ?? []) {
    if (!pricedGame(h.gv)) continue;
    const bb = Number(h.bb) || 0;
    const seatOf = new Map((h.pl ?? []).map((p) => [p.s, p]));
    const walked = walkHand(h.act);
    const aggr = new Set();
    for (const [j, d] of walked.entries()) {
      if (d.forced || !d.kind || !STREETS.includes(d.street)) continue;
      const p = seatOf.get(d.seat);
      const mine = `${d.seat}|${d.street}`;
      if (p && p.u) {
        let sit = null;
        let bucket = 'any';
        if (d.street === 'preflop') {
          if (d.toCall > 1e-9 && d.top > bb * 1.0001) sit = 'facing_raise';
        } else if (d.toCall > 1e-9) {
          sit = aggr.has(mine) ? 'facing_raise' : 'facing_bet';
          bucket = sizeBucket(d.toCall / Math.max(d.potBefore - d.toCall, 1e-9));
        } else sit = 'checked_to';
        if (sit) {
          const resp = d.aggressive ? (d.toCall > 1e-9 ? 'raise' : 'bet') : d.kind;
          const k = `${p.u}\u0000${p.h ? 1 : 0}\u0000${gameStreet(h.gv, d.street)}\u0000${sit}\u0000${bucket}\u0000${resp}`;
          n.set(k, (n.get(k) ?? 0) + 1);
          // the same response counted again under the line type he faced (jam / raise / bet), bucketed by that line's
          // own size: the fold rate to a jam is not the fold rate to a raise of the same share of the pot
          const fl = sit === 'checked_to' ? null : facedLine(walked, j);
          if (fl) {
            const fb = d.street === 'preflop' ? 'any' : fl.bucket ?? 'any';
            const k2 = `${p.u}\u0000${p.h ? 1 : 0}\u0000${gameStreet(h.gv, d.street)}\u0000${sit}/${fl.fac}\u0000${fb}\u0000${resp}`;
            n.set(k2, (n.get(k2) ?? 0) + 1);
          }
        }
      }
      if (d.aggressive) aggr.add(mine);
    }
  }
  return [...n.entries()].map(([k, v]) => {
    const [u, horse, st, sit, b, r] = k.split('\u0000');
    return [u, horse === '1', st, sit, b, r, v];
  });
}

/**
 * Frequencies from the per-player count rows (frequencyRowsOfHands): rows [u, isHorse, street, situation, bucket,
 * response, n]. situation: facing_bet | facing_raise | checked_to; response: fold | call | raise | check | bet.
 */
export function buildFrequencies(rows) {
  const by = new Map(); // u|game:street|situation|bucket -> {resp: n}
  const group = new Map();
  const bySit = new Map(); // game:street|situation|bucket -> Map(u -> the same {resp: n})
  for (const [u, horse, st, sit, b, resp, n] of rows ?? []) {
    group.set(u, !!horse);
    for (const bk of [b, '*']) {
      const key = `${u}|${st}|${sit}|${bk}`;
      if (!by.has(key)) {
        const o = {};
        by.set(key, o);
        const sk = `${st}|${sit}|${bk}`;
        if (!bySit.has(sk)) bySit.set(sk, new Map());
        bySit.get(sk).set(u, o);
      }
      const o = by.get(key);
      o[resp] = (o[resp] ?? 0) + Number(n);
    }
  }
  return { by, group, bySit };
}
/** The share of `responses` in a situation for u, filled up to PRIOR_N with the each-player-once prior. */
export function frequencyFor(freq, u, isHorse, street, situation, bucket, responses) {
  const share = (o) => {
    const tot = Object.values(o).reduce((s, x) => s + x, 0);
    const hit = responses.reduce((s, r) => s + (o[r] ?? 0), 0);
    return [hit, tot];
  };
  const pick = (key) => freq.by.get(key) ?? {};
  for (const b of [bucket, '*']) {
    const [hit, tot] = share(pick(`${u}|${street}|${situation}|${b}`));
    const per = [];
    for (const [w, o] of freq.bySit.get(`${street}|${situation}|${b}`) ?? []) {
      if (w === u || freq.group.get(w) !== isHorse) continue;
      const [h2, t2] = share(o);
      if (t2 > 0) per.push(h2 / t2);
    }
    const prior = per.length >= PRIOR_MIN_PLAYERS ? per.reduce((s, x) => s + x, 0) / per.length : null;
    if (tot >= PRIOR_N) return { f: hit / tot, n: tot, source: `own ${tot}${b === '*' ? ' any size' : ''}` };
    if (prior !== null)
      return {
        f: (hit + (PRIOR_N - tot) * prior) / PRIOR_N,
        n: tot,
        source: `own ${tot} + prior (${per.length} players, each once)${b === '*' ? ' any size' : ''}`,
      };
  }
  return null;
}

/**
 * The value of one line from the decision on, in chips (divide by the big blind outside). ctx:
 *  { gv (game), line, P (pot before the decision, chips), C (to call), A (chips the Horse adds for bet/raise/all_in),
 *    closes (the Horse's check ends the street), eqTable, opp: { u, isHorse }, street, betBucket (the bet faced),
 *    store, freq, handId }
 * -> { value, var, model, source } or { value: null, why }.
 */
export function lineValue(ctx) {
  const { line, P, C, A, opp, store, freq, handId } = ctx;
  if (line === 'fold') return { value: 0, var: 0, model: 'fold: 0 from here', source: '-' };
  if (!pricedGame(ctx.gv)) return { value: null, why: 'hi-lo or unknown game: OFF line not priced' };
  if (!ctx.eqTable) return { value: null, why: 'no Horse cards or board' };
  if (!opp || !opp.u) return { value: null, why: 'no single opponent (multiway or unknown)' };
  const pre = ctx.street === 'preflop';
  // his record in THIS game
  const street = gameStreet(ctx.gv, ctx.street);
  if (line === 'call') {
    const cell = cellFor(store, opp.u, opp.isHorse, street, ctx.betLine ?? 'bet', pre ? 'any' : ctx.betBucket, handId);
    if (!cell) return { value: null, why: `no shown range for his ${ctx.betLine ?? 'bet'} ${ctx.betBucket ?? ''}` };
    const e = cellEquity(ctx.eqTable, cell);
    return {
      value: e.eq * (P + C) - C,
      var: e.var * (P + C) ** 2,
      model: 'call, no further betting',
      source: cell.source,
    };
  }
  if (line === 'check') {
    const cc = cellFor(store, opp.u, opp.isHorse, street, 'check', 'any', handId);
    if (!cc) return { value: null, why: 'no shown checking range' };
    const ec = cellEquity(ctx.eqTable, cc);
    if (ctx.closes)
      return { value: ec.eq * P, var: ec.var * P * P, model: 'check through, no further betting', source: cc.source };
    const fb = frequencyFor(freq, opp.u, opp.isHorse, street, 'checked_to', '*', ['bet', 'raise', 'all_in']);
    if (!fb) return { value: null, why: 'no bet-when-checked-to record' };
    const bucket = typicalBucket(store, opp.u, street) ?? '56-80';
    const b = BUCKET_MID[bucket] * P;
    const cb = cellFor(store, opp.u, opp.isHorse, street, 'bet', pre ? 'any' : bucket, handId);
    const eb = cb ? cellEquity(ctx.eqTable, cb) : { eq: 0, var: 0 };
    const vb = Math.max(0, eb.eq * (P + 2 * b) - b);
    return {
      value: (1 - fb.f) * ec.eq * P + fb.f * vb,
      var: ((1 - fb.f) * P) ** 2 * ec.var + (fb.f * (P + 2 * b)) ** 2 * eb.var,
      model: `check, he bets ${Math.round(100 * fb.f)}% (${bucket}), the Horse then calls only when it pays; no further betting`,
      source: `${cc.source}; bet ${fb.source}`,
    };
  }
  if (line === 'bet' || line === 'raise' || line === 'all_in') {
    const add = Number(A);
    if (!(add > 0)) return { value: null, why: 'size of the line unknown' };
    // what he faces: a jam, a raise (he or someone bet first) or a bet; his role: he had bet first on the street
    const fac = line === 'all_in' ? 'jam' : C > 0 ? 'raise' : 'bet';
    const role = C > 0 && ctx.betLine ? 'aggr' : 'open';
    const f = (add - C) / Math.max(P + C, 1e-9);
    const bucket = pre ? 'any' : sizeBucket(f);
    const sit = `${C > 0 ? 'facing_raise' : 'facing_bet'}/${fac}`;
    // his measured responses to THIS line type at this size: fold, call, re-raise (a re-shove over a jam is a call:
    // the Horse is all in and cannot act again)
    const fb = pre ? '*' : bucket;
    const ff = frequencyFor(freq, opp.u, opp.isHorse, street, sit, fb, ['fold']);
    if (!ff) return { value: null, why: `no fold-to-${fac} record` };
    const fr = fac === 'jam' ? { f: 0 } : frequencyFor(freq, opp.u, opp.isHorse, street, sit, fb, ['raise', 'bet', 'all_in']);
    const pf = ff.f;
    const pr = Math.min(fr?.f ?? 0, 1 - pf);
    const pc = Math.max(0, 1 - pf - pr);
    // his continuing range conditioned on the line he faced and on his role (never his calls of other people's bets)
    const cc = cellFor(store, opp.u, opp.isHorse, street, `cont:${role}:${fac}:call`, pre ? 'any' : bucket, handId);
    if (!cc) return { value: null, why: `no shown range continuing against a ${fac} (${role})` };
    const ec = cellEquity(ctx.eqTable, cc);
    const X = P + 2 * add - C; // the pot once he calls
    const callV = ec.eq * X - add;
    let rrV = 0;
    let rrVar = 0;
    let rrNote = '';
    if (pr > 0) {
      // he re-raises the pot (X more for the Horse to call); the Horse calls only when it pays, else gives up its add
      const cr =
        cellFor(store, opp.u, opp.isHorse, street, `cont:${role}:${fac}:raise`, pre ? 'any' : bucket, handId) ??
        cellFor(store, opp.u, opp.isHorse, street, 'raise', pre ? 'any' : '>pot', handId);
      if (!cr) return { value: null, why: `no shown re-raising range against a ${fac}` };
      const er = cellEquity(ctx.eqTable, cr);
      const callRR = er.eq * 3 * X - (add + X);
      rrV = Math.max(-add, callRR);
      rrVar = callRR > -add ? (3 * X) ** 2 * er.var : 0;
      rrNote = `, re-raises ${Math.round(100 * pr)}% (pot; the Horse continues only when it pays)`;
    }
    return {
      value: pf * P + pc * callV + pr * rrV,
      var: (pc * X) ** 2 * ec.var + pr * pr * rrVar,
      model: `${line} ${bucket} as a ${fac}: he folds ${Math.round(100 * pf)}%${rrNote}, else calls with his range continuing against a ${fac}; no further betting`,
      source: `fold ${ff.source}; continue ${cc.source}`,
    };
  }
  return { value: null, why: `line ${line} not priced` };
}

/** His most frequent bet size on a street among his shown bets (null when none). */
export function typicalBucket(store, u, street) {
  const n = {};
  const may = readable(store, null);
  for (const [k, v] of store.cells) {
    const [w, s, l, b] = k.split('|');
    if (w !== u || s !== street || l !== 'bet') continue;
    const m = v.filter(may).length;
    if (m) n[b] = (n[b] ?? 0) + m;
  }
  const best = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}
