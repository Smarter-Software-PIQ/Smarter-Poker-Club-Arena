/**
 * THE FIT OF omahaMathCore/peopleTables.v1.json (PLO lead-26 worker sweepH, 2026-12-25): what PEOPLE do at the spots
 * the Omaha math core prices an opponent on, in the keys the core reads. The HORSES at the same tables are counted
 * beside them into a file of their own (--horses-out, docs/horse-measured-table-records/, outside the engine) and
 * never mixed in.
 *
 * Why: the core's four pooled tables (publicTables.v4-pooled.json, preflopTables.v2-pooled.json,
 * playbookTexture.v2-pooled.json) held every player in one cell, and those cells were about 83% Horse play. Measured
 * apart on hands with a person seated (2026-11-01 to 2026-12-11), people and Horses differ in the tables' own keys:
 * PLO4 fold to a postflop wager 0.412 v 0.532, preflop fold 0.288 v 0.671, fold to a preflop raise 0.300 v 0.661
 * (docs/horse-root-causes.d/the-math-core-priced-people-on-pooled-cells-that-were-horse-play.md).
 *
 * INPUT: pages of scripts/ops/horse-measured-table-pull.mjs --kind plo-raw (PLO4 / PLO5 cash hands with a person
 * seated, one board, no bomb pot: public actions, the seat list with the database's own is_horse flag, and the cards
 * of showdown entries with mucked = false). No unshown card is read. The is_horse flag is read HERE, in the fit, to
 * keep the two populations apart; the engine never sees it (law OmahaMathCoreIdentityFree).
 *
 * KEYS, exactly as the engine reads them (OmahaMathCoreRule.ts omahaMathCoreState, MeasuredRanges.sizeBand):
 *   a WAGER is a bet, raise or all-in that lifts the street's level; the line of a street's first wager is cbet (flop)
 *   / barrel (turn, river) when its maker made the last wager of the street before, stab when nobody wagered on the
 *   street before, probe when that aggressor checked first on this street, else donk; a later wager is check_raise
 *   when its maker checked first on this street, else raise. Band: bet = added / pot, raise = (added - toCall) /
 *   (pot + toCall): small <= .4, half <= .6, twothirds <= .8, pot; allin when the maker is all-in. hu = two players
 *   live when the wager is made, mw = more.
 * An action the clock made (origin 'forced') is no decision and is counted nowhere; a seat it folded is out of the hand.
 * SECTIONS (each cell: n opportunities, people, top = the largest person's share of n):
 *   resp   game|street|line|band|players      each player's FIRST action after a wager while it is still the level:
 *          fold / raise share. line also `bet` (every first wager) and `reraise` (every later wager); band also `all`.
 *   bet    game|street|line|players           a player's turn on a postflop street with no wager yet: b = wagered;
 *          bands = the sizes of those wagers. line also `all`.
 *   nv     game|street|line                   first wagers whose maker showed his cards (mucked = false): nv = the
 *          share that was not a value class (classifyOmahaHolding of MeasuredRanges.ts). line also `all`.
 *   pf     game|position|level                each voluntary preflop decision: fold / call / raise / check. level =
 *          unopened, limped, facing_open, facing_3bet, facing_4bet+; position also `all`.
 *   pfresp game|level|band|players            each player's first action after a preflop raise: fold / raise. band b50
 *          <= .6, b75 <= .85, pot, allin, all; players hu, mw, all.
 *   tex    game|street|texture|players        resp's fold share by board texture (boardTexture of
 *          OmahaMathCorePlaybookTexture.ts), bands and lines pooled; texture `all` is the base.
 * A PEOPLE cell is written only when it is MEASURED: 40 or more opportunities from 8 or more people and no person over
 * a third of them (ONE_PLAYER_SHARE_MAX; the lane's rule). PLO4 and PLO5 are fitted apart and never pooled. The same
 * keys on the Horses' own decisions go to the Horses' record file (what the people cells were tested against); the
 * engine never loads that file (law aMathCorePricesOpponentsOnPeopleCells).
 *
 *   npx tsx scripts/omaha-math-core-people-fit.ts --out <file> [--horses-out <file>] --version <v> --from <ISO> --to <ISO> <page.json>...
 *   (run from server/; or through scripts/ops/horse-measured-table-refit.mjs, fit id omaha-math-core-people)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { classifyOmahaHolding, sizeBand } from '../src/engine/omahaMathCore/MeasuredRanges.js';

export const PEOPLE_CELL_MIN_N = 40;
export const PEOPLE_CELL_MIN_PEOPLE = 8;
export const PEOPLE_CELL_MAX_SHARE = 1 / 3;
const WAGER = new Set(['bet', 'raise', 'all_in', 'allin']);
const POSTS = new Set([
  'sb',
  'bb',
  'ante',
  'post',
  'post_sb',
  'post_bb',
  'blind',
  'small_blind',
  'big_blind',
  'straddle',
  'bomb_ante',
]);
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;
const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];

export interface RawAction {
  seat: number;
  stage: string;
  action: string;
  amount?: number | string | null;
  dead?: boolean | null;
  /** who made the action: 'forced' = the clock (or a post), not the player */
  origin?: string | null;
}
export interface RawHand {
  gv: string;
  created_at?: string;
  bomb_pot?: unknown;
  tournament_id?: unknown;
  cc?: string[] | null;
  pl: { seat: number; userId: string; isHorse: boolean }[];
  ba?: RawAction[] | null;
  showdown_reveal?: Record<string, { rank: string; suit: string }[] | null> | null;
}
/** One counted opportunity: its section and key, whose it is, and up to four 0/1 outcomes. */
export interface PeopleObservation {
  section: 'resp' | 'bet' | 'nv' | 'pf' | 'pfresp' | 'tex';
  key: string;
  player: string;
  /** the database's is_horse of the acting seat: keeps the two parts apart, never written into a cell */
  horse: boolean;
  v: Record<string, number>;
  /** when the hand was dealt (epoch ms), where the page carries it: only for the halves of the pools */
  at?: number;
}

