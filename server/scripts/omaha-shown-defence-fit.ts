/**
 * Fits the table of the shown-strength facing-bet defence (server/src/engine/HorseOmahaShownDefence.data.ts; option
 * omahaFacingBetDefenceIsShownStrengthPriced, default OFF). PLO4 and PLO5 cash, one board.
 *
 *  cells   PEOPLE's shown turn and river wagers by street, line and bet size: the STRENGTH HISTOGRAM of the hand shown
 *          (strength = the share of holdings of his own size that beat it on that street's board, 0 = the nuts; the
 *          bins of HorseOmahaMeasuredBettorRange, the scale of the engine's exact counts), EACH PLAYER COUNTED ONCE
 *          (HorseOmahaDefendPrior.omahaDefendCappedWeights: nobody above 30% of a cell; his own raw histogram, no
 *          shrinkage), with the delete-one-player jackknife covariance of the histogram, the spread of the players'
 *          own histograms BETWEEN players (their sampling noise removed), and the part of it shown
 *          with less than a straight at showdown (the lifetime HUD's unit, for the bettor's own record).
 *          Lines: first bet / fires again / a bet after his own earlier check-raise in the hand (crbet) / raise /
 *          check-raise. Cells are tallied on wagers made heads-up; `anyraise|all` pools every field. A refused cell
 *          (fewer than 5 players, fewer than 20 shown, or the cap unsatisfiable) is not written and is listed.
 *  record  people's lifetime shown record in the lifetime HUD's unit, per street and kind, each player once.
 *
 * The straddle rows (the measured distribution of a straddling hand's position inside the band) are NOT fitted
 * here: they are measured by a replay of the built code and written by --straddle <rows.json> (see the lane's
 * defend-v2/src/straddle.py), so one run with --straddle regenerates the whole file.
 *
 * Run from server/:
 *   npx tsx scripts/omaha-shown-defence-fit.ts <out.data.ts> --raw <dir>[,<dir>] --until <ISO time> [--straddle f]
 * No identity is written.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Card } from '../src/types.js';
import { scoreOmahaHi, scoreOmahaHiPartial } from '../src/engine/HorseEval.js';
import { omahaBetSizeBucket, omahaEvHandCounts } from '../src/engine/HorseOmahaFacingBetEv.js';
import {
  omahaDefendCappedWeights,
  omahaDefendSizeOf,
} from '../src/engine/HorseOmahaDefendPrior.js';
import {
  OMAHA_MEASURED_BINS,
  omahaMeasuredBinOf,
} from '../src/engine/HorseOmahaMeasuredBettorRange.js';
import {
  OMAHA_SHOWN_DEFENCE_MIN_PLAYERS,
  OMAHA_SHOWN_DEFENCE_MIN_SHOWN,
  OMAHA_SHOWN_DEFENCE_TOP_WEIGHT,
} from '../src/engine/HorseOmahaShownDefence.js';
import {
  applyHudHandToProfiles,
  emptyHudProfile,
  handRecordFromRow,
  type OpponentHudProfile,
} from '../src/engine/opponentHud/OpponentHudProfile.js';

const argv = process.argv.slice(2);
const out = argv[0]!;
const opt = (n: string): string | undefined => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const arg = (n: string): string => {
  const v = opt(n);
  if (!v) throw new Error(`--${n} is required`);
  return v;
};
const until = Date.parse(arg('until'));
if (!Number.isFinite(until)) throw new Error('--until is not a time');
const B = OMAHA_MEASURED_BINS;

const SUITS: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const SUIT_NAMES = ['hearts', 'spades', 'diamonds', 'clubs'];
const cardOf = (x: unknown): Card | null => {
  if (x && typeof x === 'object') return x as Card;
  const m = /^(10|[2-9TJQKA])([cdhs])$/i.exec(String(x).trim());
  if (!m) {
    const s = String(x);
    return SUIT_NAMES.includes(s.slice(1)) ? ({ rank: s[0], suit: s.slice(1) } as Card) : null;
  }
  const r = m[1]!.toUpperCase();
  return { rank: r === '10' ? 'T' : r, suit: SUITS[m[2]!.toLowerCase()] } as Card;
};
const DECK: Card[] = [];
for (const r of '23456789TJQKA')
  for (const s of SUIT_NAMES) DECK.push({ rank: r, suit: s } as Card);
const ck = (c: Card): string => `${c.rank}${c.suit}`;
let seed = 13579;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x80000000;
};
/** The share of holdings (his own card count, his cards removed) that BEAT this holding on this board. River: the
 *  engine's exact count. Turn: 6000 seeded draws on the four-card board. */
