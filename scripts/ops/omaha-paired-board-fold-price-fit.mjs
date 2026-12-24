#!/usr/bin/env node
/**
 * THE FIT OF server/src/engine/HorseOmahaPairedBoardFoldPriceTables.json (omahaPairedBoardFoldIsPriced; PLO lead-24
 * worker pairedfold25, 2026-12-22; docs/horse-root-causes.d/paired-board-fold-was-never-priced.md).
 *
 * WHAT IT MEASURES. Every Horse postflop decision facing a wager on a PAIRED board (PLO4/5/6, cash and tournaments,
 * one board, no bomb pot) that meets the paired-board fold's own conditions (below a full house, toCall / (pot +
 * toCall) >= 0.15, the bettor all in or the call at least a quarter of the stack; the PLO6 river is left out: the
 * option does not act there) and where EVERY live opponent is a Horse account, so every card is known from the Horses'
 * own dealt cards (the Horse-only dealt-cards table, read only through scripts/ops/horse-audit-own-cards.mjs: is_horse is
 * re-joined in the database, a person's cards are never selected). For each: the exact share of unseen two-card
 * holdings that beat the Horse's hand (xBin), and the Horse's exact all-in equity against the actual cards of every
 * live opponent (every card to come enumerated; nothing is sampled). A cell is the mean equity, its error clustered
 * by bettor, the count and the number of distinct bettors:
 *   L0|gg|fmt|street|kind|size|x|hu   L1 (heads-up / multiway pooled)   L2 (cash and tournaments pooled too)
 *   L3|gg|kind|x|hu (the thin fallback: it never prices a call)
 * gg plo45 | plo6 (PLO6 on its own rows); fmt cash | trn; street f t r; kind b (first bet) | r (raise); size by the bet
 * over the pot before it (xEdges / sizeEdges in the table).
 * CHARGE. Committing calls that did not end the betting (flop or turn, chips behind, the bettor not all in heads-up),
 * PLO4/5: the mean of [all-in equity - price] minus [realised result of the call / final pot] plus one error, floored
 * at 0, for cash and for tournaments.
 * The table is applied to every bettor unlabelled. It is a table of the Horses' own play (horseShare 1): when Horse
 * options change how Horses bet paired boards it goes stale (docs/horse-measured-tables: playChangedBy).
 *
 *   node scripts/ops/omaha-paired-board-fold-price-fit.mjs fit --in <dir of pulled pages | file.json> --out <out.json> --version <v>
 *   pull: scripts/ops/horse-measured-table-pull.mjs --kind plo-paired-board-horse-cards (pullSql below).
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { horseOwnCardsSql } from './horse-audit-own-cards.mjs';

export const X_EDGES = [0.02, 0.05, 0.15];
export const SIZE_EDGES = [0.45, 0.8];
export const MIN_N = 30;
export const MIN_BETTORS = 10;

/** One row per hand: public actions with the node figures, the seated accounts, and the Horses' own dealt cards. */
export function pullSql(from, to) {
  return `select jsonb_build_object(
 'id', h.id, 'created_at', h.created_at, 'gv', h.game_variant, 'trn', h.tournament_id is not null, 'bb', h.big_blind,
 'pl', (select jsonb_agg(jsonb_build_object('seat', (pl->>'seat')::int, 'userId', pl->>'userId', 'isHorse', coalesce((select p.is_horse from public.profiles p where p.id::text = pl->>'userId'), false)) order by (pl->>'seat')::int)
        from jsonb_array_elements(h.players) pl),
 'ba', (select jsonb_agg(jsonb_build_object('seat', (a->>'seat')::int, 'stage', a->>'stage', 'action', a->>'action', 'amount', a->'amount',
        'origin', a->>'origin', 'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall', 'board', a->'publicNode'->'boards'->>0,
        'seats', a->'publicNode'->'seats') order by o)
        from jsonb_array_elements(h.actions) with ordinality t(a, o)),
 'net', (select jsonb_object_agg(f.user_id::text, f.net_bb) from public.ca_hand_facts f join public.profiles fp on fp.id = f.user_id and fp.is_horse is true
        where f.hand_id = h.id and f.played_at >= timestamptz '${from}' - interval '3 hours' and f.played_at < timestamptz '${to}' + interval '6 hours'),
 'own', ${horseOwnCardsSql('h')}
) as hand
from public.hand_history h
where h.created_at >= '${from}' and h.created_at < '${to}'
  and h.game_variant in ('plo4', 'plo5', 'plo6') and h.bomb_pot is null and coalesce(cardinality(h.community_cards2), 0) = 0 and h.rit_boards is null
  and cardinality(h.community_cards) >= 3
  and (select count(distinct regexp_replace(c, '(spades|hearts|diamonds|clubs)$', '')) from unnest(h.community_cards) c) < cardinality(h.community_cards)
order by h.created_at`;
}

