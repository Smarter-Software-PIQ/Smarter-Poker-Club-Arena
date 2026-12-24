/**
 * WHAT A 4-BET THAT IS NOT ALL IN HOLDS IN NLH CASH, BY DEPTH, AND WHAT ANSWERS A 5-BET ALL IN (PLO/NLH lane worker
 * cashtwo25, 2026-12-22). Feeds server/src/engine/HorseHoldemCashFourBetRanges.json, read by
 * holdemCashFiveBetJamIsPricedByDepth (HorseHoldemCashFiveBetJam.ts). Root cause:
 * docs/horse-root-causes.d/the-cash-five-bet-jam-had-no-depth-price.md.
 *
 * From server/:  node --import tsx ../scripts/ops/holdem-cash-four-bet-range-fit.mjs fit --in <rows.ndjson[.gz]> --out <json> --version <label>
 *
 * The pull (kind nlh-cash-horse-cards of horse-measured-table-pull.mjs) carries a HORSE's own cards only. A person's
 * 4-bet is counted (people.fourBets) and never read: his cards are not in a row.
 *
 * THE NODE: preflop, three full raises so far, the last one by a player who is NOT all in, every other player folded,
 * the player to act can still raise. No straddle, 3 or more dealt in (the pull keeps one-board, no-bomb-pot hands).
 *   fourBet[class][band]  the 4-bettor's hand class (a Horse, his own cards) by effective depth band, each 4-bet once
 *   answer[class]         his answer to a 5-bet all in: continued (called or put the rest in) / n
 *   call                  the calls of the 4-bet by a Horse whose cards and result are known: realization =
 *                         sum(chips won from the decision on) / sum(preflop equity against the 4-bettor's actual
 *                         cards x the pot after the call), all-ins at equity (ca_hand_facts.ev_net_bb), in big blinds
 *   jam                   the 5-bet all-ins at the node by a Horse, their value by band (reported; not read)
 * Depth = the smaller starting stack of the two, in big blinds; bands 0-100, 100-175, 175-275, 275+.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { classOf, clusteredMean, round, rowsOf, walkHand } from './holdem-cash-horse-cards-lib.mjs';

export const DEPTH_BANDS = Object.freeze([
  [0, 100],
  [100, 175],
  [175, 275],
  [275, null],
]);
/** The option's own rule on the 4-bettor's public record (measured on the stored profiles of 2026-12-22: the largest
 *  looseness of any Horse on record is 0.418 over 2,330 rows; 69% of people at tables stand above the line). */
export const RULE = Object.freeze({
  looseVpip: 0.42,
  priorHands: 16,
  startingVpip: Object.freeze({ full: 0.2238, short: 0.3633 }),
  minHands: 20,
  minDealt: 3,
  shrinkBets: 20,
});
export const bandOf = (depth) =>
  DEPTH_BANDS.findIndex(([lo, hi]) => depth >= lo && (hi === null || depth < hi));

/** equityOf(heroClass, villainClass) -> the hero class's exact preflop equity against the villain class. */
export async function loadEquity() {
  const eq = await import('../../server/src/engine/HorseHoldemPreflopExactEquity.ts');
  const data = await import('../../server/src/engine/HorseHoldemPreflopExactEquity.data.ts');
  const nash = await import('../../server/src/engine/HorseNashPushFoldV2.data.ts');
  const classes = nash.NASH_PUSH_FOLD_V2.classes;
  const index = new Map(classes.map((c, i) => [c, i]));
  return (h, v) => {
    const a = index.get(h);
    const b = index.get(v);
    if (a === undefined || b === undefined) return null;
    const { sum, combos } = eq.holdemExactClassPair(a, b);
    return combos > 0 ? sum / (2 * data.HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS * combos) : null;
  };
}

/** The node decisions of one walked hand. */
export function nodeDecisions(hand) {
  const out = [];
  if (!hand || hand.straddled || hand.dealt < RULE.minDealt) return out;
  const ds = hand.decisions;
  for (let k = 0; k < ds.length; k++) {
    const d = ds[k];
    if (d.street !== 0) break;
    if (d.fullRaises !== 3 || d.aggressor === null || d.aggressor === d.seat) continue;
    if (!(d.toCall > 0) || d.live.length !== 2 || d.allIn.has(d.aggressor)) continue;
    if (!(d.stack > d.toCall + 1e-9)) continue;
    const v = d.aggressor;
    const depth = Math.min(hand.start[d.seat], hand.start[v]) / hand.bb;
    const jam = (d.action === 'all_in' || d.action === 'raise') && d.put >= d.stack - 1e-9;
    let answer = null;
    if (jam)
      for (const e of ds.slice(k + 1)) {
        if (e.street !== 0) break;
        if (e.seat === v) {
          answer = e.action;
          break;
        }
      }
    out.push({ d, villain: v, depth, band: bandOf(depth), jam, answer });
  }
  return out;
}