function beatShare(hole: Card[], board: Card[]): number | null {
  if (board.length === 5) {
    const c = omahaEvHandCounts(hole, board, [], 0.3);
    return c ? Math.max(0, 1 - c.all.win - c.all.tie) : null;
  }
  const seen = new Set([...hole, ...board].map(ck));
  const rest = DECK.filter((c) => !seen.has(ck(c)));
  const me = scoreOmahaHiPartial(hole, board);
  let beat = 0;
  const N = 6000;
  const n = hole.length;
  for (let t = 0; t < N; t++) {
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(rnd() * (rest.length - i));
      const x = rest[i]!;
      rest[i] = rest[j]!;
      rest[j] = x;
    }
    if (scoreOmahaHiPartial(rest.slice(0, n), board) > me) beat++;
  }
  return beat / N;
}

type Act = {
  seat: number;
  stage: string;
  action: string;
  amount: number | null;
  origin: string | null;
  dead: boolean | null;
  pot: number | null;
};
type Row = {
  id: string;
  created_at: string;
  gv: string;
  cc: unknown[] | null;
  community_cards2: unknown[] | null;
  bomb_pot: unknown;
  tournament_id: unknown;
  pl: { seat: number; userId: string; isHorse: boolean }[];
  ba: Act[];
  showdown_reveal: Record<string, unknown[]> | null;
};

/** key -> person -> [n, bins..., nonStrong bins...] (in memory only) */
const tally = new Map<string, Map<string, number[]>>();
const add = (key: string, uid: string, bin: number, nonStrong: boolean): void => {
  let cell = tally.get(key);
  if (!cell) tally.set(key, (cell = new Map()));
  const c = cell.get(uid) ?? new Array<number>(1 + 2 * B).fill(0);
  c[0]!++;
  c[1 + bin]!++;
  if (nonStrong) c[1 + B + bin]!++;
  cell.set(uid, c);
};

const rows: Row[] = [];
const ids = new Set<string>();
const people = new Set<string>();
for (const dir of arg('raw').split(','))
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.jsonl.gz'))
    .sort())
    for (const l of gunzipSync(readFileSync(`${dir}/${f}`))
      .toString('utf8')
      .split('\n')) {
      if (!l.trim()) continue;
      let r = JSON.parse(l);
      if (r.row_to_json) r = r.row_to_json;
      if (ids.has(r.id) || !(Date.parse(r.created_at) < until)) continue;
      ids.add(r.id);
      rows.push(r as Row);
    }
rows.sort((a, b) =>
  a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1
);

