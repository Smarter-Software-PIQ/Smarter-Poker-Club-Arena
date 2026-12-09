#!/usr/bin/env node
/**
 * PLO6 CASH RIVER FACING-BET COMPOSITION TABLE (PLO lead-16 worker plo6-river-v2, 2026-12-08; owner order 2026-12-08
 * 2:44 PM CST: PLO6 Horse play is audited and improved fully). Feeds
 * server/src/engine/HorsePlo6RiverFacingCompositionTables.json (HorsePlo6RiverFacingComposition.ts, option
 * plo6RiverFacingBetIsCompositionPriced).
 *
 *   fit --in <events.txt> [--in <events.txt> ...] --out <tables.json> --version <label>   (run from server/ with
 *                                                                                           node --import tsx)
 *
 * INPUT: ';'-separated events `game|player|kind|line|size|outcome[|board:hole]` from a SELECT-only read of hand_history
 * (PLO4/PLO5/PLO6 cash, has_human, one board, no bomb pot, no run-it-twice, two players live at the river):
 *   kind  b = a PERSON's first wager of the river, r = a PERSON's raise of a Horse's river wager; only wagers a Horse
 *         answered (the Horse's snapshot gives the size);
 *   line  agg (he made the last turn wager), vsAgg (the other player did), chk (no turn wager);
 *   size  his wager / the pot before it (the Horse's snapshot: toCall / (pot - toCall));
 *   outcome S shown at showdown (hole cards with mucked = false only; board:hole as rank + suit letter),
 *           F he folded his river wager later (to a raise), M reached showdown and mucked, U uncontested (not read),
 *           X|n  n wagers counted for the dominance rule only (their cards were not read; no histogram entry).
 * The player field is a pseudonymous hash; the table stores no player key.
 *
 * STRENGTH of a shown hand = the share of holdings of his own size (cards unseen to him) that beat it on the board,
 * exact (the scale of the river-opening bins, BIN_EDGES): 0 is the nuts. F and M wagers are put in the weakest bin
 * (showdown bias: a wager that never shows is weak far more often than not). U is not read: the Horse answered without
 * seeing his cards, so the shown wagers are a fair sample of the wagers that were answered.
 *
 * EACH PLAYER IS COUNTED ONCE: a cell's histogram is the MEAN of its players' own normalised histograms; the table
 * keeps every per-player histogram (no key) so the engine can read the spread of the equity across players. A cell is
 * REFUSED when one player holds more than 1/3 of its wagers, the top three more than 2/3, or it has under 5 players.
 * Cells: `${source}|${kind}|${line}|${size}` with line agg / vsAgg / chk / all and size s1 (<= 0.35), s2 (0.35-0.6),
 * s3 (0.6-0.85), s4 (> 0.85), all. Sources plo6, plo45 (PLO4 and PLO5 pooled, a player in both counted once), plo4,
 * plo5. The engine MERGES until a cell passes: line+size -> size -> line -> all, in source order plo6, plo45, plo4, plo5.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BIN_EDGES = [0, 0.01, 0.03, 0.07, 0.13, 0.2, 0.35, 0.55, 1];
export const REFUSE_TOP1 = 1 / 3;
export const REFUSE_TOP3 = 2 / 3;
export const MIN_PLAYERS = 5;
export const SOURCES = { plo6: ['plo6'], plo45: ['plo4', 'plo5'], plo4: ['plo4'], plo5: ['plo5'] };
const NB = BIN_EDGES.length - 1;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
export const sizeCell = (x) => (x <= 0.35 ? 's1' : x <= 0.6 ? 's2' : x <= 0.85 ? 's3' : 's4');
export const binOf = (p) => {
  for (let b = 0; b < NB; b++) if (p < BIN_EDGES[b + 1]) return b;
  return NB - 1;
};

/** Parse event rows; `strengthOf(board, hole)` scores a shown hand (null when unreadable). */
export function parseEvents(text, strengthOf) {
  const out = [];
  for (const raw of String(text).split(/[;\n]/)) {
    const f = raw.trim().split('|');
    if (f.length < 6) continue;
    const [g, u, kind, line, size, o, cards] = f;
    if (o === 'U') continue;
    if (o === 'X') {
      const n = Math.max(0, Math.floor(Number(cards)));
      for (let i = 0; i < n; i++) out.push({ g, u, kind, line, size: sizeCell(Number(size)), bin: -1, o });
      continue;
    }
    let bin = NB - 1;
    if (o === 'S') {
      if (!cards) continue; // a shown row whose cards were not read is not used
      const [b, h] = cards.split(':');
      const p = strengthOf(b, h);
      if (p === null || !Number.isFinite(p)) continue;
      bin = binOf(p);
    } else if (o !== 'F' && o !== 'M') continue;
    out.push({ g, u, kind, line, size: sizeCell(Number(size)), bin, o });
  }
  return out;
}

