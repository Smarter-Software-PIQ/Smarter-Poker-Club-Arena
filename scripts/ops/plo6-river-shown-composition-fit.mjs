#!/usr/bin/env node
/**
 * PLO6 CASH RIVER: WHAT A BETTOR SHOWS, PLO6 ONLY, EACH PLAYER COUNTED ONCE (PLO lead-24 worker plo6river24,
 * 2026-12-20). Feeds server/src/engine/HorsePlo6RiverShownRangeTables.json (HorsePlo6RiverShownRange.ts, option
 * plo6RiverFacingBetIsPricedOnShownHands, default OFF).
 *
 *   fit --in <events.txt> --out <tables.json> --version <label>      (run from server/ with node --import tsx)
 *
 * INPUT: one event per line `plo6|player|kind|line|size|outcome[|board:hole]` from a SELECT-only read of
 * hand_history (PLO6 cash, one board, exactly two players live on the river; every bettor, with no label of who he
 * is): kind b = the first wager of the river, r = a raise of the other player's river wager; line agg / vsAgg / chk
 * (who made the last turn wager); size = the answering player's snapshot toCall / (pot - toCall); outcome S he was
 * CALLED and shown at showdown (mucked = false, board:hole as rank + suit letter), M he was called and mucked, U the
 * answer was a fold, R the answer was a raise (U and R are not read and count for the one-player rule only). Only
 * the CALLED wagers are read: the caller answered without seeing his cards, so they are a fair sample of his wagers.
 * A raise answer is not: after it, whether his hand is seen depends on his hand (he folds the weaker ones). The first
 * table of 2026-12-20 put those folds in the weakest bin (the plo6-river-v2 rule) and was 14% too weak: on held-out
 * Dec 14-20 nodes its added calls lost 4.8 bb each; read this way they won 13.5 bb each (plo6river24 LOG).
 * The player field is a pseudonymous hash; the table stores no player key.
 *
 * WHY THIS AND NOT plo6-river-facing-composition-fit.mjs: that fit fell back to PLO4/PLO5 cells where PLO6 was thin
 * and its option lost 29.8 +/- 2.1 bb/100 against a value-only bettor (PLO4 bettors bet weak hands far more often
 * than PLO6 bettors). Here there is ONE source, PLO6; a cell that does not qualify is refused and the engine makes
 * no change there. No cross-game cell exists in the output (law aPlo6RiverPricingReadsNoOtherGame).
 *
 * STRENGTH of a shown hand = the exact share of six-card holdings unseen to him that beat it on the board (0 is
 * the nuts), binned at BIN_EDGES (the river-opening bins). An M wager (called, mucked: he lost) goes to the weakest bin.
 *
 * EACH PLAYER COUNTED ONCE: a cell's histogram is the mean of its players' own normalised histograms; every
 * per-player histogram is kept (no key) so the engine reads the spread across players as the error of the
 * equity. REFUSED: one player over REFUSE_TOP1 (0.30) of the cell's wagers, or fewer than MIN_PLAYERS (20) players
 * with a read hand.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BIN_EDGES = [0, 0.01, 0.03, 0.07, 0.13, 0.2, 0.35, 0.55, 1];
export const REFUSE_TOP1 = 0.3;
export const MIN_PLAYERS = 20;
const NB = BIN_EDGES.length - 1;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
export const sizeCell = (x) => (x <= 0.35 ? 's1' : x <= 0.6 ? 's2' : x <= 0.85 ? 's3' : 's4');
export const binOf = (p) => {
  for (let b = 0; b < NB; b++) if (p < BIN_EDGES[b + 1]) return b;
  return NB - 1;
};

/** Parse event lines (PLO6 only; any other game is rejected); `strengthOf(board, hole)` scores a shown hand. */
export function parseEvents(text, strengthOf) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    const f = raw.trim().split('|');
    if (f.length < 6) continue;
    const [g, u, kind, line, size, o, cards] = f;
    if (g !== 'plo6') throw new Error(`event of game ${g}: this fit reads PLO6 only`);
    if (kind !== 'b' && kind !== 'r') continue;
    const x = Number(size);
    if (!Number.isFinite(x) || !(x > 0)) continue;
    if (o === 'U' || o === 'R' || o === 'F') {
      out.push({ u, kind, line, size: sizeCell(x), bin: -1 });
      continue;
    }
    let bin = NB - 1;
    if (o === 'S') {
      if (!cards) continue;
      const [b, h] = cards.split(':');
      const p = strengthOf(b, h);
      if (p === null || !Number.isFinite(p)) continue;
      bin = binOf(p);
    } else if (o !== 'M') continue;
    out.push({ u, kind, line, size: sizeCell(x), bin });
  }
  return out;
}