let hands = 0;
let shownWagers = 0;
for (const h of rows) {
  if (h.gv !== 'plo4' && h.gv !== 'plo5') continue;
  if (h.bomb_pot != null || h.tournament_id != null) continue;
  if (Array.isArray(h.community_cards2) && h.community_cards2.length) continue;
  hands++;
  const board = (h.cc ?? []).map(cardOf).filter((c): c is Card => c !== null);
  const P = new Map((h.pl ?? []).map((p) => [p.seat, p]));
  for (const p of h.pl ?? []) if (p.isHorse === false) people.add(p.userId);
  const shown = h.showdown_reveal ?? {};
  const folded = new Set<number>();
  let st = '';
  let sc = new Map<number, number>();
  let checkedHere = new Set<number>();
  const aggrOn: Record<string, Set<number>> = {
    flop: new Set(),
    turn: new Set(),
    river: new Set(),
  };
  /** seats that check-raised on an earlier postflop street of this hand */
  const checkRaised = new Set<number>();
  const crNow = new Set<number>();
  const pending: { seat: number; street: 'turn' | 'river'; keys: string[] }[] = [];
  for (const a of h.ba ?? []) {
    if (a.stage !== st && ['preflop', 'flop', 'turn', 'river'].includes(a.stage)) {
      st = a.stage;
      sc = new Map();
      checkedHere = new Set();
      for (const s of crNow) checkRaised.add(s);
      crNow.clear();
    }
    const amt = Number(a.amount) || 0;
    if (['sb', 'bb', 'post'].includes(a.action) && !a.dead) {
      sc.set(a.seat, (sc.get(a.seat) ?? 0) + amt);
      continue;
    }
    if (!['fold', 'check', 'call', 'bet', 'raise', 'all_in'].includes(a.action)) continue;
    const mine = sc.get(a.seat) ?? 0;
    const cur = Math.max(0, ...sc.values());
    const toCall = cur - mine;
    const pot = Number(a.pot);
    const active = (h.pl ?? []).filter((p) => !folded.has(p.seat)).length;
    let act = a.action;
    let to = mine;
    if (act === 'all_in') {
      to = amt;
      act = cur === 0 && st !== 'preflop' ? 'bet' : to > cur + 1e-9 ? 'raise' : 'call';
    } else if (act === 'raise' || act === 'bet') to = amt;
    else if (act === 'call') to = mine + amt;
    const late = st === 'turn' || st === 'river';
    const p = P.get(a.seat);
    // A PERSON acted: the seat's profile is not a Horse AND the action did not come from a Horse policy
    const person = !!p && p.isHorse === false && a.origin !== 'horse_policy';
    if (late && person && (act === 'bet' || act === 'raise') && Number.isFinite(pot) && pot > 0) {
      const street = st as 'turn' | 'river';
      const isRaise = act === 'raise';
      const frac = isRaise ? (to - cur) / (pot + toCall) : (to - mine) / pot;
      if (Number.isFinite(frac) && frac > 0) {
        const prev = st === 'river' ? 'turn' : 'flop';
        const keys: string[] = [];
        if (isRaise) {
          const line = checkedHere.has(a.seat) ? 'checkraise' : 'raise';
          if (active === 2) keys.push(`${street}|${line}|hu`, `${street}|anyraise|hu`);
          keys.push(`${street}|anyraise|all`);
        } else if (active === 2) {
          const size = omahaDefendSizeOf(frac);
          if (checkRaised.has(a.seat)) keys.push(`${street}|crbet|${size}`, `${street}|crbet|all`);
          else {
            const line = aggrOn[prev]!.has(a.seat) ? 'again' : 'first';
            keys.push(
              `${street}|${line}|${size}`,
              `${street}|${line}|all`,
              `${street}|anybet|${size}`,
              `${street}|anybet|all`
            );
          }
        }
        void omahaBetSizeBucket;
        if (keys.length) pending.push({ seat: a.seat, street, keys });
      }
    }
    if (st === 'flop' || st === 'turn' || st === 'river') {
      if (act === 'bet' || act === 'raise') aggrOn[st]!.add(a.seat);
      if (act === 'raise' && checkedHere.has(a.seat)) crNow.add(a.seat);
    }
    if (act === 'check') checkedHere.add(a.seat);
    if (act === 'fold') folded.add(a.seat);
    sc.set(a.seat, Math.max(mine, to));
  }
  const bs = new Map<string, number | null>();
  for (const b of pending) {
    const p = P.get(b.seat);
    const cards = p ? (shown[p.userId] ?? []).map(cardOf).filter((c): c is Card => c !== null) : [];
    if (!p || p.isHorse !== false || cards.length !== (h.gv === 'plo4' ? 4 : 5)) continue;
    const need = b.street === 'turn' ? 4 : 5;
    if (board.length < need) continue;
    const key = `${b.seat}:${b.street}`;
    if (!bs.has(key)) bs.set(key, beatShare(cards, board.slice(0, need)));
    const s = bs.get(key);
    if (s === null || s === undefined) continue;
    shownWagers++;
    // the lifetime HUD's unit: strong = a straight or better at showdown
    const nonStrong = board.length === 5 ? scoreOmahaHi(cards, board) < 5 * 0x100000 : true;
    for (const key2 of b.keys) add(key2, p.userId, omahaMeasuredBinOf(s), nonStrong);
  }
}