const boardCard = (c: string) => {
  const s = SUITS.find((x) => c.endsWith(x)) ?? '';
  return { rank: c.slice(0, c.length - s.length), suit: s };
};
export function textureOf(board: readonly string[]): string {
  const ranks = new Set<string>();
  const suits = new Map<string, number>();
  for (const c of board) {
    const b = boardCard(c);
    ranks.add(b.rank);
    suits.set(b.suit, (suits.get(b.suit) ?? 0) + 1);
  }
  const m = Math.max(...suits.values());
  return `${ranks.size < board.length ? 'paired' : 'unpaired'}_${m >= 3 ? 'flush3' : m === 2 ? 'twotone' : 'rainbow'}`;
}
const pfBand = (frac: number, allIn: boolean) =>
  allIn ? 'allin' : frac <= 0.6 ? 'b50' : frac <= 0.85 ? 'b75' : 'pot';

/** seat -> position in the engine's names (positionsOf of OmahaMathCoreRule.ts), from who posted the blinds. */
export function positionsOfHand(
  order: readonly number[],
  sb: number | null,
  bb: number | null
): Map<number, string> {
  const out = new Map<number, string>();
  const n = order.length;
  if (n < 2 || bb === null || !order.includes(bb)) return out;
  if (n === 2) {
    for (const s of order) out.set(s, s === bb ? 'BB' : 'BTN');
    return out;
  }
  const i = order.indexOf(bb);
  const rot = [...order.slice(i), ...order.slice(0, i)]; // BB, UTG, ..., BTN, SB
  let rest: number[];
  if (sb !== null && rot[rot.length - 1] === sb) {
    out.set(sb, 'SB');
    rest = rot.slice(1, -1);
  } else rest = rot.slice(1); // a dead small blind
  out.set(bb, 'BB');
  const names = ['BTN', 'CO', 'HJ', 'UTG'];
  rest.reverse().forEach((s, k) => out.set(s, names[Math.min(k, names.length - 1)]));
  return out;
}