/** One cell from its events; pure. */
export function cellOf(events) {
  const by = new Map();
  const wagersOf = new Map();
  for (const e of events) {
    wagersOf.set(e.u, (wagersOf.get(e.u) ?? 0) + 1);
    if (e.bin < 0) continue; // counted for dominance only
    const h = by.get(e.u) ?? new Array(NB).fill(0);
    h[e.bin]++;
    by.set(e.u, h);
  }
  const N = events.length;
  if (!N || !by.size) return null;
  const counts = [...wagersOf.values()].sort((a, b) => b - a);
  const top1 = counts[0] / N;
  const top3 = (counts[0] + (counts[1] ?? 0) + (counts[2] ?? 0)) / N;
  const hists = [...by.values()].map((h) => {
    const s = h.reduce((a, b) => a + b, 0);
    return h.map((x) => r6(x / s));
  });
  const hist = new Array(NB).fill(0).map((_, b) => r6(hists.reduce((a, h) => a + h[b], 0) / hists.length));
  const refused = top1 > REFUSE_TOP1 || top3 > REFUSE_TOP3 || by.size < MIN_PLAYERS;
  return { wagers: N, players: by.size, top1: r6(top1), top3: r6(top3), refused, hist, hists };
}

/** The whole table; pure on its events. */
export function fitComposition(events, version = 'test') {
  const cells = {};
  for (const [src, games] of Object.entries(SOURCES))
    for (const kind of ['b', 'r'])
      for (const line of ['all', 'agg', 'vsAgg', 'chk'])
        for (const size of ['all', 's1', 's2', 's3', 's4']) {
          const ev = events.filter(
            (e) =>
              games.includes(e.g) &&
              e.kind === kind &&
              (line === 'all' || e.line === line) &&
              (size === 'all' || e.size === size)
          );
          const c = cellOf(ev);
          if (c) cells[`${src}|${kind}|${line}|${size}`] = c;
        }
  return {
    version,
    note: 'Measured by scripts/ops/plo6-river-facing-composition-fit.mjs: people river wagers answered by a Horse heads-up (b first bet, r raise of a Horse bet); strength bins of shown hands (F/M in the weakest bin, uncontested not read); each PLAYER counted once (hist = mean of per-player histograms). Refused: top1 > 1/3, top3 > 2/3 or players < 5.',
    binEdges: BIN_EDGES,
    refuse: { top1: r6(REFUSE_TOP1), top3: r6(REFUSE_TOP3), minPlayers: MIN_PLAYERS },
    order: { sources: Object.keys(SOURCES), cells: ['line|size', 'all|size', 'line|all', 'all|all'] },
    cells,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'fit') {
    console.log('usage: fit --in <events.txt> [--in ...] --out <tables.json> --version <label>');
    return;
  }
  const ins = argv.flatMap((a, i) => (a === '--in' ? [argv[i + 1]] : []));
  const arg = (n) => argv[argv.indexOf(`--${n}`) + 1];
  const engine = (f) => new URL(`../../server/src/engine/${f}`, import.meta.url).href;
  const { scoreOmahaHiPartial } = await import(engine('HorseEval.ts'));
  const { PairSet, countHoldingsWithout } = await import(engine('HorseOmahaFacingBetEv.ts'));
  const SU = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
  const parse = (s) => (s.match(/.{2}/g) ?? []).map((x) => ({ rank: x[0], suit: SU[x[1]] }));
  const DECK = [];
  for (const s of Object.values(SU)) for (const r of '23456789TJQKA') DECK.push({ rank: r, suit: s });
  const ck = (c) => `${c.rank}${c.suit}`;
  const choose = (n, k) => {
    let o = 1;
    for (let i = 1; i <= k; i++) o = (o * (n - k + i)) / i;
    return Math.round(o);
  };
  const strengthOf = (b, h) => {
    const board = parse(b);
    const hole = parse(h);
    if (board.length !== 5 || ![4, 5, 6].includes(hole.length) || [...board, ...hole].some((c) => !c.suit)) return null;
    const known = new Set([...hole, ...board].map(ck));
    if (known.size !== hole.length + 5) return null;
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
    return 1 - countHoldingsWithout(m, hole.length, bar) / choose(m, hole.length);
  };
  const events = ins.flatMap((f) => parseEvents(readFileSync(resolve(f), 'utf8'), strengthOf));
  const t = fitComposition(events, arg('version'));
  writeFileSync(resolve(arg('out')), JSON.stringify(t) + '\n');
  const usable = Object.entries(t.cells).filter(([, c]) => !c.refused);
  console.log(JSON.stringify({ events: events.length, byGame: ['plo4', 'plo5', 'plo6'].map((g) => [g, events.filter((e) => e.g === g).length]), usable: usable.map(([k, c]) => [k, c.wagers, c.players, c.top1, c.top3]) }));
  for (const k of ['plo6|b|all|all', 'plo45|b|all|all', 'plo4|b|all|all', 'plo5|b|all|all', 'plo6|r|all|all', 'plo4|r|all|all'])
    if (t.cells[k]) console.log(k, JSON.stringify({ ...t.cells[k], hists: undefined }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