/** One cell from its events; pure. Dominance counts every wager (answered or not); the histogram reads answered ones. */
export function cellOf(events) {
  const by = new Map();
  const wagersOf = new Map();
  for (const e of events) {
    wagersOf.set(e.u, (wagersOf.get(e.u) ?? 0) + 1);
    if (e.bin < 0) continue;
    const h = by.get(e.u) ?? new Array(NB).fill(0);
    h[e.bin]++;
    by.set(e.u, h);
  }
  const N = events.length;
  if (!N || !by.size) return null;
  const top1 = Math.max(...wagersOf.values()) / N;
  const readOf = [...by.values()].map((h) => h.reduce((a, b) => a + b, 0));
  const read = readOf.reduce((a, b) => a + b, 0);
  const topRead = Math.max(...readOf) / read;
  const hists = [...by.values()].map((h) => {
    const s = h.reduce((a, b) => a + b, 0);
    return h.map((x) => r6(x / s));
  });
  const hist = new Array(NB)
    .fill(0)
    .map((_, b) => r6(hists.reduce((a, h) => a + h[b], 0) / hists.length));
  const refused = top1 > REFUSE_TOP1 || topRead > REFUSE_TOP1 || by.size < MIN_PLAYERS;
  return {
    wagers: N,
    read,
    players: by.size,
    top1: r6(top1),
    topRead: r6(topRead),
    refused,
    hist,
    hists,
  };
}

/** The whole table; pure on its events. */
export function fitShownComposition(events, version = 'test') {
  const cells = {};
  for (const kind of ['b', 'r'])
    for (const line of ['all', 'agg', 'vsAgg', 'chk'])
      for (const size of ['all', 's1', 's2', 's3', 's4']) {
        const ev = events.filter(
          (e) =>
            e.kind === kind &&
            (line === 'all' || e.line === line) &&
            (size === 'all' || e.size === size)
        );
        const c = cellOf(ev);
        if (c) cells[`plo6|${kind}|${line}|${size}`] = c;
      }
  return {
    version,
    note: 'Measured by scripts/ops/plo6-river-shown-composition-fit.mjs: PLO6 cash river wagers answered heads-up by any player, every bettor unlabelled; strength bins of the CALLED wagers shown at showdown (a called muck in the weakest bin; wagers answered by a fold or a raise count for the one-player rule only); each PLAYER counted once (hist = mean of per-player histograms). Refused: one player over 0.30 of the wagers or of the read hands, or under 20 players. PLO6 is the only source.',
    binEdges: BIN_EDGES,
    refuse: { top1: REFUSE_TOP1, minPlayers: MIN_PLAYERS },
    order: { cells: ['line|size', 'all|size'] },
    cells,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'fit') {
    console.log('usage: fit --in <events.txt> --out <tables.json> --version <label>');
    return;
  }
  const arg = (n) => argv[argv.indexOf(`--${n}`) + 1];
  const engine = (f) => new URL(`../../server/src/engine/${f}`, import.meta.url).href;
  const { scoreOmahaHiPartial } = await import(engine('HorseEval.ts'));
  const { PairSet, countHoldingsWithout } = await import(engine('HorseOmahaFacingBetEv.ts'));
  const SU = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
  const parse = (s) => (s.match(/.{2}/g) ?? []).map((x) => ({ rank: x[0], suit: SU[x[1]] }));
  const DECK = [];
  for (const s of Object.values(SU))
    for (const r of '23456789TJQKA') DECK.push({ rank: r, suit: s });
  const ck = (c) => `${c.rank}${c.suit}`;
  const choose = (n, k) => {
    let o = 1;
    for (let i = 1; i <= k; i++) o = (o * (n - k + i)) / i;
    return Math.round(o);
  };
  const strengthOf = (b, h) => {
    const board = parse(b);
    const hole = parse(h);
    if (board.length !== 5 || hole.length !== 6 || [...board, ...hole].some((c) => !c.suit))
      return null;
    const known = new Set([...hole, ...board].map(ck));
    if (known.size !== 11) return null;
    const unseen = DECK.filter((c) => !known.has(ck(c)));
    const m = unseen.length;
    const mine = scoreOmahaHiPartial(hole, board);
    const bar = new PairSet(m);
    const two = [unseen[0], unseen[0]];
    for (let i = 0; i < m; i++) {
      two[0] = unseen[i];
      for (let j = i + 1; j < m; j++) {
        two[1] = unseen[j];
        if (scoreOmahaHiPartial(two, board) > mine) bar.add(i, j);
      }
    }
    return 1 - countHoldingsWithout(m, 6, bar) / choose(m, 6);
  };
  const events = parseEvents(readFileSync(resolve(arg('in')), 'utf8'), strengthOf);
  const t = fitShownComposition(events, arg('version'));
  writeFileSync(resolve(arg('out')), JSON.stringify(t) + '\n');
  const usable = Object.entries(t.cells).filter(([, c]) => !c.refused);
  console.log(
    JSON.stringify({
      events: events.length,
      usable: usable.map(([k, c]) => [k, c.wagers, c.read, c.players, c.top1, c.topRead]),
    })
  );
  for (const k of ['plo6|b|all|all', 'plo6|r|all|all'])
    if (t.cells[k]) console.log(k, JSON.stringify({ ...t.cells[k], hists: undefined }));
  if (argv.includes('--strengths')) {
    const lines = readFileSync(resolve(arg('in')), 'utf8')
      .split('\n')
      .filter((l) => l.split('|')[5] === 'S');
    writeFileSync(
      resolve(arg('strengths')),
      lines
        .map((l) => {
          const c = l.split('|')[6].split(':');
          return `${l.split('|').slice(0, 6).join('|')}|${strengthOf(c[0], c[1])}`;
        })
        .join('\n') + '\n'
    );
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
