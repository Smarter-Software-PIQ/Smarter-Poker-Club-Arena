/**
 * Fits the table of the defended facing-bet price (server/src/engine/HorseOmahaDefendPrior.data.ts; option
 * omahaFacingBetIsDefendedAtIndifference, default OFF). Three measurements, PLO4 and PLO5 cash, one board:
 *
 *  cells   PEOPLE's shown turn and river wagers by street, line (first bet / fires again / raise / check-raise) and
 *          bet size, in the facing-bet verdict's own unit (omaha-facing-bet-people-prior-fit.ts: the value region is
 *          the strongest OMAHA_EV_VALUE_SHARE x line factors of holdings; river: core / middle / bottom regions),
 *          EACH PLAYER COUNTED ONCE through the engine's own estimator (HorseOmahaDefendPrior.omahaDefendCellFit:
 *          capped weights, raw per-player shares, jackknife error over players). Same people-only filters as every
 *          people table: the bettor is a person and the action is not a Horse policy's; cards only where a person
 *          showed them at showdown. Cells are tallied on wagers made heads-up; `anyraise|all` pools every field.
 *          A refused cell is not written (its parent answers) and is listed under `refused`.
 *  record  people's lifetime shown record in the lifetime HUD's unit (vs.<street>.<line>.<size>: his wagers in hands
 *          he showed down, strong = a straight or better), per street and kind (bet = stab + lead, raise), sizes
 *          pooled, each player once: the reference his own lifetime record is compared with.
 *  range   the Horses' hand strength (equity against every holding with its own cards removed, the exact count of
 *          HorseOmahaFacingBetEv) at real nodes where a Horse faced a turn or river wager, per game, street and kind:
 *          quantiles 0..100. Dealt Horse cards only; no outcome enters.
 *
 * Run from server/:
 *   npx tsx scripts/omaha-defend-prior-fit.ts <out.data.ts> --raw <dir>[,<dir>] --until <ISO time> --job <job.json>
 * raw: day files raw-YYYY-MM-DD.jsonl.gz of hand_history rows (ba = actions with pot / toCall, pl = players with
 * isHorse, showdown_reveal = cards a player showed). job: the replay job (hands with horseHoleCards and nodes).
 * No identity is written.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Card } from '../src/types.js';
import { scoreOmahaHiPartial } from '../src/engine/HorseEval.js';
import {
  OMAHA_EV_BLUFF_POOL,
  OMAHA_EV_VALUE_SHARE,
  omahaBetSizeBucket,
  omahaEvHandCounts,
} from '../src/engine/HorseOmahaFacingBetEv.js';
import {
  omahaDefendCellFit,
  omahaDefendSizeOf,
  type OmahaDefendPlayerCounts,
} from '../src/engine/HorseOmahaDefendPrior.js';
import {
  applyHudHandToProfiles,
  emptyHudProfile,
  handRecordFromRow,
  type OpponentHudProfile,
} from '../src/engine/opponentHud/OpponentHudProfile.js';

const argv = process.argv.slice(2);
const out = argv[0]!;
const arg = (n: string): string => {
  const i = argv.indexOf(`--${n}`);
  if (i < 0 || !argv[i + 1]) throw new Error(`--${n} is required`);
  return argv[i + 1]!;
};
const until = Date.parse(arg('until'));
if (!Number.isFinite(until)) throw new Error('--until is not a time');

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
let seed = 24680;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x80000000;
};
/** Share of random holdings (same card count) that beat this holding on this board: 4000 seeded draws. */
function beatShare(hole: Card[], board: Card[]): number {
  const seen = new Set([...hole, ...board].map(ck));
  const rest = DECK.filter((c) => !seen.has(ck(c)));
  const me = scoreOmahaHiPartial(hole, board);
  let beat = 0;
  let tie = 0;
  const N = 4000;
  const n = hole.length;
  for (let t = 0; t < N; t++) {
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(rnd() * (rest.length - i));
      const x = rest[i]!;
      rest[i] = rest[j]!;
      rest[j] = x;
    }
    const s = scoreOmahaHiPartial(rest.slice(0, n), board);
    if (s > me) beat++;
    else if (s === me) tie++;
  }
  return (beat + tie / 2) / N;
}

type Act = {
  seat: number;
  stage: string;
  action: string;
  amount: number | null;
  origin: string | null;
  dead: boolean | null;
  pot: number | null;
  toCall: number | null;
};
type Row = {
  id: string;
  created_at: string;
  gv: string;
  cc: unknown[] | null;
  community_cards2: unknown[] | null;
  rit_boards: unknown;
  bomb_pot: unknown;
  tournament_id: unknown;
  pl: { seat: number; userId: string; isHorse: boolean }[];
  ba: Act[];
  showdown_reveal: Record<string, unknown[]> | null;
};

