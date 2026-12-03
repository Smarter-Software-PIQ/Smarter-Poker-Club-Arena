#!/usr/bin/env node
/**
 * NLH HEADS-UP TURN AND RIVER RAISES BY PEOPLE: WHAT THE RAISE WAS, MEASURED (PLO-OWNER lead-14 lane NLH2SIDE,
 * 2026-12-03; owner rules: no blanket rules, the opponent's own record -> people -> equilibrium). Feeds
 * server/src/engine/HorseHoldemFacingRaisePeoplePriorTables.json (HorseHoldemFacingWagerTwoSided.ts, option
 * holdemFacingWagerIsPricedBothWays, default OFF).
 *
 *   fit --in <dir[,dir...]> --out <tables.json> --version <label>
 *
 * Input: folders of *.ndjson.gz chunks of the Hold'em hand audit's own SELECT (horse-hand-audit-holdem-lib.mjs
 * buildHandsSql): public actions, and hole cards ONLY of hands shown at showdown. No unshown card is read.
 *
 * One row per RAISE by a PERSON (profiles.is_horse false and not a Horse policy action) of the FIRST bet of a heads-up
 * turn or river (the street's second wager, made by the other player). Counted when the public record says what it was:
 *   shown   his cards were shown: the region of his hand on the street's board (four cards on the turn, five on the
 *           river) among every other two-card holding (holdem-people-facing-bet-prior-fit.mjs regions)
 *   mucked  he reached the showdown and did not show: river lower middle; turn spread over the turn regions of the
 *           holdings that lose to the one shown winning hand (lower middle when no single winner was shown)
 *   gaveUp  a turn raise: he checked the river and folded to a bet: bottom
 * A raise the bettor folded to, or one that won later without a showdown, is not counted (its cards are unknown).
 * Cells (counts [nut, strong, good, upper middle, lower middle, bottom]): raise|<fmt>|<street>|<pot> with 'all' pooled.
 * ownShown: the between-raiser prior strength of the not-top share (one-way ANOVA intraclass correlation).
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseHand } from './horse-hand-audit-holdem-lib.mjs';
import {
  MUCKED_REGION,
  REGION_FROM,
  TOP_REGIONS,
  muckSpreadOf,
  percentileOnBoard,
  regionOf,
  shownStrengthOf,
} from './holdem-people-facing-bet-prior-fit.mjs';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
};

/** The raises of one parsed hand: [{ uid, fmt, street, pot, region, spread, hidden }] (region null: not counted). */
export function raisesOf(H) {
  const ds = H.decisions;
  const out = [];
  const wagers = (st) =>
    ds.filter((e) => e.street === st && (e.kind === 'bet' || e.kind === 'raise'));
  const pre = wagers('preflop').length;
  const pot = pre === 0 ? 'limped' : pre === 1 ? 'single' : 'reraised';
  for (const street of ['turn', 'river']) {
    const w = wagers(street);
    if (w.length < 2) continue;
    const [first, second] = w;
    if (first.kind !== 'bet' || first.opp.length !== 1) continue;
    if (second.kind !== 'raise' || second.seat === first.seat || second.opp.length !== 1) continue;
    const seat = H.seats.get(second.seat);
    if (!seat || seat.horse || second.origin === 'horse_policy') continue;
    const n = street === 'turn' ? 4 : 5;
    const shown = H.shown.get(seat.uid);
    const sd = H.sd.get(second.seat);
    let region = null;
    let spread = null;
    let hidden = null;
    if (shown && H.board.length >= n) {
      region = regionOf(percentileOnBoard(H.board.slice(0, n), shown[0], shown[1]));
    } else if (sd && sd.mucked) {
      region = MUCKED_REGION;
      hidden = 'mucked';
      if (street === 'turn') {
        const others = [...H.shown.entries()].filter(([uid]) => uid !== seat.uid);
        if (others.length === 1) spread = muckSpreadOf(H.board, others[0][1][0], others[0][1][1]);
      }
    } else if (street === 'turn') {
      const river = ds.filter((e) => e.street === 'river' && e.seat === second.seat);
      if (river.length >= 2 && river[0].kind === 'check' && river[1].kind === 'fold') {
        region = REGION_FROM.length - 1;
        hidden = 'gaveUp';
      }
    }
    out.push({ uid: seat.uid, fmt: H.fmt === 'cash' ? 'cash' : 'tour', street, pot, region, spread, hidden });
  }
  return out;
}

function main() {
  if (argv[0] !== 'fit') {
    console.error('usage: fit --in <dir[,dir]> --out <tables.json> --version <label>');
    process.exit(64);
  }
  const cells = {};
  const add = (key, region, spread) => {
    const c = (cells[key] ??= REGION_FROM.map(() => 0));
    if (spread) for (let g = 0; g < spread.length; g++) c[g] += spread[g];
    else c[region]++;
  };
  const seen = new Set();
  const per = new Map();
  const tally = { hands: 0, raises: 0, counted: 0, shown: 0, mucked: 0, gaveUp: 0 };
  const raisers = new Set();
  let from = null;
  let to = null;
  for (const dir of String(arg('in', '')).split(',').filter(Boolean))
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ndjson.gz')).sort())
      for (const line of gunzipSync(readFileSync(`${dir}/${f}`)).toString('utf8').split('\n')) {
        if (!line.trim()) continue;
        let H;
        try {
          H = parseHand(JSON.parse(line));
        } catch {
          continue;
        }
        if (!H || seen.has(H.id)) continue;
        seen.add(H.id);
        tally.hands++;
        const ts = new Date(H.ts).toISOString();
        if (from === null || ts < from) from = ts;
        if (to === null || ts > to) to = ts;
        for (const r of raisesOf(H)) {
          tally.raises++;
          if (r.region === null) continue;
          tally.counted++;
          tally[r.hidden ?? 'shown']++;
          raisers.add(r.uid);
          const p = per.get(r.uid) ?? [0, 0];
          p[1]++;
          if (r.spread) p[0] += r.spread.slice(TOP_REGIONS).reduce((a, b) => a + b, 0);
          else if (r.region >= TOP_REGIONS) p[0]++;
          per.set(r.uid, p);
          for (const fmt of r.fmt === 'cash' ? ['cash', 'any'] : ['any'])
            for (const st of [r.street, 'all'])
              for (const pt of [r.pot, 'all']) add(`raise|${fmt}|${st}|${pt}`, r.region, r.spread);
        }
      }
  const sorted = {};
  for (const key of Object.keys(cells).sort()) sorted[key] = cells[key].map((v) => +v.toFixed(3));
  const out = {
    version: arg('version', 'unversioned'),
    note: "People-only RAISES of the first bet of a heads-up NLH turn or river (the raiser a person), by where the raiser's hand stood on the street's board: [nut, strong, good, upper middle, lower middle, bottom] (holdem-people-facing-bet-prior-fit.mjs regions). Shown cards, plus the hidden raises the public record marks as not value (mucked at the showdown: river lower middle, turn spread over the holdings that lose to the one shown winner; a turn raise given up on the river: bottom). Key raise|fmt|street|pot ('all' = pooled). ownShown: the between-raiser prior strength of the not-top share. scripts/ops/holdem-people-facing-raise-prior-fit.mjs.",
    source: { from, to, ...tally, raisers: raisers.size },
    regions: { from: REGION_FROM, top: TOP_REGIONS, mucked: MUCKED_REGION },
    ownShown: shownStrengthOf(per),
    cells: sorted,
  };
  writeFileSync(arg('out'), `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify({ ...out, note: undefined }, null, 0));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
