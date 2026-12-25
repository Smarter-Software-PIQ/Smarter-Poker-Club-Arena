/**
 * WHAT AN ALL-IN 4-BET HOLDS IN NLH TOURNAMENTS AT 25 TO 40 BIG BLINDS, MEASURED ON PEOPLE'S SHOWN HANDS (PLO/NLH lane
 * worker nlh32, 2026-12-25). Feeds server/src/engine/HorseHoldemTournamentAllInFourBetRange.json, read by
 * holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange (HorseHoldemTournamentThreeBettorAllInFourBet.ts).
 * Root cause: docs/horse-root-causes.d/a-three-bettor-facing-an-all-in-four-bet-had-no-price-above-25-bb.md.
 *
 *   node scripts/ops/holdem-tournament-all-in-four-bet-range-fit.mjs fit --in <rows.ndjson[.gz]> --out <json> --version <label>
 *
 * The pull (kind nlh-shown of horse-measured-table-pull.mjs) is the hand audit's own SELECT on hands with a person
 * seated: public actions, and hole cards only of showdown entries with mucked = false.
 *
 * THE NODE: a No Limit Hold'em tournament hand (not All-In-Or-Fold, not a satellite); the third preflop raise (the
 * 4-bet) is made ALL IN by a PERSON, over anyone's 3-bet, as the opener or cold; effective depth = the smaller of his
 * chips and the 3-bettor's chips at the start of the street, in big blinds, above 25 and at most 40.
 * THE HAND IS READ ONLY WHERE IT IS UNSELECTED: every decision of the hand is preflop, the board ran out (five cards)
 * and his cards are a showdown entry with mucked = false. An all-in that is called is shown whatever it holds, so these
 * hands are the range of the all-in 4-bets that got called by anyone; the caller chooses on his own cards, not on the
 * 4-bettor's. A hand shown after postflop play is never read. Each person is one unit of the error.
 *
 * A HORSE'S 4-BET IS COUNTED (source.horseFourBets) AND NEVER READ: the table is what people do, applied by the option
 * to every 4-bettor with no label.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseHand } from './horse-hand-audit-holdem-lib.mjs';
import { classOf, className } from './horse-hand-audit-holdem-eval.mjs';

export const DEPTH_ABOVE_BB = 25;
export const DEPTH_AT_MOST_BB = 40;
/** The three groups the drift read follows (shares of the shown hands). */
export const PREMIUM = Object.freeze(['AA', 'KK', 'QQ', 'AKs', 'AKo']);
export const MEDIUM = Object.freeze([
  'JJ',
  'TT',
  '99',
  '88',
  '77',
  'AQs',
  'AQo',
  'AJs',
  'AJo',
  'KQs',
  'ATs',
]);
export const groupOf = (cls) =>
  PREMIUM.includes(cls) ? 'premium' : MEDIUM.includes(cls) ? 'medium' : 'other';
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

export function rowsOf(file) {
  const buf = readFileSync(file);
  const text = file.endsWith('.gz') ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return text
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}

/** The all-in 4-bet of one parsed hand at the node, or null: { person, uid, depthBB, cls (null where not read) }. */
export function allInFourBetOf(H) {
  if (!H || !H.tour || H.fmt === 'mtt-aof' || H.stage?.satellite === true) return null;
  const raises = [];
  for (const d of H.decisions) {
    if (d.street !== 'preflop') break;
    if (d.kind !== 'raise' && d.kind !== 'bet') continue;
    const total = d.stack + d.streetBet;
    if (raises.length === 2) {
      if (!d.allInAfter) return null;
      const depthBB = Math.min(total, raises[1].total) / H.bb;
      if (!(depthBB > DEPTH_ABOVE_BB) || !(depthBB <= DEPTH_AT_MOST_BB)) return null;
      const s = H.seats.get(d.seat);
      if (!s) return null;
      let cls = null;
      if (!s.horse) {
        const preflopOnly = H.decisions.every((x) => x.street === 'preflop');
        const entry = [...H.sd.values()].find((x) => x.uid === s.uid);
        const cards = H.shown.get(s.uid);
        if (preflopOnly && (H.board ?? []).length === 5 && cards && entry && !entry.mucked)
          cls = className(classOf(cards[0], cards[1]));
      }
      return { person: !s.horse, uid: s.uid, depthBB, cls };
    }
    raises.push({ seat: d.seat, total });
  }
  return null;
}