/** Every opportunity of one hand, in the sections' keys. Public actions only, and cards a player showed. */
export function observationsOfHand(h: RawHand): PeopleObservation[] {
  const out: PeopleObservation[] = [];
  const g = h.gv;
  if ((g !== 'plo4' && g !== 'plo5') || h.bomb_pot || h.tournament_id) return out;
  const who = new Map(h.pl.map((p) => [p.seat, p] as const));
  const order = [...who.keys()].sort((a, b) => a - b);
  const acts = h.ba ?? [];
  const live = (a: RawAction) => !a.dead;
  const sb =
    acts.find((a) => ['sb', 'post_sb', 'small_blind'].includes(a.action) && live(a))?.seat ?? null;
  const bb =
    acts.find((a) => ['bb', 'post_bb', 'big_blind'].includes(a.action) && live(a))?.seat ?? null;
  const pos = positionsOfHand(order, sb, bb);
  const cc = h.cc ?? [];
  const when = h.created_at ? Date.parse(h.created_at) : NaN;
  const at = Number.isFinite(when) ? when : undefined;
  const folded = new Set<number>();
  let pot = 0;
  let prevAgg: number | null = null;
  const add = (
    section: PeopleObservation['section'],
    key: string,
    seat: number,
    v: Record<string, number>
  ) => {
    const p = who.get(seat);
    if (p)
      out.push({ section, key: `${g}|${key}`, player: p.userId, horse: p.isHorse === true, v, at });
  };
  for (const st of STREETS) {
    const sa = acts.filter((a) => a.stage === st);
    if (!sa.length) {
      prevAgg = null;
      continue;
    }
    const nBoard = st === 'flop' ? 3 : st === 'turn' ? 4 : st === 'river' ? 5 : 0;
    const board = cc.slice(0, nBoard);
    if (st !== 'preflop' && board.length < nBoard) break;
    const tot = new Map<number, number>();
    const checked = new Set<number>();
    let level = 0;
    let wagers = 0;
    let agg: number | null = null;
    let limpers = 0;
    let cur: { line: string; band: string; pl: string; owe: Set<number>; lv?: string } | null =
      null;
    const lineOf = (s: number): string =>
      prevAgg !== null && s === prevAgg
        ? st === 'flop'
          ? 'cbet'
          : 'barrel'
        : prevAgg === null
          ? 'stab'
          : checked.has(prevAgg)
            ? 'probe'
            : 'donk';
    for (const a of sa) {
      const s = a.seat;
      const act = a.action;
      const amt = Number(a.amount ?? 0) || 0;
      if (POSTS.has(act)) {
        pot += amt;
        if (!a.dead) {
          tot.set(s, (tot.get(s) ?? 0) + amt);
          level = Math.max(level, tot.get(s) ?? 0);
        }
        continue;
      }
      if (act === 'return') {
        pot -= amt;
        continue;
      }
      if (!who.has(s)) continue;
      const liveSeats = order.filter((x) => !folded.has(x));
      const pl = liveSeats.length === 2 ? 'hu' : 'mw';
      const prevT = tot.get(s) ?? 0;
      const isW = WAGER.has(act) && Math.max(prevT, amt) > level + 0.005;
      // THE CLOCK IS NOT A DECISION (lead ruling 2026-12-25): an action the clock made for him (origin 'forced': he ran
      // out of time or was away) is counted in no cell. It still happened: a seat folded by the clock is out of the hand
      // for every later count, and the wager it did not answer is no longer owed by it.
      const byClock = a.origin === 'forced';
      // the answer to the standing wager
      if (cur && cur.owe.has(s)) {
        cur.owe.delete(s);
        if (!byClock) {
          const v = { fold: act === 'fold' ? 1 : 0, raise: isW ? 1 : 0 };
          if (st === 'preflop') {
            for (const b of [cur.band, 'all'])
              for (const p of [cur.pl, 'all']) add('pfresp', `${cur.lv}|${b}|${p}`, s, v);
          } else {
            const cls = cur.line === 'raise' || cur.line === 'check_raise' ? 'reraise' : 'bet';
            for (const ln of [cur.line, cls])
              for (const b of [cur.band, 'all']) add('resp', `${st}|${ln}|${b}|${cur.pl}`, s, v);
            for (const t of [textureOf(board), 'all']) add('tex', `${st}|${t}|${cur.pl}`, s, v);
          }
        }
      }
      // a voluntary preflop decision
      if (
        !byClock &&
        st === 'preflop' &&
        pos.has(s) &&
        ['fold', 'call', 'check', ...WAGER].includes(act)
      ) {
        const lvl = Math.min(wagers, 3);
        const kind = act === 'fold' ? 'fold' : isW ? 'raise' : act === 'check' ? 'check' : 'call';
        const lv =
          lvl === 0
            ? limpers
              ? 'limped'
              : 'unopened'
            : ['', 'facing_open', 'facing_3bet', 'facing_4bet+'][lvl];
        const v = {
          fold: kind === 'fold' ? 1 : 0,
          call: kind === 'call' ? 1 : 0,
          raise: kind === 'raise' ? 1 : 0,
          check: kind === 'check' ? 1 : 0,
        };
        for (const p of [pos.get(s)!, 'all']) add('pf', `${p}|${lv}`, s, v);
        if (lvl === 0 && kind === 'call') limpers += 1;
      }
      // a turn with nothing to call and no wager yet on a postflop street
      if (!byClock && st !== 'preflop' && wagers === 0 && (act === 'check' || WAGER.has(act))) {
        const allIn = act === 'all_in' || act === 'allin';
        const b = isW ? sizeBand((Math.max(prevT, amt) - prevT) / Math.max(1e-9, pot), allIn) : '';
        const v: Record<string, number> = { b: isW ? 1 : 0 };
        if (b) v[`size_${b}`] = 1;
        for (const ln of [lineOf(s), 'all']) add('bet', `${st}|${ln}|${pl}`, s, v);
      }
      // apply the action
      if (act === 'fold') folded.add(s);
      else if (act === 'check') {
        if (wagers === 0) checked.add(s);
      } else if (act === 'call') {
        tot.set(s, prevT + amt);
        pot += amt;
      } else if (WAGER.has(act)) {
        const now = Math.max(prevT, amt);
        const added = now - prevT;
        if (isW) {
          const toCall = Math.max(0, level - prevT);
          const allIn = act === 'all_in' || act === 'allin';
          wagers += 1;
          const owe: Set<number> = new Set(liveSeats.filter((x: number) => x !== s));
          if (st === 'preflop') {
            const frac = (added - toCall) / Math.max(1e-9, pot + toCall);
            cur = {
              line: 'raise',
              lv: wagers === 1 ? 'facing_open' : wagers === 2 ? 'facing_3bet' : 'facing_4bet+',
              band: pfBand(frac, allIn),
              pl,
              owe,
            };
          } else {
            const line: string =
              wagers >= 2 ? (checked.has(s) ? 'check_raise' : 'raise') : lineOf(s);
            const frac =
              wagers >= 2
                ? (added - toCall) / Math.max(1e-9, pot + toCall)
                : added / Math.max(1e-9, pot);
            cur = { line, band: sizeBand(frac, allIn), pl, owe };
            const shown = wagers === 1 ? h.showdown_reveal?.[who.get(s)!.userId] : null;
            if (shown && shown.length) {
              let value: boolean | null = null;
              try {
                value = classifyOmahaHolding(shown, board.map(boardCard)).value;
              } catch {
                value = null;
              }
              if (value !== null)
                for (const ln of [line, 'all']) add('nv', `${st}|${ln}`, s, { nv: value ? 0 : 1 });
            }
          }
          level = now;
          agg = s;
        }
        tot.set(s, now);
        pot += added;
      }
    }
    prevAgg = agg;
    if (order.filter((x) => !folded.has(x)).length < 2) break;
  }
  return out;
}

