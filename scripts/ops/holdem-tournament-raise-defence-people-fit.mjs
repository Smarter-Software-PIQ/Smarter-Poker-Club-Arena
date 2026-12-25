/**
 * THE HOLD'EM TOURNAMENT RAISE-DEFENCE PRIORS, MEASURED ON PEOPLE ONLY (PLO/NLH lane worker jamrole36, 2026-12-25).
 * Writes server/src/engine/HorseHoldemTournamentRaiseDefencePeoplePriors.json, the people-only successor of
 * HorseHoldemTournamentRaiseDefencePriors.data.ts. No option reads it yet.
 * Root cause: docs/horse-root-causes.d/a-pooled-fit-priced-people-with-the-horses-own-play.md.
 *
 *   node scripts/ops/holdem-tournament-raise-defence-people-fit.mjs fit --in <rows.ndjson[.gz]> --out <json> --version <label>
 *
 * WHY. The stored priors were fitted on every player of every hand (server/scripts/holdem-tournament-raise-defence-fit.ts,
 * "people and Horses alike"). About nine observations in ten were a Horse's, so each cell is what HORSES do, and the
 * options that read it price PEOPLE's opens, re-raises, calls and folds with it. People differ beyond two standard
 * errors in 68 of 110 cells (first-in heads-up raise at 20 to 30 big blinds: stored 0.808, people 0.176 +/- 0.029).
 *
 * THE PULL (kind nlh-shown of horse-measured-table-pull.mjs) is the hand audit's own SELECT on hands with a person
 * seated: public actions and who is a Horse. No card is read here.
 *
 * THE CELLS are the stored table's own nodes and buckets (the same keys), each counted on PEOPLE's decisions only:
 *   open / openJam | players behind (hu, 1, 2, 3, 4, 5+) | depth      first in: the non-all-in raise share, the all-in share
 *   threeBet / threeBetJam | depth        facing one non-all-in open, no caller: the non-all-in and the all-in re-raise share
 *   overcall / squeeze | depth            facing one non-all-in open and one caller: the call share, the re-raise share
 *   fourBet / fourBetJam | depth          the opener facing one non-all-in 3-bet, heads-up: the 4-bet shares
 *   openFoldToJam | hu or ring | price    the opener facing one all-in re-raise, heads-up: the fold share by his price
 *   threeBetFoldToJam | price             the 3-bettor facing the opener's all-in 4-bet, heads-up: the fold share
 * Depth buckets (effective big blinds): <10, 10-15, 15-20, 20-30, 30-50, 50+. Price buckets (required equity of the
 * call): <30%, 30-35, 35-40, 40-45, 45%+.
 *
 * EACH PERSON IS ONE UNIT OF THE ERROR (se clustered by player). A cell is MEASURED only with MIN_N answers from
 * MIN_PLAYERS people and no person over a third of them. A cell that is not measured carries its counts and
 * measured: false: a reader falls back to the stored prior there and says so. No neighbour is borrowed and nothing is
 * shrunk toward a Horse number: the table pools nothing across the two populations.
 *
 * THE HORSES AT THE SAME TABLES ARE COUNTED BESIDE EACH CELL (horses: { p, n }) AND NEVER MIXED IN. pools records, per
 * family, the test that people and Horses differ at the same nodes (only cells both answered, the Horses' cells
 * weighted to the people's mix of cells; kept apart: p < 0.05). A family with no such evidence at the family
 * level is tested short (under 15 big blinds) and deep apart; where neither differs no claim is made
 * (noPopulationEvidence), and the cells are still people's own.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseHand, playersBehind } from './horse-hand-audit-holdem-lib.mjs';

export const DEPTH_EDGES = Object.freeze([10, 15, 20, 30, 50]);
export const PRICE_EDGES = Object.freeze([0.3, 0.35, 0.4, 0.45]);
export const BEHIND_GROUPS = Object.freeze(['hu', '1', '2', '3', '4', '5+']);
export const MIN_N = 40;
export const MIN_PLAYERS = 8;
export const ONE_PLAYER_SHARE_MAX = 1 / 3;
export const FAMILIES = Object.freeze([
  'open',
  'openJam',
  'threeBet',
  'threeBetJam',
  'overcall',
  'squeeze',
  'fourBet',
  'fourBetJam',
  'openFoldToJam',
  'threeBetFoldToJam',
]);
const DEPTH_FAMILIES = new Set(FAMILIES.filter((f) => !f.endsWith('FoldToJam')));
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
const bucket = (x, edges) => {
  let i = 0;
  while (i < edges.length && x >= edges[i]) i++;
  return i;
};

export function rowsOf(file) {
  const buf = readFileSync(file);
  const text = file.endsWith('.gz') ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return text
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}

/** Every answer one hand gives: { key, horse, uid, y }. Public actions only; who is a Horse only sorts the answer. */
export function answersOf(H) {
  const out = [];
  if (!H || !H.tour || H.fmt === 'mtt-aof') return out;
  const dealt = H.seats.size;
  const raises = [];
  let callers = 0;
  let limpers = 0;
  const acted = new Set();
  const note = (key, s, y) => out.push({ key, horse: s.horse, uid: s.uid, y: y ? 1 : 0 });
  for (const d of H.decisions) {
    if (d.street !== 'preflop') break;
    const s = H.seats.get(d.seat);
    const tot = d.stack + d.streetBet;
    const others = d.opp.map((o) => o.stack + o.streetBet);
    const eff = Math.min(tot, Math.max(0, ...others)) / H.bb;
    const db = bucket(eff, DEPTH_EDGES);
    const isRaise = d.kind === 'raise' || d.kind === 'bet';
    const jam = isRaise && d.allInAfter;
    const call = d.C > 0 ? Math.min(d.C, d.stack) : 0;
    const price = call > 0 ? call / (d.P + call) : 0;
    if (raises.length === 0 && limpers === 0 && d.C <= H.bb + 1e-9 && !acted.has(d.seat)) {
      const nb = playersBehind(H, d.seat);
      const g = dealt === 2 ? 'hu' : nb >= 5 ? '5+' : String(nb);
      if (BEHIND_GROUPS.includes(g)) {
        note(`open|${g}|${db}`, s, isRaise && !jam);
        note(`openJam|${g}|${db}`, s, jam);
      }
    } else if (raises.length === 1 && !raises[0].allIn && !acted.has(d.seat) && limpers === 0) {
      if (callers === 0) {
        note(`threeBet|${db}`, s, isRaise && !jam);
        note(`threeBetJam|${db}`, s, jam);
      } else if (callers === 1) {
        note(`overcall|${db}`, s, d.kind === 'call');
        note(`squeeze|${db}`, s, isRaise);
      }
    } else if (
      raises.length === 2 &&
      raises[0].seat === d.seat &&
      !raises[0].allIn &&
      callers === 0 &&
      d.nLive === 2
    ) {
      if (!raises[1].allIn) {
        note(`fourBet|${db}`, s, isRaise && !jam);
        note(`fourBetJam|${db}`, s, jam);
      } else
        note(
          `openFoldToJam|${dealt === 2 ? 'hu' : 'ring'}|${bucket(price, PRICE_EDGES)}`,
          s,
          d.kind === 'fold'
        );
    } else if (
      raises.length === 3 &&
      raises[1].seat === d.seat &&
      !raises[1].allIn &&
      raises[2].seat === raises[0].seat &&
      raises[2].allIn &&
      d.nLive === 2
    )
      note(`threeBetFoldToJam|${bucket(price, PRICE_EDGES)}`, s, d.kind === 'fold');
    if (isRaise) raises.push({ seat: d.seat, allIn: d.allInAfter });
    else if (d.kind === 'call') {
      if (raises.length === 0) limpers++;
      else callers++;
    }
    acted.add(d.seat);
  }
  return out;
}