/** Share of a group among the shown hands, error clustered by person (ratio estimator). */
function groupCell(shown, group) {
  const n = shown.length;
  if (n === 0) return { rate: null, n: 0, players: 0, topWeight: null, se: null };
  const per = new Map();
  for (const h of shown) {
    const c = per.get(h.uid) ?? [0, 0];
    c[0] += groupOf(h.cls) === group ? 1 : 0;
    c[1] += 1;
    per.set(h.uid, c);
  }
  const rate = shown.filter((h) => groupOf(h.cls) === group).length / n;
  let ss = 0;
  let top = 0;
  for (const [y, m] of per.values()) {
    ss += (y - rate * m) ** 2;
    top = Math.max(top, m);
  }
  const g = per.size;
  return {
    rate: round(rate, 4),
    n,
    players: g,
    topWeight: round(top / n, 4),
    se: g > 1 ? round(Math.sqrt((ss * g) / (g - 1)) / n, 4) : null,
  };
}

export function fit(rows, version) {
  const shown = [];
  const source = { hands: 0, fourBets: 0, horseFourBets: 0, shown: 0, from: null, to: null };
  const seen = new Set();
  for (const row of rows) {
    let H = null;
    try {
      H = parseHand(row);
    } catch {
      H = null;
    }
    if (!H || seen.has(H.id)) continue;
    seen.add(H.id);
    source.hands += 1;
    const ts = new Date(H.ts).toISOString();
    if (source.from === null || ts < source.from) source.from = ts;
    if (source.to === null || ts > source.to) source.to = ts;
    const fb = allInFourBetOf(H);
    if (!fb) continue;
    if (!fb.person) {
      source.horseFourBets += 1;
      continue;
    }
    source.fourBets += 1;
    if (fb.cls !== null) shown.push({ uid: fb.uid, cls: fb.cls });
  }
  source.shown = shown.length;
  const classes = {};
  for (const h of shown) classes[h.cls] = (classes[h.cls] ?? 0) + 1;
  const per = new Map();
  for (const h of shown) per.set(h.uid, (per.get(h.uid) ?? 0) + 1);
  return {
    version,
    note: "NLH tournaments (not All-In-Or-Fold, not a satellite), preflop: the hand classes of people's ALL-IN 4-bets (the third raise, over anyone's 3-bet) at an effective depth above 25 and at most 40 big blinds, read only where the money went in preflop and the hand was shown (mucked = false). classes: shown hands by class (the range the option reads, each class spread over its combos). cells: the share of three groups among them, error clustered by person. A Horse's 4-bet is counted and never read.",
    source,
    depth: { aboveBB: DEPTH_ABOVE_BB, atMostBB: DEPTH_AT_MOST_BB },
    people: {
      players: per.size,
      topShare: shown.length > 0 ? round(Math.max(...per.values()) / shown.length, 4) : null,
    },
    classes: Object.fromEntries(
      Object.keys(classes)
        .sort()
        .map((k) => [k, classes[k]])
    ),
    cells: {
      premium: groupCell(shown, 'premium'),
      medium: groupCell(shown, 'medium'),
      other: groupCell(shown, 'other'),
    },
  };
}

/** One number per cell for the drift read: the share of each group among the shown all-in 4-bets. */
export function allInFourBetRangeCells(t) {
  return Object.fromEntries(
    Object.entries(t?.cells ?? {})
      .filter(([, c]) => typeof c?.rate === 'number')
      .map(([k, c]) => [`cells:${k}`, { value: c.rate, n: c.n }])
  );
}

async function main(argv) {
  const [cmd, ...rest] = argv;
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
  console.log(
    `all-in 4-bet range: ${table.source.hands} hands read, ${table.source.fourBets} people's all-in 4-bets at the node, ${table.source.shown} shown from ${table.people.players} people (largest share ${table.people.topShare}); ${table.source.horseFourBets} by Horses counted, not read`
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
