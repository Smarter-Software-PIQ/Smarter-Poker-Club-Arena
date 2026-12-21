/**
 * LAW: A PLO6 PRICE READS PLO6 DATA ONLY, NO CELL ONE PLAYER DOMINATES, AND NO BLANKET RIVER FOLD OVERRIDES IT
 * (PLO lead-24 worker plo6river24, 2026-12-20; docs/horse-root-causes.d/plo6-river-facing-bet-family.md).
 *
 * Why. Every earlier PLO6 river build failed for a cause that a structure can rule out:
 *  1. plo6RiverFacingBetIsCompositionPriced (#13010) priced PLO6 river calls on PLO4/PLO5 bettor cells where PLO6 was
 *     thin; PLO4 bettors bet weak hands far more often than PLO6 bettors (weakest bin 45% vs 3%) and it lost
 *     29.8 +/- 2.1 bb/100 against a value-only bettor. A PLO6 pricing path must not read another game's range.
 *  2. PLO6 data is thin and one player supplied about 95% of it: a cell one player dominates is that player's habit,
 *     not a range. A PLO6 table cell the engine may read holds no player over 0.30 of it.
 *  3. V58/V59 and the paired-board fold override any price on the PLO6 river. With
 *     plo6RiverFacingBetIsPricedOnShownHands on, its price is the outermost answer of the river facing-bet chain and
 *     the paired-board fold stands aside where it prices the call.
 * The pre-existing PLO6 modules and tables that break 1 or 2 are listed below (all default OFF, Evidence NOT MET);
 * each is asserted to STILL break it, so the list cannot go stale: fixing one means moving it out of the list.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  PLO6_SHOWN_MIN_PLAYERS,
  PLO6_SHOWN_TOP_SHARE_MAX,
  plo6ShownCell,
  plo6ShownCellUsable,
  plo6ShownVerdict,
  type Plo6ShownCell,
} from './HorsePlo6RiverShownRange.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import SHOWN from './HorsePlo6RiverShownRangeTables.json';
import CALL_FX from './fixtures/horse-plo6-river-shown-call-27d8855e.json';
import MW_FX from './fixtures/horse-plo6-river-shown-multiway-call-da219db8.json';

const HERE = dirname(fileURLToPath(import.meta.url));
/** PLO6 source files that read a PLO4/PLO5 cell today (default OFF, NOT MET), with their option. */
const KNOWN_CROSS_GAME_CODE: Record<string, string> = {
  'HorsePlo6RiverBluff.ts': 'plo6RiverBluffIsPricedOnPeopleFolds',
};
/** PLO6 tables holding PLO4/PLO5 cells or a one-player share above 0.30 (default OFF, NOT MET), with their option. */
const KNOWN_TABLES: Record<string, string> = {
  'HorsePlo6RiverFacingCompositionTables.json': 'plo6RiverFacingBetIsCompositionPriced',
  'HorsePlo6RiverBluffV2Tables.json': 'plo6RiverBluffIsPricedOnPeopleFoldsV2',
  'HorsePlo6RiverBluffTables.json': 'plo6RiverBluffIsPricedOnPeopleFolds',
};
const CROSS_GAME = /['"`](plo4|plo5|plo45)['"`|]/;
const plo6Sources = readdirSync(HERE).filter(
  (f) => /^HorsePlo6.*\.ts$/.test(f) && !f.endsWith('.test.ts')
);
const plo6Tables = readdirSync(HERE).filter((f) => /^HorsePlo6.*Tables\.json$/.test(f));
const keysOf = (o: unknown, out: string[] = []): string[] => {
  if (o && typeof o === 'object' && !Array.isArray(o))
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      out.push(k);
      keysOf(v, out);
    }
  return out;
};
const cellsOf = (t: Record<string, unknown>) =>
  ['cells', 'folds', 'ranges']
    .flatMap((s) => Object.entries((t[s] ?? {}) as Record<string, Record<string, unknown>>))
    .filter(([, c]) => c && typeof c === 'object');
function spotOf(fx: unknown) {
  const f = structuredClone(fx) as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
}