/** Share, answers, players, the largest player's share and the error with each player one unit. */
export function clustered(obs) {
  const n = obs.length;
  if (n === 0) return { n: 0, p: null, se: null, players: 0, topWeight: null };
  const p = obs.reduce((a, x) => a + x.y, 0) / n;
  const g = new Map();
  for (const x of obs) {
    const c = g.get(x.uid) ?? [0, 0];
    c[0] += x.y;
    c[1] += 1;
    g.set(x.uid, c);
  }
  let ss = 0;
  let top = 0;
  for (const [y, m] of g.values()) {
    ss += (y - p * m) ** 2;
    top = Math.max(top, m);
  }
  const G = g.size;
  return {
    n,
    p,
    se: G > 1 ? Math.sqrt((ss * G) / (G - 1)) / n : null,
    players: G,
    topWeight: top / n,
  };
}

/** Upper tail of a chi-square on (groups - 1) degrees: the p of "the groups share one mean" (the pooling law's own). */
export function sameMean(groups) {
  const w = groups.map((g) => 1 / g.se ** 2);
  const total = w.reduce((a, b) => a + b, 0);
  const mu = groups.reduce((a, g, i) => a + w[i] * g.mean, 0) / total;
  const x = groups.reduce((a, g, i) => a + w[i] * (g.mean - mu) ** 2, 0) / 2;
  const a = (groups.length - 1) / 2;
  if (!(x > 0)) return 1;
  if (x > 200) return 0;
  let g = Number.isInteger(a) ? 1 : Math.sqrt(Math.PI);
  for (let k = Number.isInteger(a) ? 1 : 0.5; k <= a; k++) g *= k;
  let term = Math.exp(-x) * (x ** a / g);
  let sum = term;
  for (let i = 1; i < 2000 && term > 1e-14 * sum; i++) {
    term *= x / (a + i);
    sum += term;
  }
  return Math.max(0, 1 - sum);
}