type Acc = { n: number; by: Map<string, number>; sum: Record<string, number> };

/** A share with its standard error clustered by player (ratio estimate, linearised). */
function clustered(rows: Map<string, [number, number]>) {
  let n = 0;
  let a = 0;
  for (const [x, y] of rows.values()) {
    n += x;
    a += y;
  }
  const m = rows.size;
  const mean = n > 0 ? a / n : 0;
  let v = 0;
  for (const [x, y] of rows.values()) v += (y - mean * x) ** 2;
  const se = m > 1 && n > 0 ? Math.sqrt((v * m) / (m - 1)) / n : 0;
  return { n, players: m, mean: r4(mean), se: Math.max(r4(se), 0.0001) };
}
const isPopulation = (rows: Map<string, [number, number]>): boolean => {
  let n = 0;
  let top = 0;
  for (const [x] of rows.values()) {
    n += x;
    top = Math.max(top, x);
  }
  return (
    n >= PEOPLE_CELL_MIN_N &&
    rows.size >= PEOPLE_CELL_MIN_PEOPLE &&
    top / n <= PEOPLE_CELL_MAX_SHARE
  );
};
/**
 * WHAT THE TABLE KEEPS APART AND WHAT IT POOLS, with the test of each (law aFittedShadeDeclaresWhatItPools): for every
 * game that has a measured cell, people against the Horses at the same tables (kept apart: they differ) and the two
 * halves of the fit window inside the people cells (pooled: they agree), on the fold share to a postflop wager and on
 * the preflop fold share. Each answer is counted once (the `bet` / `reraise` line at band `all`; position `all`).
 */