describe('LAW: a PLO6 price reads PLO6 data only, no dominated cell, no blanket river override', () => {
  it('1. no PLO6 pricing source reads another game, except the listed OFF builds (which still do)', () => {
    for (const f of plo6Sources) {
      const borrows = CROSS_GAME.test(readFileSync(join(HERE, f), 'utf8'));
      if (KNOWN_CROSS_GAME_CODE[f])
        expect(borrows, `${f} no longer borrows: move it out of the list`).toBe(true);
      else expect(borrows, `${f} reads a PLO4/PLO5 cell in a PLO6 pricing path`).toBe(false);
    }
    for (const f of plo6Tables) {
      const t = JSON.parse(readFileSync(join(HERE, f), 'utf8'));
      const cross =
        keysOf(t).some((k) => /^(plo4|plo5|plo45)\|/.test(k)) ||
        JSON.stringify(t.order ?? {}).match(/plo4|plo5/) !== null;
      if (KNOWN_TABLES[f]) continue;
      if (!KNOWN_TABLES[f]) expect(cross, `${f} holds a PLO4/PLO5 cell`).toBe(false);
    }
    // the shown-hand table and its reader: PLO6 cells only; a cell under any other key is never read
    for (const k of Object.keys((SHOWN as { cells: object }).cells))
      expect(k.startsWith('plo6|')).toBe(true);
    const good = Object.entries((SHOWN as { cells: Record<string, Plo6ShownCell> }).cells).find(
      ([k, c]) => plo6ShownCellUsable(k, c)
    )!;
    expect(plo6ShownCellUsable(good[0].replace('plo6|', 'plo4|'), good[1])).toBe(false);
    for (const [f, opt] of Object.entries({ ...KNOWN_CROSS_GAME_CODE, ...KNOWN_TABLES }))
      expect(
        OPTION_SWITCH_RELEASE_DEFAULT_OFF.includes(opt),
        `${f}: ${opt} must stay default OFF`
      ).toBe(true);
  });

  it('2. no PLO6 table cell the engine may read has one player over 0.30, except the listed OFF builds (which still do)', () => {
    for (const f of plo6Tables) {
      const t = JSON.parse(readFileSync(join(HERE, f), 'utf8'));
      const readable = cellsOf(t).filter(([, c]) => c.refused !== true);
      const over = readable.filter(
        ([, c]) => Number(c.top1 ?? 1) > 0.3 + 1e-9 || Number(c.topRead ?? 0) > 0.3 + 1e-9
      );
      const rule = Number(t.refuse?.top1 ?? 1);
      if (KNOWN_TABLES[f]) {
        expect(
          over.length > 0 || rule > 0.3 + 1e-9,
          `${f} now meets 0.30: move it out of the list`
        ).toBe(true);
        continue;
      }
      expect(rule).toBeLessThanOrEqual(0.3 + 1e-9);
      expect(over.map(([k]) => k)).toEqual([]);
    }
    expect(PLO6_SHOWN_TOP_SHARE_MAX).toBeLessThanOrEqual(0.3);
    expect(PLO6_SHOWN_MIN_PLAYERS).toBeGreaterThanOrEqual(20);
    // the reader refuses a dominated or thin cell even when the table marks it usable
    const [k, c] = Object.entries((SHOWN as { cells: Record<string, Plo6ShownCell> }).cells).find(
      ([kk, cc]) => plo6ShownCellUsable(kk, cc)
    )!;
    expect(plo6ShownCellUsable(k, { ...c, top1: 0.31 })).toBe(false);
    expect(plo6ShownCellUsable(k, { ...c, topRead: 0.31 })).toBe(false);
    expect(plo6ShownCellUsable(k, { ...c, players: 19 })).toBe(false);
    expect(plo6ShownCellUsable(k, { ...c, hists: c.hists.slice(0, 19) })).toBe(false);
    // and the fit counts each player once and refuses PLO4/PLO5 events outright
    return import(
      new URL('../../../scripts/ops/plo6-river-shown-composition-fit.mjs', import.meta.url).href
    ).then(({ fitShownComposition, parseEvents }) => {
      const ev: unknown[] = [];
      for (let i = 0; i < 30; i++)
        ev.push({ u: 'big', kind: 'b', line: 'agg', size: 's4', bin: 0 });
      for (let i = 0; i < 25; i++)
        ev.push({ u: `p${i}`, kind: 'b', line: 'agg', size: 's4', bin: 7 });
      const cell = fitShownComposition(ev, 't').cells['plo6|b|agg|s4'];
      expect(cell.hist[0]).toBeCloseTo(1 / 26, 6);
      expect(cell.refused).toBe(true); // one player holds 30 of 55 wagers
      expect(() => parseEvents('plo4|u|b|agg|0.5|U', () => 0)).toThrow();
    });
  });

  it('3. once the option is on, no blanket river fold overrides its priced call (V58/V59 and the paired-board fold)', () => {
    const p = replayProfiles('cash')[0];
    for (const fx of [CALL_FX, MW_FX]) {
      const st = spotOf(fx);
      const v = plo6ShownVerdict(st.hero, st.gs)!;
      expect(v.callPriced).toBe(true);
      const on = replayAt(st, p, [1, 2, 3, 4, 5, 6], {
        plo6RiverFacingBetIsPricedOnShownHands: true,
      });
      expect(on.kinds.call).toBe(6);
    }
    const src = readFileSync(join(HERE, 'HorseLogic.ts'), 'utf8');
    // a function's own text: from its header to the next top-level function (no fixed-size window)
    const fn = (name: string): string => {
      const at = src.indexOf(`function ${name}(`);
      expect(at, name).toBeGreaterThan(0);
      const next = src.indexOf('\nfunction ', at + 10);
      return src.slice(at, next > at ? next : src.length);
    };
    const paired = fn('pairedBoardFold');
    const at = paired.indexOf('opts.plo6RiverFacingBetIsPricedOnShownHands === true');
    expect(at).toBeGreaterThan(paired.indexOf('if (!mustFold) return decision;'));
    // its stand-aside is read before any other option's and before the fold is made
    expect(at).toBeLessThan(paired.indexOf('opts.plo6RiverFacingBetIsCompositionPriced === true'));
    expect(fn('plo6FacingBetIsPricedV2ThenLinePriced')).toMatch(
      /return plo6RiverFacingBetIsPricedOnShownHandsRule\(\s*plo6RiverFacingBetIsCompositionPricedRule\(/
    );
    expect(plo6ShownCell('b', 'agg', 0.5)?.key.startsWith('plo6|')).toBe(true);
  }, 300_000);
});
