/**
 * WHAT PEOPLE DO WITH A FIRST-IN RAISE IN A HOLD'EM TOURNAMENT, MEASURED ON PEOPLE ONLY (lane worker pooled42, 2026-12-25).
 * Writes server/src/engine/HorseHoldemTournamentPeopleOpenAnswers.json. No option reads it yet.
 * Root cause: docs/horse-root-causes.d/the-rest-of-the-pooled-tables-were-never-tested-against-people.md.
 *
 *   node scripts/ops/holdem-tournament-people-open-answer-fit.mjs fit --in <rows.ndjson[.gz]> --out <json> --version <label>
 *        [--from <iso>] [--to <iso>]
 *
 * WHY. HorsePreflopPricedNeverRolled.data.ts holds one fold share for everybody, 0.79 at the people's own mix of nodes; people
 * fold 0.65, and in the big blind 0.38 where it says 0.68.
 *
 * THE ROWS (pull kind nlh-shown, hands with a person seated; no card is read): not All-In-Or-Fold, not a satellite; the first
 * player in raises without going all in; everybody who answers before anyone else puts chips in. One answer a player:
 * fold, call or raise. An answer the clock made (origin forced) is not his and is left out; his seat leaves the hand all the same.
 *
 * THE CELLS: all -> seat (sb, bb, field) -> seat | effective stack -> seat | stack | the raise's size.
 *
 * NO PERSON CARRIES A CELL. His weight is min(his answers, c), c the largest number at which nobody holds more than a
 * fifth of the cell's weight. The share is the weighted mean of the people's own shares, the error has each person one
 * unit. MEASURED: 60 answers, 12 people, an error of 0.07 or less. A measured cell is pulled to its parent with the weight of ten
 * people; one that is not carries its parent's value and says so (own: false). Never a Horse's answer: the Horses at
 * the same nodes are counted beside the table (pools) to show the two differ, and are in no cell.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHand } from './horse-hand-audit-holdem-lib.mjs';
import { rowsOf, sameMean } from './holdem-tournament-raise-defence-people-fit.mjs';

export const DEPTH_EDGES = Object.freeze([15, 30]);
/** A raise to this many big blinds or less is small. */
export const SMALL_OPEN_MAX_BB = 2.25;
export const GATES = Object.freeze({ minN: 60, minPeople: 12, seMax: 0.07, personShareMax: 0.2 });
export const PARENT_PEOPLE = 10;
const ANSWERS = ['fold', 'call', 'raise'];
const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

/** The answers of one hand: { keys (broad to fine), uid, horse, a }. */
export function openAnswersOf(H) {
  if (!H || !H.tour || H.fmt === 'mtt-aof' || H.stage?.satellite) return [];
  const pre = H.decisions.filter((d) => d.street === 'preflop');
  const i = pre.findIndex((d) => d.kind !== 'fold');
  const open = pre[i];
  if (!open || open.kind !== 'raise' || open.allInAfter) return [];
  const total = (d) => d.stack + d.streetBet;
  const size = open.to / H.bb <= SMALL_OPEN_MAX_BB + 1e-9 ? 'small' : 'big';
  const out = [];
  for (const d of pre.slice(i + 1)) {
    if (d.seat === open.seat) break;
    const s = H.seats.get(d.seat);
    const seat = d.seat === H.sbSeat ? 'sb' : d.seat === H.bbSeat ? 'bb' : 'field';
    const eff = Math.min(total(d), total(open)) / H.bb;
    const depth = DEPTH_EDGES.filter((e) => eff >= e).length;
    const a = d.kind === 'bet' ? 'raise' : d.kind;
    if (ANSWERS.includes(a))
      out.push({
        keys: ['all', seat, `${seat}|${depth}`, `${seat}|${depth}|${size}`],
        uid: s.uid,
        horse: s.horse,
        a,
      });
    if (d.kind !== 'fold') break;
  }
  return out;
}