// ------------------------------------------------------------------------------------------------ cards and hands
const RK = '23456789TJQKA';
const SU = 'cdhs';
export const cardOf = (s) => {
  const t = String(s).replace('10', 'T');
  const r = RK.indexOf(t[0].toUpperCase());
  const u = SU.indexOf(t[1].toLowerCase());
  return r < 0 || u < 0 ? -1 : r * 4 + u;
};
export const cardsOf = (s) =>
  (
    String(s ?? '')
      .replace(/10/g, 'T')
      .match(/[2-9TJQKA][cdhs]/gi) ?? []
  ).map(cardOf);
const STR = new Int8Array(8192).fill(-1);
const TOP5 = new Int32Array(8192);
for (let m = 0; m < 8192; m++) {
  for (let hi = 12; hi > 3; hi--)
    if (((m >> (hi - 4)) & 31) === 31) {
      STR[m] = hi;
      break;
    }
  if (STR[m] < 0 && (m & 0x100f) === 0x100f) STR[m] = 3;
  let v = 0;
  let k = 0;
  for (let r = 12; r >= 0 && k < 5; r--)
    if ((m >> r) & 1) {
      v = v * 16 + r;
      k++;
    }
  TOP5[m] = v << (4 * (5 - k));
}
/** Five cards -> a score; bigger wins. Category in bits 20+: 0 high card .. 3 trips, 4 straight, 5 flush, 6 full house, 7 quads, 8 straight flush. */
export function score5(a, b, c, d, e) {
  const cs = [a, b, c, d, e];
  const cnt = new Int8Array(13);
  let all = 0;
  let flush = true;
  const s0 = a & 3;
  for (const x of cs) {
    cnt[x >> 2]++;
    all |= 1 << (x >> 2);
    if ((x & 3) !== s0) flush = false;
  }
  const st = STR[all];
  if (flush && st >= 0) return (8 << 20) | st;
  let q = -1;
  let t = -1;
  const pr = [];
  for (let r = 12; r >= 0; r--) {
    const n = cnt[r];
    if (n === 4) q = r;
    else if (n === 3) t = r;
    else if (n === 2) pr.push(r);
  }
  if (q >= 0) {
    let k = 0;
    for (let r = 12; r >= 0; r--) if (cnt[r] && r !== q) k = Math.max(k, r);
    return (7 << 20) | (q << 4) | k;
  }
  if (t >= 0 && pr.length) return (6 << 20) | (t << 4) | pr[0];
  if (flush) return (5 << 20) | TOP5[all];
  if (st >= 0) return (4 << 20) | st;
  if (t >= 0) return (3 << 20) | (t << 8) | (TOP5[all & ~(1 << t)] >> 12);
  if (pr.length >= 2)
    return (
      (2 << 20) | (pr[0] << 8) | (pr[1] << 4) | (TOP5[all & ~(1 << pr[0]) & ~(1 << pr[1])] >> 16)
    );
  if (pr.length) return (1 << 20) | (pr[0] << 12) | (TOP5[all & ~(1 << pr[0])] >> 8);
  return TOP5[all];
}
/** Best Omaha hand: exactly two hole cards and three board cards. */
export function omahaBest(hole, board) {
  let best = 0;
  for (let i = 0; i < hole.length; i++)
    for (let j = i + 1; j < hole.length; j++)
      for (let x = 0; x < board.length; x++)
        for (let y = x + 1; y < board.length; y++)
          for (let z = y + 1; z < board.length; z++) {
            const s = score5(hole[i], hole[j], board[x], board[y], board[z]);
            if (s > best) best = s;
          }
  return best;
}
/** The share of unseen two-card holdings that make a better hand than `hole` on this board. */
export function beatenShare(hole, board) {
  const seen = new Set([...hole, ...board]);
  const rest = [];
  for (let c = 0; c < 52; c++) if (!seen.has(c)) rest.push(c);
  const mine = omahaBest(hole, board);
  let n = 0;
  let t = 0;
  for (let i = 0; i < rest.length; i++)
    for (let j = i + 1; j < rest.length; j++) {
      t++;
      if (omahaBest([rest[i], rest[j]], board) > mine) n++;
    }
  return n / t;
}
/** The first hand's exact all-in equity (ties split) against the others: every card to come enumerated. */
export function allInEquity(hands, board) {
  const seen = new Set(board);
  for (const h of hands) for (const c of h) seen.add(c);
  const rest = [];
  for (let c = 0; c < 52; c++) if (!seen.has(c)) rest.push(c);
  const need = 5 - board.length;
  let w = 0;
  let t = 0;
  const one = (b) => {
    let m = -1;
    let k = 0;
    let mine = 0;
    hands.forEach((h, i) => {
      const s = omahaBest(h, b);
      if (i === 0) mine = s;
      if (s > m) {
        m = s;
        k = 1;
      } else if (s === m) k++;
    });
    if (mine === m) w += 1 / k;
    t++;
  };
  if (need === 0) one(board);
  else if (need === 1) for (const c of rest) one([...board, c]);
  else
    for (let i = 0; i < rest.length; i++)
      for (let j = i + 1; j < rest.length; j++) one([...board, rest[i], rest[j]]);
  return w / t;
}