const round = (x: number, d = 4): number => Math.round(x * 10 ** d) / 10 ** d;
/** the each-player-once histogram (2B numbers: all bins, then the non-strong part) of a set of players */
function histOf(players: number[][]): { hist: number[]; topWeight: number } | null {
  const w = omahaDefendCappedWeights(players.map((p) => p[0]!));
  if (!w) return null;
  const sum = w.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  const hist = new Array<number>(2 * B).fill(0);
  for (let i = 0; i < players.length; i++)
    for (let j = 0; j < 2 * B; j++)
      hist[j]! += (w[i]! * players[i]![1 + j]!) / players[i]![0]! / sum;
  return { hist, topWeight: Math.max(...w) / sum };
}
const cells: Record<string, unknown> = {};
const refused: string[] = [];
for (const key of [...tally.keys()].sort()) {
  const players = [...tally.get(key)!.values()].filter((c) => c[0]! > 0);
  const shown = players.reduce((a, c) => a + c[0]!, 0);
  const full =
    players.length >= OMAHA_SHOWN_DEFENCE_MIN_PLAYERS && shown >= OMAHA_SHOWN_DEFENCE_MIN_SHOWN
      ? histOf(players)
      : null;
  let ok = !!full && full.topWeight <= OMAHA_SHOWN_DEFENCE_TOP_WEIGHT + 1e-9;
  const loo: number[][] = [];
  if (ok)
    for (let i = 0; i < players.length; i++) {
      const rest = histOf(players.filter((_, x) => x !== i));
      if (!rest) {
        ok = false;
        break;
      }
      loo.push(rest.hist.slice(0, B));
    }
  if (!ok || !full) {
    refused.push(`${key} (${players.length} players, ${shown} shown)`);
    continue;
  }
  const m = loo.length;
  const mean = Array.from({ length: B }, (_, j) => loo.reduce((a, r) => a + r[j]!, 0) / m);
  // jackknife covariance of the histogram over players, upper triangle by rows
  const cov: number[] = [];
  for (let i = 0; i < B; i++)
    for (let j = i; j < B; j++)
      cov.push(
        round(
          ((m - 1) / m) * loo.reduce((a, r) => a + (r[i]! - mean[i]!) * (r[j]! - mean[j]!), 0),
          7
        )
      );
  // THE SPREAD BETWEEN PLAYERS: the weighted covariance of the players' own histograms, less the part that is only
  // the sampling noise of a player's few shown wagers (multinomial at the cell's histogram, over his n). What is left
  // is how far one bettor's true histogram lies from people's; it can be negative in a direction (noise larger than
  // the spread seen), which the engine reads as no spread in that direction.
  const w = omahaDefendCappedWeights(players.map((p) => p[0]!))!;
  const wsum = w.reduce((a, b) => a + b, 0);
  const W = w.map((x) => x / wsum);
  const h = full.hist.slice(0, B);
  const unbias = 1 - W.reduce((a, x) => a + x * x, 0);
  const noise = players.reduce((a, p, i) => a + W[i]! / p[0]!, 0);
  const spread: number[] = [];
  for (let i = 0; i < B; i++)
    for (let j = i; j < B; j++) {
      let s = 0;
      for (let x = 0; x < players.length; x++)
        s +=
          W[x]! *
          (players[x]![1 + i]! / players[x]![0]! - h[i]!) *
          (players[x]![1 + j]! / players[x]![0]! - h[j]!);
      const obs = unbias > 0 ? s / unbias : 0;
      spread.push(round(obs - noise * ((i === j ? h[i]! : 0) - h[i]! * h[j]!), 7));
    }
  cells[key] = {
    players: players.length,
    shown,
    topWeight: round(full.topWeight),
    hist: full.hist.slice(0, B).map((x) => round(x, 5)),
    weak: full.hist.slice(B).map((x) => round(x, 5)),
    cov,
    spread,
  };
}