/** key -> person -> [n, k0, k1, k2] (in memory only) */
const tally = new Map<string, Map<string, number[]>>();
const add = (key: string, uid: string, k: number[]): void => {
  let cell = tally.get(key);
  if (!cell) tally.set(key, (cell = new Map()));
  const c = cell.get(uid) ?? [0, 0, 0, 0];
  c[0]!++;
  for (let j = 0; j < k.length; j++) c[j + 1]! += k[j]!;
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
  const callOn: Record<string, Set<number>> = {
    flop: new Set(),
    turn: new Set(),
    river: new Set(),
  };
  const pending: { seat: number; street: 'turn' | 'river'; keys: string[]; V: number }[] = [];
  for (const a of h.ba ?? []) {
    if (a.stage !== st && ['preflop', 'flop', 'turn', 'river'].includes(a.stage)) {
      st = a.stage;
      sc = new Map();
      checkedHere = new Set();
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
        const bucket = isRaise ? 'raise' : omahaBetSizeBucket(frac);
        const earlier = st === 'turn' ? ['flop'] : ['flop', 'turn'];
        const ag = earlier.filter((e) => aggrOn[e]!.has(a.seat)).length;
        const ca = earlier.filter((e) => !aggrOn[e]!.has(a.seat) && callOn[e]!.has(a.seat)).length;
        const V = OMAHA_EV_VALUE_SHARE[street][bucket] * 0.8 ** ag * 0.9 ** ca;
        const prev = st === 'river' ? 'turn' : 'flop';
        const keys: string[] = [];
        if (isRaise) {
          const line = checkedHere.has(a.seat) ? 'checkraise' : 'raise';
          if (active === 2) keys.push(`${street}|${line}|hu`, `${street}|anyraise|hu`);
          keys.push(`${street}|anyraise|all`);
        } else if (active === 2) {
          const line = aggrOn[prev]!.has(a.seat) ? 'again' : 'first';
          const size = omahaDefendSizeOf(frac);
          keys.push(
            `${street}|${line}|${size}`,
            `${street}|${line}|all`,
            `${street}|anybet|${size}`,
            `${street}|anybet|all`
          );
        }
        if (keys.length) pending.push({ seat: a.seat, street, keys, V });
      }
    }
    if (st === 'flop' || st === 'turn' || st === 'river') {
      if (act === 'bet' || act === 'raise') aggrOn[st]!.add(a.seat);
      if (act === 'call') callOn[st]!.add(a.seat);
    }
    if (act === 'check') checkedHere.add(a.seat);
    if (act === 'fold') folded.add(a.seat);
    sc.set(a.seat, Math.max(mine, to));
  }
  const bs = new Map<string, number>();
  for (const b of pending) {
    const p = P.get(b.seat);
    const cards = p ? (shown[p.userId] ?? []).map(cardOf).filter((c): c is Card => c !== null) : [];
    if (!p || p.isHorse !== false || cards.length !== (h.gv === 'plo4' ? 4 : 5)) continue;
    const need = b.street === 'turn' ? 4 : 5;
    if (board.length < need) continue;
    const key = `${b.seat}:${b.street}`;
    if (!bs.has(key)) bs.set(key, beatShare(cards, board.slice(0, need)));
    const s = bs.get(key)!;
    shownWagers++;
    // turn: every non-value holding. river: not core; bottom = the weakest pool, middle = between
    const nonValue = s > b.V ? 1 : 0;
    const bottom = s > Math.max(b.V, 1 - OMAHA_EV_BLUFF_POOL) ? 1 : 0;
    const k = b.street === 'river' ? [nonValue, nonValue - bottom, bottom] : [nonValue];
    for (const key2 of b.keys) add(key2, p.userId, k);
  }
}