const xBin = (x) => (x <= X_EDGES[0] ? 0 : x <= X_EDGES[1] ? 1 : x <= X_EDGES[2] ? 2 : 3);
const sizeBin = (b) => (b < SIZE_EDGES[0] ? 0 : b < SIZE_EDGES[1] ? 1 : 2);
const ST = { flop: 'f', turn: 't', river: 'r' };

/** The decisions of one pulled hand that enter the fit (see the header). */
export function decisionsOf(h) {
  const out = [];
  const holeN = Number(String(h.gv).slice(-1));
  if (![4, 5, 6].includes(holeN)) return out;
  const horse = new Map((h.pl ?? []).map((p) => [p.seat, p.isHorse === true ? p.userId : null]));
  const own = h.own ?? {};
  const cardsAt = (seat) => {
    const u = horse.get(seat);
    const c = u ? own[u] : null;
    if (!Array.isArray(c) || c.length !== holeN) return null;
    const cs = c.map(cardOf);
    return cs.every((x) => x >= 0) && new Set(cs).size === cs.length ? cs : null;
  };
  let street = null;
  let level = 0;
  let raises = 0;
  let bettor = null;
  for (const a of h.ba ?? []) {
    if (a.stage !== street) {
      street = a.stage;
      level = 0;
      raises = 0;
      bettor = null;
    }
    const amt = Number(a.amount) || 0;
    const st = ST[a.stage];
    const facing =
      st &&
      a.origin === 'horse_policy' &&
      ['fold', 'call', 'raise', 'all_in'].includes(a.action) &&
      Number(a.toCall) > 0 &&
      Array.isArray(a.seats) &&
      bettor !== null &&
      bettor !== a.seat;
    if (facing) {
      const board = cardsOf(a.board);
      const paired = board.length >= 3 && new Set(board.map((c) => c >> 2)).size < board.length;
      const me = a.seats.find((s) => s[0] === a.seat);
      const hole = cardsAt(a.seat);
      if (paired && me && hole && board.length === (st === 'f' ? 3 : st === 't' ? 4 : 5)) {
        const stack = Number(me[1]);
        const toCall = Number(a.toCall);
        const pot = Number(a.pot);
        const live = a.seats.filter((s) => !(Number(s[6]) & 1) && s[0] !== a.seat).map((s) => s[0]);
        const opp = live.map(cardsAt);
        const bs = a.seats.find((s) => s[0] === bettor);
        const bettorAllIn = !!bs && Number(bs[1]) <= 0.005;
        const gg = holeN === 6 ? 'plo6' : 'plo45';
        const cat = omahaBest(hole, board) >> 20;
        const commit = toCall / (pot + toCall) >= 0.15 && (bettorAllIn || toCall >= 0.25 * stack);
        if (
          stack > 0 &&
          pot > 0 &&
          live.length >= 1 &&
          opp.every((c) => c !== null) &&
          cat < 6 &&
          commit &&
          !(gg === 'plo6' && st === 'r')
        ) {
          const call = Math.min(toCall, stack);
          const price = call / (pot - (toCall - call) + call);
          const hu = live.length === 1;
          const final = call >= stack - 1e-9 || st === 'r' || (bettorAllIn && hu);
          const u = horse.get(a.seat);
          const netBb = h.net && typeof h.net[u] === 'number' ? h.net[u] : null;
          out.push({
            gg,
            fmt: h.trn ? 'trn' : 'cash',
            st,
            kind: raises <= 1 ? 'b' : 'r',
            size: sizeBin(pot > toCall ? toCall / (pot - toCall) : 9),
            x: xBin(beatenShare(hole, board)),
            hu: hu ? 'hu' : 'mw',
            eq: allInEquity([hole, ...opp], board),
            price,
            bettor: horse.get(bettor),
            called: a.action === 'call',
            final,
            realised:
              netBb === null
                ? null
                : (netBb * Number(h.bb) + Number(me[3])) / (pot - (toCall - call) + call),
          });
        }
      }
    }
    if (['bet', 'raise', 'all_in'].includes(a.action) && amt > level + 1e-9) {
      level = amt;
      raises++;
      bettor = a.seat;
    }
  }
  return out;
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
function cellOf(rows) {
  const n = rows.length;
  const m = rows.reduce((s, r) => s + r.eq, 0) / n;
  const g = new Map();
  for (const r of rows) g.set(r.bettor, (g.get(r.bettor) ?? 0) + r.eq - m);
  const G = g.size;
  let ss = 0;
  for (const v of g.values()) ss += v * v;
  const se = n > 1 ? (Math.sqrt(ss) / n) * (G > 1 ? Math.sqrt(G / (G - 1)) : 1) : 1;
  return [n, round(m, 4), round(Math.max(se, 0.5 / n), 4), G]; // the error is never below half a hand
}

/** The table of a set of decisions. */
export function tableOf(rows, meta) {
  const levels = [
    ['L0', (r) => [r.gg, r.fmt, r.st, r.kind, r.size, r.x, r.hu]],
    ['L1', (r) => [r.gg, r.fmt, r.st, r.kind, r.size, r.x]],
    ['L2', (r) => [r.gg, r.st, r.kind, r.size, r.x]],
    ['L3', (r) => [r.gg, r.kind, r.x, r.hu]],
  ];
  const cells = {};
  for (const [name, keyOf] of levels) {
    const g = new Map();
    for (const r of rows) {
      const k = `${name}|${keyOf(r).join('|')}`;
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(r);
    }
    for (const k of [...g.keys()].sort()) if (g.get(k).length >= 5) cells[k] = cellOf(g.get(k));
  }
  const charge = {};
  for (const fmt of ['cash', 'trn']) {
    const s = rows.filter(
      (r) => r.gg === 'plo45' && r.fmt === fmt && r.called && !r.final && r.realised !== null
    );
    if (s.length < 30) continue;
    const v = s.map((r) => r.eq - r.price - r.realised);
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const se = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1) / v.length);
    charge[`plo45|${fmt}`] = {
      n: s.length,
      gap: round(m, 4),
      se: round(se, 4),
      charge: round(Math.max(0, m + se), 3),
    };
  }
  return {
    version: meta.version,
    fitted: {
      script: 'scripts/ops/omaha-paired-board-fold-price-fit.mjs',
      hands: meta.hands,
      decisions: rows.length,
      bettors: new Set(rows.map((r) => r.bettor)).size,
      bettor:
        'Horse accounts only (every live opponent a Horse, every card known from the Horses own dealt cards); applied to every bettor unlabelled',
    },
    xEdges: X_EDGES,
    sizeEdges: SIZE_EDGES,
    minN: MIN_N,
    minBettors: MIN_BETTORS,
    z: 2,
    charge,
    cells,
  };
}