/** The largest weight a person may have so that nobody holds over `share` of the cell; null with too few people. */
export function personCap(counts, share = GATES.personShareMax) {
  if (counts.length * share < 1 - 1e-12) return null;
  const max = Math.max(...counts);
  const holds = (c) =>
    Math.min(max, c) <= share * counts.reduce((a, n) => a + Math.min(n, c), 0) + 1e-12;
  if (holds(max)) return max;
  let lo = 0;
  let hi = max;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (holds(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The shares of one cell, people capped. */
export function cellOf(rows) {
  const by = new Map();
  for (const r of rows) {
    const c = by.get(r.uid) ?? { n: 0, fold: 0, call: 0, raise: 0 };
    c.n += 1;
    c[r.a] += 1;
    by.set(r.uid, c);
  }
  const people = [...by.values()];
  const cap = people.length ? personCap(people.map((c) => c.n)) : null;
  if (!cap)
    return { n: rows.length, players: people.length, p: null, se: null, eff: 0, topWeight: null };
  const w = people.map((c) => Math.min(c.n, cap));
  const W = w.reduce((a, b) => a + b, 0);
  const p = Object.fromEntries(
    ANSWERS.map((a) => [a, people.reduce((t, c, i) => t + (w[i] * c[a]) / c.n, 0) / W])
  );
  const G = people.length;
  const ss = people.reduce((t, c, i) => t + (w[i] * (c.fold / c.n - p.fold)) ** 2, 0);
  return {
    n: rows.length,
    players: G,
    topWeight: Math.max(...w) / W,
    p,
    se: Math.sqrt((ss * G) / (G - 1)) / W,
    eff: (W * W) / w.reduce((a, b) => a + b * b, 0),
  };
}

export function fit(rows, version, { from = null, to = null } = {}) {
  const source = { kind: 'nlh-shown', hands: 0, from: null, to: null, peopleAnswers: 0 };
  const seen = new Set();
  const P = [];
  const horses = [];
  for (const row of rows) {
    const H = parseHand(row);
    if (!H || !H.tour || seen.has(H.id)) continue;
    const ts = new Date(H.ts).toISOString();
    if ((from && ts < from) || (to && ts >= to)) continue;
    seen.add(H.id);
    const got = openAnswersOf(H);
    if (!got.length) continue;
    source.hands += 1;
    if (source.from === null || ts < source.from) source.from = ts;
    if (source.to === null || ts > source.to) source.to = ts;
    for (const a of got) (a.horse ? horses : P).push(a);
  }
  source.peopleAnswers = P.length;
  const cells = {};
  for (let level = 0; level < 4; level++) {
    // grouped by hand: Map.groupBy needs Node 21, and the hosted unit tests run an older Node
    const groups = new Map();
    for (const r of P) {
      const key = r.keys[level];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const key of [...groups.keys()].sort()) {
      const rs = groups.get(key);
      const c = cellOf(rs);
      const own =
        c.p !== null && c.n >= GATES.minN && c.players >= GATES.minPeople && c.se <= GATES.seMax;
      const parent = level === 0 ? null : cells[rs[0].keys[level - 1]].value;
      if (level === 0 && !own) throw new Error('the top cell is not measured: no table');
      const value = !own
        ? parent
        : parent === null
          ? c.p
          : Object.fromEntries(
              ANSWERS.map((a) => [
                a,
                (c.eff * c.p[a] + PARENT_PEOPLE * parent[a]) / (c.eff + PARENT_PEOPLE),
              ])
            );
      cells[key] = {
        value,
        own,
        measured: c.p,
        n: c.n,
        players: c.players,
        topWeight: c.topWeight,
        se: c.se,
      };
    }
  }
  const r3 = (o) => o && Object.fromEntries(ANSWERS.map((a) => [a, round(o[a])]));
  for (const c of Object.values(cells)) {
    c.value = r3(c.value);
    c.measured = r3(c.measured);
    c.se = c.se === null ? null : round(c.se);
    c.topWeight = c.topWeight === null ? null : round(c.topWeight);
  }
  const pools = ['sb', 'bb', 'field'].flatMap((seat) => {
    const sides = [
      ['people', P],
      ['Horses at the same tables', horses],
    ].map(([name, rs]) => ({ name, c: cellOf(rs.filter((r) => r.keys[1] === seat)) }));
    if (sides.some((x) => !x.c.p || !(x.c.se > 0))) return [];
    const groups = sides.map(({ name, c }) => ({
      name,
      n: c.n,
      players: c.players,
      mean: round(c.p.fold),
      se: round(c.se),
    }));
    return [
      {
        what: `the fold to a first-in raise, ${seat}: people and Horses, kept apart (no Horse answer is in a cell)`,
        unit: 'fold share, a player at most a fifth of the weight, standard error over players',
        groups,
        p: round(sameMean(groups)),
        pooled: false,
      },
    ];
  });
  return {
    version,
    note: "Hold'em tournaments (not All-In-Or-Fold, no satellite): what PEOPLE do with a first-in raise that is not all in, before anyone else has put chips in. value = fold / call / raise to read (a measured cell pulled to its parent with the weight of ten people, else the parent's); measured = the cell's own shares, nobody over a fifth of the weight; own: false = under 60 answers, under 12 people or an error over 0.07. Answers the clock made are left out: a seat that is away folds. Keys: seat (sb, bb, field) | effective stack (0 under 15 big blinds, 1 to 30, 2 over) | the raise (small: 2.25 big blinds or less). Generated by scripts/ops/holdem-tournament-people-open-answer-fit.mjs; do not edit by hand. No option reads it.",
    source,
    depthEdges: [...DEPTH_EDGES],
    smallOpenMaxBB: SMALL_OPEN_MAX_BB,
    gates: { ...GATES },
    parentPeople: PARENT_PEOPLE,
    pools: pools.filter((x) => x.p < 0.05),
    cells,
  };
}

/** One number per measured cell, for the drift read. */
export function openAnswerCells(t) {
  return Object.fromEntries(
    Object.entries(t?.cells ?? {})
      .filter(([, c]) => c?.own === true)
      .map(([k, c]) => [`cells:${k}`, { value: c.measured.fold, n: c.n }])
  );
}

function main([cmd, ...rest]) {
  const known = ['--in', '--out', '--version', '--from', '--to'];
  const f = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!known.includes(rest[i]) || rest[i + 1] === undefined) {
      console.error(`unknown or incomplete argument: ${rest[i]}`);
      return 64;
    }
    f[rest[i].slice(2)] = rest[i + 1];
  }
  if (cmd !== 'fit' || !f.in || !f.out || !f.version) {
    console.error(
      'usage: fit --in <rows.ndjson[.gz]> --out <json> --version <label> [--from] [--to]'
    );
    return 64;
  }
  const iso = (x) => (x ? new Date(x).toISOString() : null);
  const t = fit(rowsOf(f.in), f.version, { from: iso(f.from), to: iso(f.to) });
  writeFileSync(f.out, JSON.stringify(t, null, 2) + '\n');
  const all = Object.values(t.cells);
  console.log(
    `people's answers to an open: ${t.source.peopleAnswers} answers, ${t.source.hands} hands, ${all.length} cells, ${all.filter((c) => c.own).length} measured`
  );
  return 0;
}
if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href)
  process.exit(main(process.argv.slice(2)));