export function poolsOf(obs: Iterable<PeopleObservation>, games: readonly string[], mid: number) {
  const MEASURES: { id: string; what: string; pick: (o: PeopleObservation) => boolean }[] = [
    {
      id: 'the fold share to a postflop wager',
      what: 'fold share of first answers to a postflop wager',
      pick: (o) => o.section === 'resp' && /\|(bet|reraise)\|all\|(hu|mw)$/.test(o.key),
    },
    {
      id: 'the preflop fold share',
      what: 'fold share of voluntary preflop decisions',
      pick: (o) => o.section === 'pf' && /\|all\|/.test(o.key),
    },
  ];
  type Rows = Map<string, [number, number]>;
  const acc = new Map<string, Rows>();
  const put = (k: string, o: PeopleObservation) => {
    let rows = acc.get(k);
    if (!rows) acc.set(k, (rows = new Map()));
    const r = rows.get(o.player) ?? [0, 0];
    r[0] += 1;
    r[1] += o.v.fold ?? 0;
    rows.set(o.player, r);
  };
  for (const o of obs) {
    const g = o.key.split('|')[0]!;
    if (!games.includes(g)) continue;
    MEASURES.forEach((m, i) => {
      if (!m.pick(o)) return;
      put(`${g}#${i}#${o.horse ? 'horses' : 'people'}`, o);
      if (!o.horse && o.at !== undefined && Number.isFinite(mid))
        put(`${g}#${i}#${o.at < mid ? 'first' : 'second'}`, o);
    });
  }
  const pools: Record<string, unknown>[] = [];
  for (const g of games)
    MEASURES.forEach((m, i) => {
      const of = (who: string) => acc.get(`${g}#${i}#${who}`);
      const unit = `${m.what}, the answers pooled, standard error clustered by player`;
      const people = of('people');
      const horses = of('horses');
      // a game whose people rows are not a population estimate (the cells' own rule: one person over a third, under
      // 8 people or 40 answers) declares no pool: there is nothing of a population to keep apart or to pool
      if (!people || !isPopulation(people)) return;
      if (horses)
        pools.push({
          what: `${g}: ${m.id}, people and the Horses at the same tables`,
          unit,
          groups: [
            { name: 'people', ...clustered(people) },
            { name: 'Horses at the same tables', ...clustered(horses) },
          ],
          pooled: false,
        });
      const a = of('first');
      const b = of('second');
      if (a && b)
        pools.push({
          what: `${g} people: ${m.id}, the two halves of the fit window`,
          unit,
          groups: [
            { name: 'first half of the window', ...clustered(a) },
            { name: 'second half of the window', ...clustered(b) },
          ],
          pooled: true,
        });
    });
  return pools;
}
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const FIELDS: Record<PeopleObservation['section'], string[]> = {
  resp: ['fold', 'raise'],
  bet: ['b'],
  nv: ['nv'],
  pf: ['fold', 'call', 'raise', 'check'],
  pfresp: ['fold', 'raise'],
  tex: ['fold'],
};
const SIZES = ['small', 'half', 'twothirds', 'pot', 'allin'];