function readHands(input) {
  const p = resolve(input);
  const files = statSync(p).isDirectory()
    ? readdirSync(p)
        .filter((f) => /^\d{8}T\d{6}Z\.json$/.test(f))
        .sort()
        .map((f) => join(p, f))
    : [p];
  const hands = [];
  const seen = new Set();
  for (const f of files)
    for (const r of JSON.parse(readFileSync(f, 'utf8'))) {
      const h = typeof r.hand === 'string' ? JSON.parse(r.hand) : (r.hand ?? r);
      if (!h?.id || seen.has(h.id)) continue;
      seen.add(h.id);
      hands.push(h);
    }
  return hands;
}

export function runCli(argv) {
  const f = {};
  for (let i = 1; i < argv.length; i += 2) f[String(argv[i]).replace(/^--/, '')] = argv[i + 1];
  if (argv[0] !== 'fit' || !f.in || !f.out || !f.version) {
    process.stderr.write(
      'usage: omaha-paired-board-fold-price-fit.mjs fit --in <pages dir | file.json> --out <out.json> --version <v>\n'
    );
    return 64;
  }
  const hands = readHands(f.in);
  const rows = [];
  for (const h of hands) rows.push(...decisionsOf(h));
  const table = tableOf(rows, { version: f.version, hands: hands.length });
  writeFileSync(f.out, JSON.stringify(table, null, 1) + '\n');
  process.stderr.write(
    `FIT hands ${hands.length} decisions ${rows.length} cells ${Object.keys(table.cells).length} (n >= ${MIN_N}: ${Object.values(table.cells).filter((c) => c[0] >= MIN_N).length}) charge ${JSON.stringify(table.charge)}\n`
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = runCli(process.argv.slice(2));
