/**
 * LAW (guard, real nodes) theRiverOnlyPeoplePriorActsOnlyOnTheRiver (option omahaRiverFacingBetPriorIsPeopleMeasured,
 * default OFF; PLO lead-17 worker river-restore 2026-12-09;
 * docs/horse-option-authority.d/omahaRiverFacingBetPriorIsPeopleMeasured.md).
 *
 * The option lets omahaFacingBetPriorIsPeopleMeasured's price act on the river only, through that option's own code
 * path behind a street gate (HorseOmahaFacingBetPeoplePrior.omahaRiverOnlyPeoplePriorActs). On real PLO4/PLO5 cash
 * decisions recorded by earlier lanes, decided by the engine's own decide with the live people-priced options on and
 * the parent option OFF:
 *  1. it NEVER changes a decision that is not on the river (action and amount identical) and fires no receipt there;
 *  2. on the river it changes real decisions, and every change carries its receipt;
 *  3. where the gate is open its decision is the parent option's decision (the same code path, not a copy);
 *  4. where the river bettor raised the flop or the turn its decision is the decision with the option off;
 *  5. with the parent option on it adds nothing; absent decides exactly as off.
 * Remove the street test from the gate and (1) fails; remove the earlier-raise test and (4) fails.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';
import { PEOPLE_TABLES_LIVE_BASE } from './HorseOmahaPeopleTables.test-support.js';
import {
  omahaRiverBettorRaisedEarlier,
  omahaRiverOnlyPeoplePriorActs,
} from './HorseOmahaFacingBetPeoplePrior.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';

const OPTION = 'omahaRiverFacingBetPriorIsPeopleMeasured';
const PARENT = 'omahaFacingBetPriorIsPeopleMeasured';
const PRICED = 'omaha_river_only_people_prior_priced';
const CHANGED = 'omaha_river_only_people_prior_changed';
/** Production's people-priced options with the parent OFF (its state since 2026-12-08). */
const OFF: Readonly<Record<string, boolean>> = Object.freeze({
  ...PEOPLE_TABLES_LIVE_BASE,
  [PARENT]: false,
});
const ON = Object.freeze({ ...OFF, [OPTION]: true });
const PARENT_ON = Object.freeze({ ...OFF, [PARENT]: true });
type Node = { gs: any; player: any };
const load = (f: string, every = 1): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter((_, i) => i % every === 0);
const NODES: Node[] = [
  ...load('HorseOmahaTurnPotPrior'),
  ...load('HorseOmahaBluffRollIsPriced'),
  ...load('HorseOmahaPeopleRaiseFold'),
  ...load('HorseOptionTailCost'),
  ...load('HorseOmahaTurnLinePeoplePrior'),
  ...load('HorseOmahaFacingBetPriced', 2),
].filter((n) => ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase()));
const same = (a: { decision: any }, b: { decision: any }): boolean =>
  a.decision.action === b.decision.action &&
  (a.decision.amount ?? null) === (b.decision.amount ?? null);
const river = (n: Node): boolean => String(n.gs.stage) === 'river';