/** A weighted share with each player one unit of the error (weights sum to 1). */
export function weightedClustered(obs) {
  const mean = obs.reduce((a, x) => a + x.w * x.y, 0);
  const g = new Map();
  for (const x of obs) g.set(x.uid, (g.get(x.uid) ?? 0) + x.w * (x.y - mean));
  let ss = 0;
  for (const v of g.values()) ss += v * v;
  const G = g.size;
  return { n: obs.length, mean, se: G > 1 ? Math.sqrt((ss * G) / (G - 1)) : null, players: G };
}

/**
 * People v the Horses at the SAME NODES: only cells both answered, and the Horses' cells weighted to the people's
 * mix of cells (direct standardisation), so that a difference is a difference in play and not in which seats and
 * depths each side happened to sit in. Null: too few people, or an error that cannot be estimated.
 */
function populationPool(what, cellList) {
  const both = cellList.filter((c) => c.P.length > 0 && c.H.length > 0);
  const nP = both.reduce((a, c) => a + c.P.length, 0);
  if (nP === 0) return null;
  const a = weightedClustered(both.flatMap((c) => c.P.map((x) => ({ ...x, w: 1 / nP }))));
  const b = weightedClustered(
    both.flatMap((c) => c.H.map((x) => ({ ...x, w: c.P.length / nP / c.H.length })))
  );
  const groups = [
    { name: 'people', n: a.n, mean: round(a.mean, 4), se: a.se === null ? 0 : round(a.se, 4) },
    {
      name: "Horses at the same tables, weighted to the people's cells",
      n: b.n,
      mean: round(b.mean, 4),
      se: b.se === null ? 0 : round(b.se, 4),
    },
  ];
  if (!(groups[0].se > 0) || !(groups[1].se > 0) || a.players < MIN_PLAYERS) return null;
  const p = sameMean(groups);
  return { what, unit: 'player', groups, p: round(p, 4), pooled: false };
}