const round = (x: number): number => Math.round(x * 1e4) / 1e4;
const cells: Record<string, Record<string, number>> = {};
const refused: string[] = [];
for (const key of [...tally.keys()].sort()) {
  const river = key.startsWith('river|');
  const players: OmahaDefendPlayerCounts[] = [...tally.get(key)!.values()].map((c) => ({
    n: c[0]!,
    k: river ? [c[1]!, c[2]!, c[3]!] : [c[1]!],
  }));
  const fit = omahaDefendCellFit(players, river ? 3 : 1);
  if (!fit) {
    refused.push(
      `${key} (${players.length} players, ${players.reduce((a, p) => a + p.n, 0)} shown)`
    );
    continue;
  }
  cells[key] = {
    players: fit.players,
    shown: fit.shown,
    topWeight: round(fit.topWeight),
    nonValue: round(fit.share[0]!),
    se: round(fit.se[0]!),
    ...(river ? { middle: round(fit.share[1]!), bottom: round(fit.share[2]!) } : {}),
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
    const fit = omahaDefendCellFit(
      [...per.values()].map((c) => ({ n: c[0]!, k: [c[1]!] })),
      1
    );
    if (!fit) {
      refused.push(`record ${street}|${kind} (${per.size} players)`);
      continue;
    }
    record[`${street}|${kind}`] = {
      players: fit.players,
      shown: fit.shown,
      topWeight: round(fit.topWeight),
      nonValue: round(fit.share[0]!),
      se: round(fit.se[0]!),
    };
  }

// range: the Horses' hand strength at real nodes facing a turn or river wager
const job = JSON.parse(readFileSync(arg('job'), 'utf8')) as {
  hands: {
    hand: {
      variant: string;
      horseHoleCards: Record<string, unknown[]>;
      actions: {
        ord: number;
        seat: number;
        userId: string;
        stage: string;
        action: string;
        amount: number;
        publicNode?: { toCall?: number; boards?: string[] };
      }[];
    };
    nodes: { seat: number; street: string; ord: number }[];
  }[];
};
const strengths = new Map<string, number[]>();
for (const { hand, nodes } of job.hands) {
  const game = String(hand.variant).toLowerCase();
  if (game !== 'plo4' && game !== 'plo5') continue;
  for (const n of nodes) {
    if (n.street !== 'turn' && n.street !== 'river') continue;
    const node = hand.actions.find((a) => a.ord === n.ord);
    const toCall = Number(node?.publicNode?.toCall);
    if (!node || !(toCall > 0)) continue;
    const hole = (hand.horseHoleCards?.[node.userId] ?? [])
      .map(cardOf)
      .filter((c): c is Card => c !== null);
    const bstr = String(node.publicNode?.boards?.[0] ?? '');
    const board = (bstr.match(/(10|[2-9TJQKA])[cdhs]/gi) ?? [])
      .map(cardOf)
      .filter((c): c is Card => c !== null);
    if (hole.length !== (game === 'plo4' ? 4 : 5)) continue;
    if (board.length !== (n.street === 'turn' ? 4 : 5)) continue;
    // the wager faced is a raise when a second wager was made on the street before this node
    let wagers = 0;
    let level = 0;
    for (const a of hand.actions) {
      if (a.ord >= n.ord) break;
      if (a.stage !== n.street) continue;
      const amt = Number(a.amount) || 0;
      if (
        (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
        amt > level + 1e-9
      ) {
        wagers++;
        level = amt;
      }
    }
    const counts = omahaEvHandCounts(hole, board, [], 0.3);
    if (!counts) continue;
    // the game's own row, and the two games pooled (the parent of a game row thinner than 200 nodes)
    for (const g of [game, 'any']) {
      const key = `${g}|${n.street}|${wagers >= 2 ? 'raise' : 'bet'}`;
      const list = strengths.get(key) ?? [];
      list.push(counts.all.win + counts.all.tie / 2);
      strengths.set(key, list);
    }
  }
}
const range: Record<string, number[]> = {};
const rangeN: Record<string, number> = {};
for (const key of [...strengths.keys()].sort()) {
  const v = strengths.get(key)!.sort((a, b) => a - b);
  rangeN[key] = v.length;
  if (v.length < 200) {
    refused.push(`range ${key} (${v.length} nodes)`);
    continue;
  }
  range[key] = Array.from({ length: 101 }, (_, i) => {
    const x = (i / 100) * (v.length - 1);
    const lo = Math.floor(x);
    const hi = Math.min(v.length - 1, lo + 1);
    return round(v[lo]! + (v[hi]! - v[lo]!) * (x - lo));
  });
}

const body = {
  until: new Date(until).toISOString(),
  hands,
  people: people.size,
  shownWagers,
  cells,
  record,
  range,
  rangeN,
  refused,
};
writeFileSync(
  out,
  `/**\n * GENERATED by server/scripts/omaha-defend-prior-fit.ts (do not edit by hand): the table of the defended\n * facing-bet price (HorseOmahaDefendPrior.ts; option omahaFacingBetIsDefendedAtIndifference, default OFF).\n * cells: people's shown turn / river wagers by street | line | size, each player counted once (capped weight, raw\n * per-player shares, jackknife error over players); record: people's lifetime shown record in the lifetime HUD's\n * unit; range: quantiles 0..100 of the Horses' hand strength at nodes facing a wager. No identity is held.\n */\nexport const OMAHA_DEFEND_PRIOR_DATA: {\n  until: string;\n  hands: number;\n  people: number;\n  shownWagers: number;\n  cells: Record<\n    string,\n    {\n      players: number;\n      shown: number;\n      topWeight: number;\n      nonValue: number;\n      se: number;\n      middle?: number;\n      bottom?: number;\n    }\n  >;\n  record: Record<\n    string,\n    { players: number; shown: number; topWeight: number; nonValue: number; se: number }\n  >;\n  range: Record<string, number[]>;\n  rangeN: Record<string, number>;\n  refused: string[];\n} = ${JSON.stringify(body, null, 2)};\n`
);
console.error(
  `hands ${hands} people ${people.size} shown wagers ${shownWagers} cells ${Object.keys(cells).length} refused ${refused.length}`
);
process.exit(0);