describe('LAW theRiverOnlyPeoplePriorActsOnlyOnTheRiver', () => {
  it('ships dark: release default off', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPTION);
  });

  it('the gate: the river, and a river bettor who raised neither the flop nor the turn', () => {
    const h = (rows: [string, number, string, number][]) =>
      rows.map(([stage, seat, action, amount]) => ({ stage, seat, action, amount }));
    // a plain river bet
    const plain = h([
      ['turn', 3, 'bet', 4],
      ['turn', 2, 'call', 4],
      ['river', 3, 'check', 0],
      ['river', 2, 'bet', 20],
    ]);
    expect(omahaRiverBettorRaisedEarlier(plain)).toBe(false);
    expect(omahaRiverOnlyPeoplePriorActs('river', plain)).toBe(true);
    expect(omahaRiverOnlyPeoplePriorActs('turn', plain)).toBe(false);
    expect(omahaRiverOnlyPeoplePriorActs('flop', plain)).toBe(false);
    expect(omahaRiverOnlyPeoplePriorActs('preflop', plain)).toBe(false);
    // the 2026-12-08 line: he raised the turn bet, then moved in on the river
    const raisedTurn = h([
      ['flop', 3, 'check', 0],
      ['flop', 2, 'check', 0],
      ['turn', 3, 'bet', 3.69],
      ['turn', 2, 'raise', 13.5],
      ['turn', 3, 'call', 9.81],
      ['river', 3, 'check', 0],
      ['river', 2, 'all_in', 34.12],
    ]);
    expect(omahaRiverBettorRaisedEarlier(raisedTurn)).toBe(true);
    expect(omahaRiverOnlyPeoplePriorActs('river', raisedTurn)).toBe(false);
    // a flop check-raise, a river raise over the Horse's bet
    const checkRaisedFlop = h([
      ['flop', 2, 'check', 0],
      ['flop', 3, 'bet', 5],
      ['flop', 2, 'all_in', 18],
      ['flop', 3, 'call', 13],
      ['river', 3, 'bet', 10],
      ['river', 2, 'raise', 40],
    ]);
    expect(omahaRiverBettorRaisedEarlier(checkRaisedFlop)).toBe(true);
    // the OTHER player raised earlier, not the river bettor: the gate stays open
    const otherRaised = h([
      ['turn', 2, 'bet', 4],
      ['turn', 3, 'raise', 14],
      ['turn', 2, 'call', 10],
      ['river', 2, 'bet', 30],
    ]);
    expect(omahaRiverBettorRaisedEarlier(otherRaised)).toBe(false);
    // an all-in for less than the standing bet is a call, not the river wager
    const shortCall = h([
      ['turn', 2, 'bet', 4],
      ['turn', 3, 'raise', 14],
      ['turn', 2, 'call', 10],
      ['river', 2, 'bet', 30],
      ['river', 3, 'all_in', 12],
    ]);
    expect(omahaRiverBettorRaisedEarlier(shortCall)).toBe(false);
    expect(omahaRiverBettorRaisedEarlier(undefined)).toBe(false);
    expect(omahaRiverBettorRaisedEarlier([])).toBe(false);
  });

  it('real nodes: never a non-river change; river changes carry the receipt; the open gate is the parent', () => {
    const count = { nonRiver: 0, river: 0, riverChanged: 0, gateShut: 0, unreceipted: 0 };
    const kinds = new Map<string, number>();
    for (const n of NODES) {
      const off = turnPotDecide(n, OFF);
      const on = turnPotDecide(n, ON);
      expect(off.fired.has(PRICED)).toBe(false);
      expect(off.fired.has(CHANGED)).toBe(false);
      if (!river(n)) {
        count.nonRiver++;
        expect(same(off, on)).toBe(true);
        expect(on.fired.has(PRICED)).toBe(false);
        expect(on.fired.has(CHANGED)).toBe(false);
        continue;
      }
      count.river++;
      if (omahaRiverBettorRaisedEarlier(n.gs.actionHistory)) {
        count.gateShut++;
        expect(same(off, on)).toBe(true);
        expect(on.fired.has(PRICED)).toBe(false);
        continue;
      }
      // the same code path: the open gate decides what the parent option decides
      expect(same(turnPotDecide(n, PARENT_ON), on)).toBe(true);
      if (!same(off, on)) {
        count.riverChanged++;
        const k = `${off.decision.action}>${on.decision.action}`;
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
        if (off.decision.action !== on.decision.action && !on.fired.has(CHANGED))
          count.unreceipted++;
      }
    }
    console.info(`[${OPTION}] ${JSON.stringify(count)} changes ${JSON.stringify([...kinds])}`);
    expect(count.nonRiver).toBeGreaterThanOrEqual(300);
    expect(count.river).toBeGreaterThanOrEqual(100);
    expect(count.riverChanged).toBeGreaterThanOrEqual(5);
    expect(count.unreceipted).toBe(0);
  }, 900_000);

  it('second look: never a non-river change there either', () => {
    for (const n of NODES.filter((x, i) => !river(x) && i % 6 === 0))
      expect(same(turnPotDecide(n, OFF, true), turnPotDecide(n, ON, true))).toBe(true);
  }, 900_000);

  it('with the parent on it adds nothing; absent decides exactly as off', () => {
    for (const n of NODES.filter((_, i) => i % 5 === 0)) {
      const parent = turnPotDecide(n, PARENT_ON);
      const both = turnPotDecide(n, { ...PARENT_ON, [OPTION]: true });
      expect(same(parent, both)).toBe(true);
      expect(both.fired.has(PRICED)).toBe(false);
      expect(same(turnPotDecide(n, { ...OFF, [OPTION]: false }), turnPotDecide(n, OFF))).toBe(true);
    }
  }, 900_000);
});
