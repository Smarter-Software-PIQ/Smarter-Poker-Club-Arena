import { beforeEach, describe, expect, it } from 'vitest';
import {
  ADD_ON_COVER_SPARE,
  COVERED_POOL_CEILINGS_COMPILED,
  COVERED_POOL_CEILING_BOUNTY_SETTING,
  COVERED_POOL_CEILING_FREE_BUY_SETTING,
  COVERED_POOL_CEILING_REBUY_MTT_SETTING,
  COVER_READING_TTL_MS,
  coveredPoolCeilingsFrom,
  guaranteeCoverNow,
  guaranteeCoverReading,
  guaranteedEventKind,
  horseAddOnsThatFit,
  horseLateEntriesThatFit,
  horseRebuyStanceNow,
  horseRebuyStanceOf,
  markGuaranteeCover,
  noteHorseOptionalBuys,
  paidEntryWorth,
  resetGuaranteeCoverReadings,
  type GuaranteeCoverReading,
} from './horsesPassOnceTheGuaranteeIsCovered.js';
import { horsesTakingAddOn, HORSE_ADDON_PARTICIPATION_RATE } from './FreeBuy.js';

const BOUNTY_20 = {
  tournament_type: 'MTT',
  guaranteed_prize: 1000,
  buy_in_amount: 18,
  buy_in_fee: 2,
  is_bounty: true,
  is_rebuy: true,
  rebuy_cost: 20,
};
const NIGHTLY = {
  tournament_type: 'MTT',
  guaranteed_prize: 35000,
  buy_in_amount: 31.5,
  buy_in_fee: 3.5,
  is_rebuy: true,
  rebuy_cost: 35,
};
const FREE_BUY = {
  tournament_type: 'MTT',
  guaranteed_prize: 500,
  buy_in_amount: 0,
  buy_in_fee: 0,
  free_buy: true,
  is_rebuy: true,
  rebuy_cost: 1,
};
const ON = { bounty: 137, rebuyMtt: 125, freeBuy: 150 };
const reading = (over: Partial<GuaranteeCoverReading> = {}): GuaranteeCoverReading => ({
  guarantee: 1000,
  netCoverage: 0,
  entryWorth: 18,
  ceilingPct: 137,
  ...over,
});

beforeEach(() => resetGuaranteeCoverReadings());

describe('the published ceilings', () => {
  it('are off compiled, and off for anything unreadable or out of range', () => {
    expect(COVERED_POOL_CEILINGS_COMPILED).toEqual({ bounty: 0, rebuyMtt: 0, freeBuy: 0 });
    expect(coveredPoolCeilingsFrom(null)).toBe(COVERED_POOL_CEILINGS_COMPILED);
    expect(coveredPoolCeilingsFrom({ values: {} })).toEqual(COVERED_POOL_CEILINGS_COMPILED);
    const read = (n: unknown) =>
      coveredPoolCeilingsFrom({
        values: { [COVERED_POOL_CEILING_BOUNTY_SETTING]: n as number },
      }).bounty;
    for (const bad of [0, 1, 99, 401, 137.5, Number.NaN, '137', null]) expect(read(bad)).toBe(0);
    expect(read(100)).toBe(100);
    expect(read(400)).toBe(400);
    expect(
      coveredPoolCeilingsFrom({
        values: {
          [COVERED_POOL_CEILING_BOUNTY_SETTING]: 137,
          [COVERED_POOL_CEILING_REBUY_MTT_SETTING]: 125,
          [COVERED_POOL_CEILING_FREE_BUY_SETTING]: 150,
        },
      })
    ).toEqual(ON);
  });

  it('sorts an event into the ceiling it answers to', () => {
    expect(guaranteedEventKind(BOUNTY_20)).toBe('bounty');
    expect(guaranteedEventKind(NIGHTLY)).toBe('rebuyMtt');
    expect(guaranteedEventKind(FREE_BUY)).toBe('freeBuy');
    expect(guaranteedEventKind({ ...NIGHTLY, guaranteed_prize: 0 })).toBeNull();
    expect(guaranteedEventKind({ ...NIGHTLY, is_rebuy: false })).toBeNull();
    expect(guaranteedEventKind({ ...NIGHTLY, tournament_type: 'SNG' })).toBeNull();
    expect(guaranteedEventKind({ ...NIGHTLY, buy_in_amount: 'x' })).toBeNull();
    expect(paidEntryWorth(BOUNTY_20)).toBe(18);
    expect(paidEntryWorth(FREE_BUY)).toBe(1);
    expect(paidEntryWorth({ buy_in_amount: 0 })).toBe(0);
  });
});

