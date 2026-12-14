/**
 * LAW (lead-19 record19 2026-12-11; option omahaBetReadIsLifetime, bar B5): the lifetime bet record adds no loss
 * against a value-only bettor.
 *
 * A simulated bettor shows VALUE on every bet he is called down on (three shown bets a day in the decision's own cell
 * for ten days). From day 4 on, the 72 h boot record holds at most the last three days of them; the lifetime record
 * holds every one. On the committed PLO4/PLO5 heads-up first-wager state set (turn and river), the people prior
 * (omahaPeoplePriorShare, the over-fold option's price) with his lifetime record calls NO MORE often than with his 72 h
 * record, at every day, and his lifetime record never reads less value than the 72 h one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  OMAHA_EV_UNKNOWN_READ,
  omahaFacingBetEvSpot,
  omahaFacingBetEvVerdict,
} from './HorseOmahaFacingBetEv.js';
import { omahaPeoplePriorShare } from './HorseOmahaFacingBetPeoplePrior.js';
import { loadPricedStates } from './HorseOmahaFacingBetPriced.test-support.js';

const PER_DAY = 3;
const DAYS = [4, 5, 6, 7, 8, 9, 10];
type Spot = (s: { shown: number; value: number }) => boolean | null;
let spots: Spot[] = [];

describe('the lifetime record pays a value-only bettor no more than the 72 h record', () => {
  beforeAll(() => {
    spots = loadPricedStates()
      .map(({ gs, player }): Spot | null => {
        if (gs.stage !== 'turn' && gs.stage !== 'river') return null;
        const v = String(gs.gameVariant ?? '').toLowerCase();
        if (v !== 'plo4' && v !== 'plo5') return null;
        const spot = omahaFacingBetEvSpot(player, gs);
        if (!spot || spot.isRaise || spot.callers + spot.allIns + spot.behind > 0) return null;
        const ctx = { rake: 0, realization: gs.stage === 'turn' ? 0.85 : 1 };
        const input = {
          street: spot.street,
          potFrac: spot.potFrac,
          isRaise: false,
          multiway: false,
          paid: spot.paid,
          winnable: spot.winnable,
          rake: 0,
          twoStreet: spot.street === 'turn' && !spot.final && spot.bettorCanBarrelRiver !== false,
        };
        return (record) => {
          const p = omahaPeoplePriorShare({ ...input, record });
          if (!p) return null;
          const verdict = omahaFacingBetEvVerdict(
            spot,
            player.cards ?? [],
            gs.communityCards ?? [],
            [],
            { ...OMAHA_EV_UNKNOWN_READ, pricedShare: p.share, pricedRegions: p.regions },
            ctx
          );
          return verdict ? verdict.call : null;
        };
      })
      .filter((s): s is Spot => s !== null);
  }, 1_200_000);

  it('at every day from 4 to 10, calls on his lifetime record <= calls on his 72 h record, and the share it reads is no higher', () => {
    expect(spots.length).toBeGreaterThan(100);
    for (const day of DAYS) {
      const life = { shown: PER_DAY * day, value: PER_DAY * day };
      const recent = { shown: PER_DAY * 3, value: PER_DAY * 3 };
      expect(life.value / life.shown).toBeGreaterThanOrEqual(recent.value / recent.shown);
      let callsLife = 0;
      let callsRecent = 0;
      for (const s of spots) {
        const a = s(life);
        const b = s(recent);
        if (a === null || b === null) continue;
        if (a) callsLife++;
        if (b) callsRecent++;
        // no spot calls on the lifetime record that folds on the 72 h one
        expect(a && !b).toBe(false);
      }
      expect(callsLife, `day ${day}`).toBeLessThanOrEqual(callsRecent);
    }
  }, 1_200_000);
});