export async function fit(rows, version, equityOf) {
  const fourBet = {};
  const answer = {};
  const centre = DEPTH_BANDS.map(() => [0, 0]);
  const calls = [];
  const jams = DEPTH_BANDS.map(() => ({ v: [], c: [] }));
  const people = { fourBets: 0, answered: 0, continued: 0 };
  const source = {
    from: null,
    to: null,
    handsRead: 0,
    handsRefused: 0,
    fourBets: 0,
    jamsAnswered: 0,
  };
  for await (const row of rows) {
    source.handsRead += 1;
    const hand = walkHand(row);
    if (!hand) {
      source.handsRefused += 1;
      continue;
    }
    if (source.from === null || hand.t < source.from) source.from = hand.t;
    if (source.to === null || hand.t > source.to) source.to = hand.t;
    for (const n of nodeDecisions(hand)) {
      const his = hand.seat[n.villain];
      const me = hand.seat[n.d.seat];
      if (!his || his.horse !== true) {
        people.fourBets += 1;
        if (n.jam && n.answer !== null) {
          people.answered += 1;
          if (n.answer !== 'fold') people.continued += 1;
        }
        continue;
      }
      const cls = classOf(his.cards);
      if (cls === null || n.band < 0) continue;
      source.fourBets += 1;
      fourBet[cls] ??= DEPTH_BANDS.map(() => 0);
      fourBet[cls][n.band] += 1;
      centre[n.band][0] += n.depth;
      centre[n.band][1] += 1;
      if (n.jam && n.answer !== null) {
        source.jamsAnswered += 1;
        answer[cls] ??= { n: 0, continued: 0 };
        answer[cls].n += 1;
        if (n.answer !== 'fold') answer[cls].continued += 1;
      }
      const mine = me?.horse === true ? classOf(me.cards) : null;
      if (mine === null || me.ev === null) continue;
      const value = me.ev + n.d.invested / hand.bb;
      if (n.jam) {
        jams[n.band].v.push(value);
        jams[n.band].c.push(me.uid);
      } else if (n.d.action === 'call') {
        const eq = equityOf(mine, cls);
        if (eq === null) continue;
        calls.push({
          won: value + n.d.toCall / hand.bb,
          priced: (eq * (n.d.pot + n.d.toCall)) / hand.bb,
          hero: me.uid,
        });
      }
    }
  }
  const won = calls.reduce((a, c) => a + c.won, 0);
  const priced = calls.reduce((a, c) => a + c.priced, 0);
  const realization = priced > 0 ? won / priced : null;
  const resid = clusteredMean(
    calls.map((c) => c.won - (realization ?? 0) * c.priced),
    calls.map((c) => c.hero)
  );
  const sorted = (o) =>
    Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, o[k]])
    );
  return {
    version,
    note: "NLH cash, preflop, heads-up against a 4-bet that is not all in (three full raises, every other player folded, 3 or more dealt in, no straddle, one board, no bomb pot). fourBet: the 4-bettor's hand class by effective depth band (a Horse's own cards; each 4-bet once). answer: what he did facing a 5-bet all in (continued = called or put the rest in). call: the calls of the 4-bet by a Horse, realization = chips won from the decision on / (preflop equity against his actual cards x the pot after the call), all-ins at equity. jam: the Horses' 5-bet all-ins by band (reported, not read). people: 4-bets by a person at the node (counted, never read: a person's cards are not pulled). rule: the public-record line the option reads. scripts/ops/holdem-cash-four-bet-range-fit.mjs.",
    source,
    rule: RULE,
    depth: {
      bands: DEPTH_BANDS,
      centre: centre.map(([s, n]) => (n > 0 ? round(s / n, 1) : null)),
      fourBets: centre.map(([, n]) => n),
    },
    fourBet: sorted(fourBet),
    answer: sorted(answer),
    call: {
      n: calls.length,
      won: round(won, 2),
      priced: round(priced, 2),
      realization: realization === null ? null : round(realization, 4),
      se: resid.se === null || !(priced > 0) ? null : round((resid.se * calls.length) / priced, 4),
    },
    jam: jams.map((j) => {
      const m = clusteredMean(j.v, j.c);
      return {
        n: m.n,
        value: m.mean === null ? null : round(m.mean, 2),
        se: m.se === null ? null : round(m.se, 2),
      };
    }),
    people,
  };
}

/** One number per cell for the drift read: the share of aces and kings among the 4-bets of a band, and the share of
 *  5-bet all-ins that were continued against. */
export function fourBetRangeCells(t) {
  const out = {};
  (t.depth?.bands ?? []).forEach((_, b) => {
    let n = 0;
    let top = 0;
    for (const [cls, row] of Object.entries(t.fourBet ?? {})) {
      n += row[b] ?? 0;
      if (cls === 'AA' || cls === 'KK') top += row[b] ?? 0;
    }
    if (n > 0) out[`fourBet|band${b}#acesAndKings`] = { value: top / n, n };
  });
  let n = 0;
  let c = 0;
  for (const a of Object.values(t.answer ?? {})) {
    n += a.n;
    c += a.continued;
  }
  if (n > 0) out['answer#continued'] = { value: c / n, n };
  return out;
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
  const table = await fit(rowsOf(flag('in')), flag('version'), await loadEquity());
  writeFileSync(flag('out'), JSON.stringify(table, null, 2) + '\n');
  console.log(
    `four-bet ranges: ${table.source.fourBets} 4-bets, ${table.source.jamsAnswered} answered jams, ${table.call.n} calls (realization ${table.call.realization}), ${table.source.handsRefused} of ${table.source.handsRead} hands refused`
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