describe('the reading the guard publishes', () => {
  const funding = { guarantee: 1000, net_coverage: 1010 };
  it('is nothing while no ceiling is published for the kind of event', () => {
    expect(guaranteeCoverReading(COVERED_POOL_CEILINGS_COMPILED, BOUNTY_20, funding)).toBeNull();
    expect(guaranteeCoverReading({ ...ON, bounty: 0 }, BOUNTY_20, funding)).toBeNull();
  });
  it('is nothing for an answer that cannot be trusted: null is never covered', () => {
    for (const bad of [
      null,
      undefined,
      'x',
      {},
      { net_coverage: null },
      { net_coverage: 'x' },
      { net_coverage: -1 },
      { net_coverage: 5, guarantee: 0 },
    ])
      expect(guaranteeCoverReading(ON, BOUNTY_20, bad)).toBeNull();
    expect(guaranteeCoverReading(ON, { ...FREE_BUY, rebuy_cost: null }, funding)).toBeNull();
  });
  it('carries the guarantee, the coverage, what an entry is worth and the ceiling', () => {
    expect(guaranteeCoverReading(ON, BOUNTY_20, funding)).toEqual({
      guarantee: 1000,
      netCoverage: 1010,
      entryWorth: 18,
      ceilingPct: 137,
    });
  });
});

describe('how a Horse answers once the guarantee is covered', () => {
  it('decides as before while nothing is known or the guarantee is short', () => {
    expect(horseRebuyStanceOf(null)).toBe('ordinary');
    expect(horseRebuyStanceOf(reading({ netCoverage: 999.99 }))).toBe('ordinary');
  });
  it('buys back only in a thin field between the guarantee and the ceiling', () => {
    expect(horseRebuyStanceOf(reading({ netCoverage: 1000 }))).toBe('thinFieldOnly');
    // 1,370 is the ceiling: one more 18 fits at 1,352 and not at 1,353.
    expect(horseRebuyStanceOf(reading({ netCoverage: 1352 }))).toBe('thinFieldOnly');
    expect(horseRebuyStanceOf(reading({ netCoverage: 1353 }))).toBe('pass');
    expect(horseRebuyStanceOf(reading({ netCoverage: 5000 }))).toBe('pass');
  });
  it('takes only the add-ons that fit, and never fewer than cover a short guarantee', () => {
    expect(horseAddOnsThatFit(null)).toBeNull();
    expect(horseAddOnsThatFit(reading({ netCoverage: 1370 }))).toBe(0);
    expect(horseAddOnsThatFit(reading({ netCoverage: 1200 }))).toBe(9); // 170 / 18, rounded down
    // Short by 900 at a 100% ceiling: 50 cover it, 63 with the spare quarter.
    const short = reading({ netCoverage: 100, ceilingPct: 100 });
    expect(horseAddOnsThatFit(short)).toBe(Math.ceil((900 * ADD_ON_COVER_SPARE) / 18));
    expect(horseAddOnsThatFit(short)! * 18).toBeGreaterThanOrEqual(900);
  });
  it('lowers late entries only for an event that is already covered', () => {
    expect(horseLateEntriesThatFit(null, 7, true)).toBe(7);
    expect(horseLateEntriesThatFit(reading({ netCoverage: 400 }), 7, true)).toBe(7);
    expect(horseLateEntriesThatFit(reading({ netCoverage: 1300 }), 7, true)).toBe(3);
    expect(horseLateEntriesThatFit(reading({ netCoverage: 1370 }), 7, true)).toBe(0);
    // A free entry adds nothing to the pool.
    expect(horseLateEntriesThatFit(reading({ netCoverage: 1370 }), 7, false)).toBe(7);
  });
  it('caps the owner 80% without changing who is first in the draw', () => {
    const field = Array.from({ length: 50 }, (_, i) => `horse-${i}`);
    const all = horsesTakingAddOn(field, 'event', HORSE_ADDON_PARTICIPATION_RATE);
    expect(all).toHaveLength(40);
    expect(horsesTakingAddOn(field, 'event', 0.8, new Set(), null)).toEqual(all);
    expect(horsesTakingAddOn(field, 'event', 0.8, new Set(), 99)).toEqual(all);
    expect(horsesTakingAddOn(field, 'event', 0.8, new Set(), 12)).toEqual(all.slice(0, 12));
    expect(horsesTakingAddOn(field, 'event', 0.8, new Set(), 0)).toEqual([]);
    // Buyers count toward the total: 12 in all, 5 already bought, 7 more.
    const took = new Set(all.slice(0, 5));
    expect(horsesTakingAddOn(field, 'event', 0.8, took, 12)).toEqual(all.slice(5, 12));
  });
});

describe('the standing reading', () => {
  const NOW = 1_800_000_000_000;
  it('lapses to not known, and a null reading clears it', () => {
    markGuaranteeCover('e', reading({ netCoverage: 1400 }), NOW);
    expect(horseRebuyStanceNow('e', NOW)).toBe('pass');
    expect(horseRebuyStanceNow('other', NOW)).toBe('ordinary');
    expect(horseRebuyStanceNow('e', NOW + COVER_READING_TTL_MS)).toBe('ordinary');
    markGuaranteeCover('e', reading({ netCoverage: 1400 }), NOW);
    markGuaranteeCover('e', null, NOW);
    expect(guaranteeCoverNow('e', NOW)).toBeNull();
    expect(horseRebuyStanceNow(null, NOW)).toBe('ordinary');
  });
  it('counts a yes at once, so Horses answering together do not share one room', () => {
    markGuaranteeCover('e', reading({ netCoverage: 1340 }), NOW);
    expect(horseRebuyStanceNow('e', NOW)).toBe('thinFieldOnly');
    noteHorseOptionalBuys('e', 1, NOW);
    expect(guaranteeCoverNow('e', NOW)?.netCoverage).toBe(1358);
    expect(horseRebuyStanceNow('e', NOW)).toBe('pass');
    noteHorseOptionalBuys('unknown', 3, NOW); // no reading: nothing to count against
    expect(guaranteeCoverNow('unknown', NOW)).toBeNull();
  });
});