/** The people table of a set of observations (measured cells only), and the Horses' record at the same keys. */
export function peopleTablesOf(
  obs: Iterable<PeopleObservation>,
  meta: { version: string; from: string; to: string; hands: Record<string, number> }
) {
  const acc = { people: new Map<string, Acc>(), horses: new Map<string, Acc>() };
  const ids = { people: new Set<string>(), horses: new Set<string>() };
  const all = [...obs];
  for (const o of all) {
    const part = o.horse ? 'horses' : 'people';
    ids[part].add(o.player);
    const k = `${o.section}#${o.key}`;
    let a = acc[part].get(k);
    if (!a) acc[part].set(k, (a = { n: 0, by: new Map(), sum: {} }));
    a.n += 1;
    a.by.set(o.player, (a.by.get(o.player) ?? 0) + 1);
    for (const [f, x] of Object.entries(o.v)) a.sum[f] = (a.sum[f] ?? 0) + x;
  }
  const sections = Object.keys(FIELDS) as PeopleObservation['section'][];
  const empty = () => Object.fromEntries(sections.map((s) => [s, {} as Record<string, unknown>]));
  const people = empty();
  const horses = empty();
  let thin = 0;
  for (const k of [...acc.people.keys()].sort()) {
    const a = acc.people.get(k)!;
    const [section, key] = k.split('#') as [PeopleObservation['section'], string];
    const top = Math.max(...a.by.values()) / a.n;
    if (
      a.n < PEOPLE_CELL_MIN_N ||
      a.by.size < PEOPLE_CELL_MIN_PEOPLE ||
      top > PEOPLE_CELL_MAX_SHARE
    ) {
      thin += 1;
      continue;
    }
    const cellOf = (x: Acc, players: string) => {
      const c: Record<string, unknown> = { n: x.n, [players]: x.by.size };
      if (players === 'people') c.top = r4(Math.max(...x.by.values()) / x.n);
      for (const f of FIELDS[section]) c[f] = r4((x.sum[f] ?? 0) / x.n);
      if (section === 'bet')
        c.bands = Object.fromEntries(SIZES.map((z) => [z, x.sum[`size_${z}`] ?? 0]));
      return c;
    };
    people[section][key] = cellOf(a, 'people');
    const hz = acc.horses.get(k);
    if (hz) horses[section][key] = cellOf(hz, 'horses');
  }
  const table = {
    version: meta.version,
    schema: 'omaha-math-core-people-tables/v1',
    fitWindow: { from: meta.from, to: meta.to },
    source: {
      pull: 'plo-raw',
      hands: meta.hands,
      people: ids.people.size,
      cellsNotMeasured: thin,
    },
    rule: {
      minN: PEOPLE_CELL_MIN_N,
      minPeople: PEOPLE_CELL_MIN_PEOPLE,
      maxOnePersonShare: PEOPLE_CELL_MAX_SHARE,
      read: 'a people cell is written only when measured; no Horse decision is counted in any cell',
    },
    provenance: {
      resp: 'public_actions',
      bet: 'public_actions',
      nv: 'showdown_only',
      pf: 'public_actions',
      pfresp: 'public_actions',
      tex: 'public_actions',
    },
    keyFormat: {
      resp: 'game|street|line|band|players',
      bet: 'game|street|line|players',
      nv: 'game|street|line',
      pf: 'game|position|level',
      pfresp: 'game|level|band|players',
      tex: 'game|street|texture|players',
    },
    pools: poolsOf(
      all,
      [
        ...new Set(
          Object.values(people).flatMap((c) => Object.keys(c).map((k) => k.split('|')[0]!))
        ),
      ].sort(),
      (Date.parse(meta.from) + Date.parse(meta.to)) / 2
    ),
    people,
  };
  return {
    table,
    horsesRecord: {
      version: `${meta.version}-horses-record`,
      schema: 'omaha-math-core-horses-record/v1',
      what: "the Horses' own play at the keys of the measured people cells of omahaMathCore/peopleTables.v1.json, same hands and window; a record for the populations test and the drift read, loaded by no engine module",
      fitWindow: table.fitWindow,
      accounts: ids.horses.size,
      cells: horses,
    },
  };
}

function main(argv: string[]) {
  const flag = (n: string) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const out = flag('out');
  const version = flag('version') ?? 'omaha-math-core-people-v1';
  const from = flag('from');
  const to = flag('to');
  const pages = argv.filter(
    (a, i) => a.endsWith('.json') && argv[i - 1] !== '--out' && argv[i - 1] !== '--horses-out'
  );
  if (!out || !from || !to || !pages.length)
    throw new Error('usage: --out <file> --version <v> --from <ISO> --to <ISO> <page.json>...');
  const obs: PeopleObservation[] = [];
  const hands: Record<string, number> = {};
  for (const p of pages.sort())
    for (const h of JSON.parse(readFileSync(p, 'utf8')) as RawHand[]) {
      if (!h || (h.gv !== 'plo4' && h.gv !== 'plo5') || h.bomb_pot || h.tournament_id) continue;
      const at = String(h.created_at ?? '');
      if (at && (new Date(at) < new Date(from) || new Date(at) >= new Date(to))) continue;
      hands[h.gv] = (hands[h.gv] ?? 0) + 1;
      for (const o of observationsOfHand(h)) obs.push(o);
    }
  const { table, horsesRecord } = peopleTablesOf(obs, { version, from, to, hands });
  writeFileSync(out, JSON.stringify(table, null, 1) + '\n');
  const horsesOut = flag('horses-out');
  if (horsesOut) writeFileSync(horsesOut, JSON.stringify(horsesRecord, null, 1) + '\n');
  const count = (part: Record<string, Record<string, unknown>>) =>
    Object.fromEntries(Object.entries(part).map(([s, c]) => [s, Object.keys(c).length]));
  console.log(
    JSON.stringify({ hands, people: count(table.people), horses: count(horsesRecord.cells) })
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2));