// record: people's lifetime shown record in the lifetime HUD's unit, as the engine's own profile builder counts it
const profiles = new Map<string, OpponentHudProfile>();
for (const h of rows) {
  const rec = handRecordFromRow(h);
  if (typeof rec === 'string') continue;
  applyHudHandToProfiles(rec, (user) => {
    const k = `${rec.family}|${user}`;
    let p = profiles.get(k);
    if (!p) profiles.set(k, (p = emptyHudProfile(user, rec.family)));
    return p;
  });
}
const record: Record<string, Record<string, number>> = {};
for (const street of ['turn', 'river'] as const)
  for (const kind of ['bet', 'raise'] as const) {
    const per = new Map<string, number[]>();
    for (const p of profiles.values()) {
      if (!people.has(p.user)) continue;
      let n = 0;
      let strong = 0;
      for (const ln of kind === 'bet' ? ['stab', 'lead'] : ['raise'])
        for (const z of ['sm', 'bg']) {
          const c = p.life[`vs.${street[0]}.${ln}.${z}`];
          if (c) {
            n += c[0];
            strong += Math.min(c[0], c[1]);
          }
        }
      if (!(n > 0)) continue;
      const c = per.get(p.user) ?? [0, 0];
      c[0]! += n;
      c[1]! += n - strong;
      per.set(p.user, c);
    }
    const pl = [...per.values()].filter((c) => c[0]! > 0);
    const share = (set: number[][]): number | null => {
      const w = omahaDefendCappedWeights(set.map((c) => c[0]!));
      if (!w) return null;
      const sum = w.reduce((a, b) => a + b, 0);
      return set.reduce((a, c, i) => a + (w[i]! * c[1]!) / c[0]!, 0) / sum;
    };
    const full = pl.length >= OMAHA_SHOWN_DEFENCE_MIN_PLAYERS ? share(pl) : null;
    const loo = pl.map((_, i) => share(pl.filter((_, x) => x !== i)));
    if (full === null || loo.some((x) => x === null)) {
      refused.push(`record ${street}|${kind} (${per.size} players)`);
      continue;
    }
    const m = loo.length;
    const mu = (loo as number[]).reduce((a, b) => a + b, 0) / m;
    record[`${street}|${kind}`] = {
      players: m,
      shown: pl.reduce((a, c) => a + c[0]!, 0),
      nonValue: round(full),
      se: round(
        Math.sqrt(((m - 1) / m) * (loo as number[]).reduce((a, x) => a + (x - mu) ** 2, 0))
      ),
    };
  }

const sf = opt('straddle');
const straddle: unknown =
  sf && existsSync(sf) ? JSON.parse(readFileSync(sf, 'utf8')) : { rows: {}, n: {} };
const body = {
  until: new Date(until).toISOString(),
  hands,
  people: people.size,
  shownWagers,
  cells,
  record,
  straddle,
  refused,
};
writeFileSync(
  out,
  `/**\n * GENERATED by server/scripts/omaha-shown-defence-fit.ts (do not edit by hand): the table of the shown-strength\n * facing-bet defence (HorseOmahaShownDefence.ts; option omahaFacingBetDefenceIsShownStrengthPriced, default OFF).\n * cells: the strength histogram of people's shown turn / river wagers by street | line | size, each player counted\n * once (capped weight, raw per-player histograms), its jackknife covariance over players and its part shown with\n * less than a straight; record: people's lifetime shown record in the lifetime HUD's unit; straddle: the measured\n * distribution (quantiles 0..20) of a straddling hand's position inside the band. No identity is held.\n */\nexport const OMAHA_SHOWN_DEFENCE_DATA: {\n  until: string;\n  hands: number;\n  people: number;\n  shownWagers: number;\n  cells: Record<\n    string,\n    {\n      players: number;\n      shown: number;\n      topWeight: number;\n      hist: number[];\n      weak: number[];\n      cov: number[];\n      spread: number[];\n    }\n  >;\n  record: Record<string, { players: number; shown: number; nonValue: number; se: number }>;\n  straddle: { rows: Record<string, number[]>; n: Record<string, number> };\n  refused: string[];\n} = ${JSON.stringify(body, null, 2)};\n`
);
console.error(
  `hands ${hands} people ${people.size} shown wagers ${shownWagers} cells ${Object.keys(cells).length} refused ${refused.length}`
);
process.exit(0);
