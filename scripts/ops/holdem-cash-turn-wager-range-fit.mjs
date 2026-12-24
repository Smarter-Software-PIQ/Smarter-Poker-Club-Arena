/**
 * WHAT A HEADS-UP TURN WAGER HOLDS IN NLH CASH, BY SIZE AND LINE, AND WHAT A WEAK PAIR'S CALL OF IT REALIZES (PLO/NLH
 * lane worker cashtwo25, 2026-12-22). Feeds server/src/engine/HorseHoldemCashTurnWagerRanges.json, read by
 * holdemCashWeakPairTurnCallIsPriced (HorseHoldemCashWeakPairTurnCall.ts). Root cause:
 * docs/horse-root-causes.d/the-weak-pair-turn-call-never-read-the-wager.md.
 *
 * From server/:  node --import tsx ../scripts/ops/holdem-cash-turn-wager-range-fit.mjs fit --in <rows.ndjson[.gz]> --out <json> --version <label>
 *
 * The pull (kind nlh-cash-horse-cards of horse-measured-table-pull.mjs) carries a HORSE's own cards only. A wager is
 * counted when the bettor and the player facing it are both Horses (both hands known); a person's wager is counted
 * apart (people.wagers) and never read: his cards are not in a row.
 *
 * THE NODE: the turn, two players live, the street's first bet (kind bet) or a raise of the facing player's own bet
 * (kind raise). No straddle (the pull keeps one-board, no-bomb-pot hands).
 *   cells[kind|size|line|pot]  the bettor's holding by the region it stood in on the turn among every holding the board
 *                              and the facing player's cards leave (the engine's own cut: nut, strong, good, upper
 *                              middle, lower middle, bottom). size: the call over the pot before it (the engine's four
 *                              size cells); line: the bettor made the flop's last wager (b), the other player did (c),
 *                              nobody wagered (x); pot: limped, single raised, re-raised.
 *   realization[cell]          the calls of such wagers by a WEAK PAIR (the engine's own definition): chips won from
 *                              the decision on / (exact equity against the bettor's actual cards, the river to come, x
 *                              the pot after the call), all-ins at equity (ca_hand_facts.ev_net_bb), in big blinds.
 *                              Cells: made|last, made|first (no strong draw; acting last / first on the river),
 *                              draw|last, draw|first, allIn (the call closes the betting all in), all.
 *   calls                      the value of weak-pair calls with no strong draw by size cell (reported, not read)
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  clusteredMean,
  postflopOrder,
  round,
  rowsOf,
  walkHand,
} from './holdem-cash-horse-cards-lib.mjs';

export const RULE = Object.freeze({ shrinkWagers: 20, shrinkCalls: 200, drawOuts: 8 });
export const REALIZATION_CELLS = Object.freeze([
  'made|last',
  'made|first',
  'draw|last',
  'draw|first',
  'allIn',
  'all',
]);

/** The engine functions the fit shares with the decision: regions, size cells, the weak pair, exact turn equity. */
export async function loadEngine() {
  const m = await import('../../server/src/engine/HorseHoldemCashWeakPairTurnCall.ts');
  const p = await import('../../server/src/engine/HorseHoldemFacingBetPeoplePrior.ts');
  return {
    regionFrom: [...p.HOLDEM_FACING_BET_REGION_FROM],
    sizeCell: p.holdemFacingBetSizeCell,
    weakPairOnTurn: m.weakPairOnTurn,
    turnHoldingRegion: m.turnHoldingRegion,
    turnEquityAgainst: m.turnEquityAgainst,
  };
}

/** The node decisions of one walked hand: { d, bettor, kind, ratio, line, pot }. */
export function turnWagerDecisions(hand) {
  const out = [];
  if (!hand || hand.straddled || hand.board.length < 4) return out;
  let flopAggressor = null;
  let preflopRaises = 0;
  let firstTurnWager = null;
  for (const d of hand.decisions) {
    if (
      d.street === 2 &&
      d.toCall > 0 &&
      d.aggressor !== null &&
      d.aggressor !== d.seat &&
      d.live.length === 2 &&
      (d.action === 'call' || d.action === 'fold' || d.action === 'raise' || d.action === 'all_in')
    ) {
      const kind =
        d.wagersThisStreet === 1
          ? 'bet'
          : d.wagersThisStreet === 2 && firstTurnWager === d.seat
            ? 'raise'
            : null;
      if (kind !== null)
        out.push({
          d,
          bettor: d.aggressor,
          kind,
          ratio: d.toCall / Math.max(d.pot - d.toCall, 1e-9),
          line: flopAggressor === null ? 'x' : flopAggressor === d.aggressor ? 'b' : 'c',
          pot: preflopRaises === 0 ? 'limped' : preflopRaises === 1 ? 'single' : 'reraised',
        });
    }
    if (d.aggressive) {
      if (d.street === 0 && d.fullRaise) preflopRaises += 1;
      if (d.street === 1) flopAggressor = d.seat;
      if (d.street === 2 && firstTurnWager === null) firstTurnWager = d.seat;
    }
  }
  return out;
}

