/**
 * LAW theFacingBetTablesArePerPlayerOnlyWhenFacing (option omahaFacingBetTablesArePerPlayer, default OFF; PLO lead-16
 * worker people-calls 2026-12-08; docs/horse-option-authority.d/omahaFacingBetTablesArePerPlayer.md).
 *
 * omahaPeopleTablesArePerPlayer (#12996) failed its one grade in PLO5 because the per-player FOLD tables price the
 * Horses' own bets lower than the pooled ones; this option serves the per-player tables on the CALL side only.
 *  1. THE FACING FRAME: every call-pricing door (facing-bet bettor cells, hidden, river pot type, turn pot type and its
 *     paired river, turn line) returns the per-player table, every fold door that prices a Horse bet (people fold,
 *     multiway river fold, fold to a raise) the LIVE table. Fails when the fold doors are switched with the frame.
 *  2. REAL DECISIONS, option on: a PLO4/PLO5 cash decision that does not face a bet opens no facing frame and reads no
 *     per-player table; a decision that faces a bet opens it, and no decision reads a per-player fold table. Fails when
 *     the facing gate in HorseLogic.decide is removed.
 *  3. Every served row of every table this option serves: top player <= 1/3, top three <= 2/3 of its weight.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaFacingBetPeoplePrior.perPlayer.data.js';
import { OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER } from './HorseOmahaMultiwayRiverFold.perPlayer.data.js';
import { OMAHA_PEOPLE_FOLD_PER_PLAYER } from './HorseOmahaPeopleFold.perPlayer.data.js';
import { OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER } from './HorseOmahaPeoplePriorHidden.perPlayer.data.js';
import { OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS } from './HorseOmahaPeopleRaiseFold.perPlayer.data.js';
import {
  countOmahaPeopleTableReads,
  omahaDecisionFacesABet,
  omahaFacingBetPeopleTable,
  omahaMultiwayRiverFoldCells,
  omahaPeopleFoldCells,
  omahaPeoplePriorHiddenTable,
  omahaPeopleRaiseFoldCells,
  omahaRiverPotTable,
  omahaTurnLinePeopleTable,
  omahaTurnPotPairedRiverTable,
  omahaTurnPotTable,
  withOmahaFacingBetTablesPerPlayer,
} from './HorseOmahaPeopleTables.js';
import { PEOPLE_TABLES_LIVE_BASE } from './HorseOmahaPeopleTables.test-support.js';
import { OMAHA_RIVER_POT_PRIOR_PER_PLAYER } from './HorseOmahaRiverPotPrior.perPlayer.data.js';
import { OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaTurnLinePeoplePrior.perPlayer.data.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
  OMAHA_TURN_POT_PRIOR_PER_PLAYER,
} from './HorseOmahaTurnPotPrior.perPlayer.data.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';

const ON = Object.freeze({ ...PEOPLE_TABLES_LIVE_BASE, omahaFacingBetTablesArePerPlayer: true });
type Node = { gs: any; player: any };
const load = (f: string): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter((n) => ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase()));

describe('LAW theFacingBetTablesArePerPlayerOnlyWhenFacing', () => {
  it('1. inside the facing frame the call-pricing doors are per player and every fold door is live', () => {
    const call = [
      omahaFacingBetPeopleTable,
      omahaPeoplePriorHiddenTable,
      omahaRiverPotTable,
      omahaTurnPotTable,
      omahaTurnPotPairedRiverTable,
      omahaTurnLinePeopleTable,
    ] as (() => unknown)[];
    const callPer = [
      OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER,
      OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER,
      OMAHA_RIVER_POT_PRIOR_PER_PLAYER,
      OMAHA_TURN_POT_PRIOR_PER_PLAYER,
      OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
      OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER,
    ];
    const fold = [
      omahaPeopleFoldCells,
      omahaMultiwayRiverFoldCells,
      omahaPeopleRaiseFoldCells,
    ] as (() => unknown)[];
    const foldPer = [
      OMAHA_PEOPLE_FOLD_PER_PLAYER.cells,
      OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER.cells,
      OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS,
    ];
    const live = fold.map((d) => d());
    const inside = countOmahaPeopleTableReads(() =>
      withOmahaFacingBetTablesPerPlayer(true, () => [call.map((d) => d()), fold.map((d) => d())])
    );
    inside.result[0].forEach((t, i) => expect(t).toBe(callPer[i]));
    inside.result[1].forEach((t, i) => {
      expect(t).not.toBe(foldPer[i]);
      expect(t).toBe(live[i]);
    });
    expect(inside.perPlayer).toBe(call.length);
    expect(inside.perPlayerFold).toBe(0);
    expect(inside.pooled).toBe(fold.length);
  });

  it('2. real decisions, option on: the frame opens only facing a bet, and never serves a per-player fold table', () => {
    const nodes = [
      ...load('HorseOmahaBluffRollIsPriced'),
      ...load('HorseOmahaTurnPotPrior'),
      ...load('HorseOmahaPeopleRaiseFold'),
    ];
    const facing = nodes
      .filter((n) => omahaDecisionFacesABet(n.player, n.gs))
      .filter((_, i) => i < 120);
    const open = nodes
      .filter((n) => !omahaDecisionFacesABet(n.player, n.gs))
      .filter((_, i) => i < 120);
    expect(facing.length).toBeGreaterThanOrEqual(60);
    expect(open.length).toBeGreaterThanOrEqual(60);
    let openFrames = 0;
    let openPer = 0;
    let facingFrames = 0;
    let facingPer = 0;
    let perFold = 0;
    for (const n of open) {
      const r = countOmahaPeopleTableReads(() => turnPotDecide(n as never, ON, false, 1, true));
      openFrames += r.facingFrames;
      openPer += r.perPlayer;
      perFold += r.perPlayerFold;
    }
    for (const n of facing) {
      const r = countOmahaPeopleTableReads(() => turnPotDecide(n as never, ON, false, 1, true));
      facingFrames += r.facingFrames;
      facingPer += r.perPlayer;
      perFold += r.perPlayerFold;
    }
    console.info(
      `[omahaFacingBetTablesArePerPlayer] open ${open.length} frames ${openFrames} per-player reads ${openPer}; facing ${facing.length} frames ${facingFrames} per-player reads ${facingPer}; per-player fold reads ${perFold}`
    );
    expect(openFrames).toBe(0);
    expect(openPer).toBe(0);
    expect(facingFrames).toBeGreaterThanOrEqual(facing.length);
    expect(facingPer).toBeGreaterThan(0);
    expect(perFold).toBe(0);
  }, 600_000);

  it('3. every served row of the tables this option serves: top player <= 1/3, top three <= 2/3', () => {
    type Meta = { bettors?: number; topWeight?: number; top3Weight?: number; merged?: boolean };
    const out: [string, Meta][] = [];
    const walk = (name: string, o: unknown): void => {
      if (!o || typeof o !== 'object') return;
      const r = o as Record<string, unknown>;
      const n = (r.n ?? r.shown) as number | undefined;
      if (
        typeof n === 'number' &&
        n > 0 &&
        ('share' in r || 'core' in r || 'fold' in r || 'shown' in r || 'checkDown' in r)
      ) {
        out.push([name, r as Meta]);
        return;
      }
      for (const [k, v] of Object.entries(r))
        if (k !== 'families' && k !== 'perPlayer') walk(`${name}.${k}`, v);
    };
    walk('facingBet', OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER);
    walk('hidden', OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER);
    walk('riverPot', OMAHA_RIVER_POT_PRIOR_PER_PLAYER);
    walk('turnPot', OMAHA_TURN_POT_PRIOR_PER_PLAYER);
    walk('pairedRiver', OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER);
    walk('turnLine', OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER);
    expect(out.length).toBeGreaterThanOrEqual(150);
    const bad = out.filter(
      ([, m]) =>
        !m ||
        !(m.bettors! >= 1) ||
        !(m.topWeight! <= 1 / 3 + 1e-9) ||
        !(m.top3Weight! <= 2 / 3 + 1e-9) ||
        typeof m.merged !== 'boolean'
    );
    expect(bad.map(([k]) => k)).toEqual([]);
  });
});