/* ── WHERE THE POOL LANDS ────────────────────────────────────────────────────
   Replays the two shapes measured on 2026-12-31 through the decisions above.
   Every bust is treated as thin (the worst case for the pool: the December 27
   rule lifts every no), the guard reads every `readEvery` busts as it does
   every two minutes, and the add-on is the owner's 80% of the Horses left. */
function replay(p: {
  guarantee: number;
  worth: number;
  ceilingPct: number;
  entrants: number;
  busts: number;
  leftAtAddOn: number;
  readEvery: number;
  rule: boolean;
}): { pool: number; rebuys: number; addOns: number } {
  resetGuaranteeCoverReadings();
  const id = 'replay';
  let pool = p.entrants * p.worth;
  let rebuys = 0;
  const read = () =>
    markGuaranteeCover(
      id,
      p.rule
        ? {
            guarantee: p.guarantee,
            netCoverage: pool,
            entryWorth: p.worth,
            ceilingPct: p.ceilingPct,
          }
        : null
    );
  read();
  for (let bust = 0; bust < p.busts; bust += 1) {
    if (bust % p.readEvery === 0) read();
    const stance = horseRebuyStanceNow(id);
    if (stance === 'pass') continue;
    // 'ordinary' in a thin field and 'thinFieldOnly' both buy back.
    if (stance !== 'ordinary') noteHorseOptionalBuys(id, 1);
    pool += p.worth;
    rebuys += 1;
  }
  read();
  const field = Array.from({ length: p.leftAtAddOn }, (_, i) => `h${i}`);
  const fit = horseAddOnsThatFit(guaranteeCoverNow(id));
  const addOns = horsesTakingAddOn(field, id, 0.8, new Set(), fit).length;
  return { pool: pool + addOns * p.worth, rebuys, addOns };
}

describe('where the pool lands', () => {
  const bounty = {
    guarantee: 1000,
    worth: 18,
    ceilingPct: 137,
    entrants: 46,
    busts: 123,
    leftAtAddOn: 26,
    readEvery: 4,
  };
  it('a 1,000 guaranteed 20 chip bounty: 3,462 as it ran, inside 1,000 to 1,375 with the rule', () => {
    const before = replay({ ...bounty, rule: false });
    expect(before.rebuys).toBe(123);
    expect(before.pool).toBe((46 + 123 + 20) * 18); // 3,402: the night's 3,462 had 21 add-ons
    const after = replay({ ...bounty, rule: true });
    expect(after.pool).toBeGreaterThanOrEqual(1000);
    expect(after.pool).toBeLessThanOrEqual(1375);
    expect(after.rebuys).toBeLessThan(35);
  });

  const nightly = {
    guarantee: 35000,
    worth: 31.5,
    ceilingPct: 125,
    entrants: 525,
    busts: 431,
    leftAtAddOn: 432,
    readEvery: 16,
  };
  it('a 35,000 guaranteed rebuy MTT: 42,400 as it ran on 12-31, and never past 43,750', () => {
    const before = replay({ ...nightly, rule: false });
    expect(before.addOns).toBe(345);
    expect(Math.round(before.pool)).toBe(40982);
    const after = replay({ ...nightly, rule: true });
    expect(after.pool).toBeGreaterThanOrEqual(35000);
    expect(after.pool).toBeLessThanOrEqual(35000 * 1.25);
    // The field of the fourteen days before (793 entrants, 694 busts bought back).
    const old = { ...nightly, entrants: 793, busts: 694, leftAtAddOn: 595 };
    expect(replay({ ...old, rule: false }).pool).toBeGreaterThan(60000);
    const oldAfter = replay({ ...old, rule: true });
    expect(oldAfter.pool).toBeGreaterThanOrEqual(35000);
    expect(oldAfter.pool).toBeLessThanOrEqual(35000 * 1.25);
  });

  it('never leaves a guarantee short that the Horses in the event could cover', () => {
    // Short at the add-on with a 100% ceiling: the add-ons cover it with room to spare.
    const short = replay({
      guarantee: 35000,
      worth: 31.5,
      ceilingPct: 100,
      entrants: 600,
      busts: 200,
      leftAtAddOn: 500,
      readEvery: 16,
      rule: true,
    });
    expect(short.pool).toBeGreaterThanOrEqual(35000);
  });
});