export async function fit(rows, version, engine) {
  const cells = {};
  const real = Object.fromEntries(REALIZATION_CELLS.map((k) => [k, { n: 0, won: 0, priced: 0 }]));
  const calls = {};
  const people = { wagers: 0 };
  const source = {
    from: null,
    to: null,
    handsRead: 0,
    handsRefused: 0,
    wagers: 0,
    weakPairCalls: 0,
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
    const board = hand.board.slice(0, 4);
    for (const n of turnWagerDecisions(hand)) {
      const his = hand.seat[n.bettor];
      const me = hand.seat[n.d.seat];
      if (!his || his.horse !== true) {
        people.wagers += 1;
        continue;
      }
      if (!his.cards || !me || me.horse !== true || !me.cards) continue;
      const region = engine.turnHoldingRegion(me.cards, board, his.cards);
      if (region === null) continue;
      const key = `${n.kind}|${engine.sizeCell(n.ratio)}|${n.line}|${n.pot}`;
      cells[key] ??= engine.regionFrom.map(() => 0);
      cells[key][region] += 1;
      source.wagers += 1;
      if (n.d.action !== 'call' || me.ev === null) continue;
      const weak = engine.weakPairOnTurn(me.cards, board);
      if (weak === null) continue;
      const equity = engine.turnEquityAgainst(me.cards, board, his.cards);
      if (equity === null) continue;
      const value = me.ev + n.d.invested / hand.bb;
      const won = value + n.d.toCall / hand.bb;
      const priced = (equity * (n.d.pot + n.d.toCall)) / hand.bb;
      const closes = n.d.allIn.has(n.bettor) || n.d.toCall >= n.d.stack - 1e-9;
      const order = postflopOrder(n.d.live, hand.button);
      const last = order.indexOf(n.d.seat) > order.indexOf(n.bettor);
      const cell = closes ? 'allIn' : `${weak.draw ? 'draw' : 'made'}|${last ? 'last' : 'first'}`;
      for (const k of [cell, 'all']) {
        real[k].n += 1;
        real[k].won += won;
        real[k].priced += priced;
      }
      source.weakPairCalls += 1;
      if (!weak.draw) {
        const size = `${n.kind}|${engine.sizeCell(n.ratio)}`;
        calls[size] ??= { v: [], c: [] };
        calls[size].v.push(value);
        calls[size].c.push(me.uid);
      }
    }
  }
  const sorted = (o) =>
    Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, o[k]])
    );
  return {
    version,
    note: "NLH cash, the turn, two players live: the street's first bet (bet) or a raise of the facing player's own bet (raise), both players Horses (their own cards). cells[kind|size|line|pot]: the bettor's holding by turn region [nut (p >= 0.95), strong (0.9), good (0.8), upper middle (0.7), lower middle (0.5), bottom] among the holdings the board and the facing player's cards leave; size = the call over the pot before it (a<40, b40-70, c70-110, d>110); line = the bettor made the flop's last wager (b), the other player did (c), nobody wagered (x); pot = limped, single, reraised. realization[cell] = { n, won, priced }: weak-pair calls of such wagers, chips won from the decision on and raw equity (against the bettor's actual cards, the river to come) x the pot after the call, in big blinds, all-ins at equity; cells made|last, made|first, draw|last, draw|first, allIn, all. calls: the value of weak-pair calls with no strong draw by kind and size (reported, not read). people: wagers by a person at the node (counted, never read: a person's cards are not pulled). rule: the shrink weights and the strong-draw line the option reads. scripts/ops/holdem-cash-turn-wager-range-fit.mjs.",
    source,
    rule: RULE,
    regions: { from: engine.regionFrom },
    cells: sorted(cells),
    realization: Object.fromEntries(
      REALIZATION_CELLS.map((k) => [
        k,
        { n: real[k].n, won: round(real[k].won, 2), priced: round(real[k].priced, 2) },
      ])
    ),
    calls: Object.fromEntries(
      Object.keys(calls)
        .sort()
        .map((k) => {
          const m = clusteredMean(calls[k].v, calls[k].c);
          return [
            k,
            { n: m.n, value: round(m.mean, 2), se: m.se === null ? null : round(m.se, 2) },
          ];
        })
    ),
    people,
  };
}

/** One number per cell for the drift read: the share of a cell's wagers outside the top fifth. */
export function turnWagerRangeCells(t) {
  const out = {};
  for (const [k, h] of Object.entries(t.cells ?? {})) {
    const n = h.reduce((a, b) => a + b, 0);
    if (n > 0) out[k] = { value: h.slice(3).reduce((a, b) => a + b, 0) / n, n };
  }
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
  const table = await fit(rowsOf(flag('in')), flag('version'), await loadEngine());
  writeFileSync(flag('out'), JSON.stringify(table, null, 2) + '\n');
  console.log(
    `turn wager ranges: ${table.source.wagers} wagers in ${Object.keys(table.cells).length} cells, ${table.source.weakPairCalls} weak-pair calls, ${table.source.handsRefused} of ${table.source.handsRead} hands refused`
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
