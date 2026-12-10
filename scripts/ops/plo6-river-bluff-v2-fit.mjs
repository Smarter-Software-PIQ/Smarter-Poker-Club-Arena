#!/usr/bin/env node
/**
 * PLO6 cash HEADS-UP RIVER BLUFF V2 FOLD TABLE (PLO lead-16 worker plo6-river-v2, 2026-12-08; owner order 2026-12-08
 * 2:44 PM CST: PLO6 Horse play is audited and improved fully). Feeds server/src/engine/HorsePlo6RiverBluffV2Tables.json
 * (HorsePlo6RiverBluffV2.ts, option plo6RiverBluffIsPricedOnPeopleFoldsV2).
 *
 *   fit --in <answers_by_player.json> --out <tables.json> --version <label>
 *
 * INPUT: rows [game, line, size, player, answers, folds, eqFolds], one per (game, line, size, answering person), from a
 * SELECT-only read of hand_history (PLO4/PLO5/PLO6 cash, has_human, one board, no bomb pot, no run-it-twice): the
 * first wager of a heads-up river made by a HORSE (profiles.is_horse) and answered by a PERSON (not is_horse, origin
 * not horse_policy). line: agg (the bettor made the last turn wager), vsAgg (the person did), chk (no turn wager).
 * size: a<40, b40-70, c70-110, d>110 per cent of the pot before the bet. eqFolds: sum of B/(P+B) over his answers (the
 * folds equilibrium expects). The player field is a pseudonymous hash; nothing identifies a person in the table.
 *
 * EACH PLAYER IS COUNTED ONCE (the fix to v1, which counted each answer once and so let one player's habits be the
 * population): a cell's fold multiplier is the MEAN over its players of each player's folds / eqFolds; its standard
 * error is the spread of those per-player multipliers over sqrt(players). A cell is REFUSED when its most frequent
 * player holds more than 1/3 of its answers, the top three more than 2/3, or it has fewer than 5 players.
 * SPREAD (the uncertainty about one unknown player, read by the engine against his own record): per source, the
 * standard deviation of the per-player multipliers of its all|all cell relative to that cell's mean (raw: sampling
 * noise is not removed, so an unknown player is priced on the full measured spread).
 * Sources: plo6, plo45 (PLO4 and PLO5 pooled, a player in both counted once), plo4, plo5. The engine reads, for a
 * bet's line and size, the first unrefused cell in the order line|size, all|size, line|all, all|all of each source in
 * the order plo6, plo45, plo4, plo5; none -> equilibrium (m = 1) with the spread of the last unrefused all|all source.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REFUSE_TOP1 = 1 / 3;
export const REFUSE_TOP3 = 2 / 3;
export const MIN_PLAYERS = 5;
export const SOURCES = { plo6: ['plo6'], plo45: ['plo4', 'plo5'], plo4: ['plo4'], plo5: ['plo5'] };
const LINES = ['all', 'agg', 'vsAgg', 'chk'];
const SIZES = ['all', 'a<40', 'b40-70', 'c70-110', 'd>110'];
const SIZE_OF = { a: 'a<40', b: 'b40-70', c: 'c70-110', d: 'd>110' };
const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** One cell from per-player sums; pure. */
export function cellOf(players) {
  const ps = [...players.values()].filter((p) => p.n > 0 && p.e > 0);
  const N = ps.reduce((a, p) => a + p.n, 0);
  if (!ps.length || !(N > 0)) return null;
  const xs = ps.map((p) => p.n).sort((a, b) => b - a);
  const top1 = xs[0] / N;
  const top3 = (xs[0] + (xs[1] ?? 0) + (xs[2] ?? 0)) / N;
  const ms = ps.map((p) => p.f / p.e);
  const P = ms.length;
  const m = ms.reduce((a, b) => a + b, 0) / P;
  const sd = P > 1 ? Math.sqrt(ms.reduce((a, x) => a + (x - m) ** 2, 0) / (P - 1)) : 0;
  const refused = top1 > REFUSE_TOP1 || top3 > REFUSE_TOP3 || P < MIN_PLAYERS;
  return { n: N, players: P, top1: r6(top1), top3: r6(top3), m: r6(m), se: r6(sd / Math.sqrt(P)), sd: r6(sd), refused };
}

/** The whole table; pure on its rows. */
export function fitPlo6RiverBluffV2(rows, version = 'test') {
  const cells = {};
  const spread = {};
  for (const [src, games] of Object.entries(SOURCES))
    for (const line of LINES)
      for (const size of SIZES) {
        const by = new Map();
        for (const [g, l, z, u, n, f, e] of rows) {
          if (!games.includes(g)) continue;
          if (line !== 'all' && l !== line) continue;
          if (size !== 'all' && SIZE_OF[z] !== size) continue;
          const p = by.get(u) ?? { n: 0, f: 0, e: 0 };
          p.n += Number(n);
          p.f += Number(f);
          p.e += Number(e);
          by.set(u, p);
        }
        const c = cellOf(by);
        if (!c) continue;
        cells[`${src}|${line}|${size}`] = c;
        if (line === 'all' && size === 'all' && c.m > 0) spread[src] = r6(c.sd / c.m);
      }
  let fallbackSpread = null;
  for (const src of Object.keys(SOURCES)) {
    const c = cells[`${src}|all|all`];
    if (c && !c.refused) fallbackSpread = spread[src];
  }
  return {
    version,
    note: 'Measured by scripts/ops/plo6-river-bluff-v2-fit.mjs: people answering a Horse first wager on a heads-up PLO4/PLO5/PLO6 cash river; each PLAYER counted once (cell m = mean of per-player folds / equilibrium folds). Refused: top1 > 1/3, top3 > 2/3 or players < 5. spread = relative sd of the per-player multipliers of the source all|all cell.',
    refuse: { top1: r6(REFUSE_TOP1), top3: r6(REFUSE_TOP3), minPlayers: MIN_PLAYERS },
    order: { sources: Object.keys(SOURCES), cells: ['line|size', 'all|size', 'line|all', 'all|all'] },
    spread,
    fallbackSpread: fallbackSpread ?? 0.5,
    cells,
  };
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1];
    throw new Error(`--${name} is required`);
  };
  if (argv[0] !== 'fit') {
    console.log('usage: fit --in <answers_by_player.json> --out <tables.json> --version <label>');
    return;
  }
  const rows = JSON.parse(readFileSync(resolve(arg('in')), 'utf8'));
  const t = fitPlo6RiverBluffV2(rows, arg('version'));
  writeFileSync(resolve(arg('out')), JSON.stringify(t, null, 1) + '\n');
  console.log(JSON.stringify({ spread: t.spread, fallbackSpread: t.fallbackSpread, usable: Object.entries(t.cells).filter(([, c]) => !c.refused).map(([k]) => k) }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