/** The table. rows: hand rows of the nlh-shown pull. */
export function fit(rows, version) {
  const source = {
    kind: 'nlh-shown',
    hands: 0,
    from: null,
    to: null,
    peopleAnswers: 0,
    horseAnswers: 0,
  };
  const seen = new Set();
  const byKey = new Map();
  for (const row of rows) {
    let H;
    try {
      H = parseHand(row);
    } catch {
      H = null;
    }
    if (!H || !H.tour || H.fmt === 'mtt-aof' || seen.has(H.id)) continue;
    seen.add(H.id);
    source.hands += 1;
    const ts = new Date(H.ts).toISOString();
    if (source.from === null || ts < source.from) source.from = ts;
    if (source.to === null || ts > source.to) source.to = ts;
    for (const a of answersOf(H)) {
      let c = byKey.get(a.key);
      if (!c) byKey.set(a.key, (c = { P: [], H: [] }));
      (a.horse ? c.H : c.P).push(a);
      if (a.horse) source.horseAnswers += 1;
      else source.peopleAnswers += 1;
    }
  }
  const cells = {};
  for (const key of [...byKey.keys()].sort()) {
    const c = byKey.get(key);
    const a = clustered(c.P);
    const h = clustered(c.H);
    if (a.n === 0) continue;
    cells[key] = {
      p: round(a.p, 4),
      n: a.n,
      players: a.players,
      topWeight: round(a.topWeight, 4),
      se: a.se === null ? null : round(a.se, 4),
      measured:
        a.n >= MIN_N &&
        a.players >= MIN_PLAYERS &&
        a.topWeight <= ONE_PLAYER_SHARE_MAX &&
        a.se !== null,
      horses: { p: h.n > 0 ? round(h.p, 4) : null, n: h.n },
    };
  }
  const pools = [];
  const noPopulationEvidence = [];
  const of = (fam, pick) =>
    [...byKey.entries()]
      .filter(([key]) => {
        const parts = key.split('|');
        return parts[0] === fam && pick(Number(parts[parts.length - 1]));
      })
      .map(([, c]) => c);
  const SAY = {
    open: 'the first-in non-all-in raise share',
    openJam: 'the first-in all-in share',
    threeBet: 'the non-all-in re-raise share facing one open',
    threeBetJam: 'the all-in re-raise share facing one open',
    overcall: 'the call share facing one open and one caller',
    squeeze: 'the re-raise share facing one open and one caller',
    fourBet: "the opener's non-all-in 4-bet share facing a 3-bet",
    fourBetJam: "the opener's all-in 4-bet share facing a 3-bet",
    openFoldToJam: "the opener's fold share facing an all-in re-raise",
    threeBetFoldToJam: "the 3-bettor's fold share facing the opener's all-in 4-bet",
  };
  for (const fam of FAMILIES) {
    const whole = populationPool(
      `${SAY[fam]}: people v the Horses at the same tables (every cell of ${fam})`,
      of(fam, () => true)
    );
    if (whole && whole.p < 0.05) {
      pools.push(whole);
      continue;
    }
    let any = false;
    if (DEPTH_FAMILIES.has(fam))
      for (const [label, pick] of [
        ['under 15 big blinds', (b) => b <= 1],
        ['15 big blinds or more', (b) => b >= 2],
      ]) {
        const part = populationPool(
          `${SAY[fam]}, ${label}: people v the Horses at the same tables`,
          of(fam, pick)
        );
        if (part && part.p < 0.05) {
          pools.push(part);
          any = true;
        }
      }
    if (!any) noPopulationEvidence.push(fam);
  }
  return {
    version,
    note: "NLH tournaments (not All-In-Or-Fold), preflop, PEOPLE's decisions only, on hands with a person seated: the raise-defence nodes of HorseHoldemTournamentRaiseDefencePriors.data.ts under the same keys (family | players behind or hu/ring | depth or price bucket). p = people's share, n = their answers, players = the people who gave them, topWeight = the largest person's share of the answers, se = the error with each person one unit. measured: false = under 40 answers, under 8 people or one person over a third: a reader falls back to the stored prior there. horses = the Horses at the same tables at the same node, counted beside the cell and never mixed in. pools: per family, the test that people and Horses differ (kept apart). Generated by scripts/ops/holdem-tournament-raise-defence-people-fit.mjs; do not edit by hand. No option reads this table yet.",
    source,
    depthEdges: [...DEPTH_EDGES],
    priceEdges: [...PRICE_EDGES],
    gates: {
      minN: MIN_N,
      minPlayers: MIN_PLAYERS,
      onePlayerShareMax: round(ONE_PLAYER_SHARE_MAX, 4),
    },
    pools,
    noPopulationEvidence,
    cells,
  };
}

/** One number per MEASURED cell for the drift read. */
export function raiseDefencePeopleCells(t) {
  return Object.fromEntries(
    Object.entries(t?.cells ?? {})
      .filter(([, c]) => c?.measured === true && typeof c.p === 'number')
      .map(([k, c]) => [`cells:${k}`, { value: c.p, n: c.n }])
  );
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const known = new Set(['--in', '--out', '--version']);
  for (let i = 0; i < rest.length; i += 2)
    if (!known.has(rest[i]) || rest[i + 1] === undefined) {
      console.error(`unknown or incomplete argument: ${rest[i]}`);
      return 64;
    }
  const flag = (name) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : null;
  };
  if (cmd !== 'fit' || !flag('in') || !flag('out') || !flag('version')) {
    console.error('usage: fit --in <rows.ndjson[.gz]> --out <json> --version <label>');
    return 64;
  }
  const table = fit(rowsOf(flag('in')), flag('version'));
  writeFileSync(flag('out'), JSON.stringify(table, null, 2) + '\n');
  const m = Object.values(table.cells).filter((c) => c.measured).length;
  console.log(
    `raise-defence people priors: ${table.source.hands} hands read, ${table.source.peopleAnswers} answers by people (${table.source.horseAnswers} by Horses beside them, never mixed in), ${Object.keys(table.cells).length} cells, ${m} measured, ${table.pools.length} population tests kept apart, no evidence in ${table.noPopulationEvidence.join(', ') || 'none'}`
  );
  return 0;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href)
  main(process.argv.slice(2)).then(
    (c) => process.exit(c),
    (e) => {
      console.error(e);
      process.exit(70);
    }
  );
