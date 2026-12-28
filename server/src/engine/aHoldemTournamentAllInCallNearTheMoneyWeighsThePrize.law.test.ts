/**
 * LAW (PLO lead-28 worker nashcalls28, 2026-12-27; bars: lane nashcalls28/BARS-NASHCALLS.md, hashed before this code):
 * holdemTournamentAllInCallNearTheMoneyWeighsThePrize and holdemTournamentNearTheMoneyIsTenPercentOfTheField.
 *
 * The Nov 15 payout-aware push/fold option (nashPushFoldIcm) was replayed on 13,674 real hands: its calls were right,
 * its first-in shoves before the money too tight, so the whole option stays off. The first option here is its call
 * half alone; the second widens that option's band before the money to the owner's (within a tenth of the field).
 *
 *  1. Off is off: unset equals explicit false, seed for seed; no receipt.
 *  2. On, the call of a lone first-in all in is tighter in the money and on the bubble, and the ONLY change on any
 *     seed is a call that became a fold.
 *  3. It is the old option's call, exactly: seed for seed the pair (this option, the paid-bust valuation) answers a
 *     lone all in as nashPushFoldIcm does.
 *  4. A first-in shove never reads it: folded to, every seed equals the option-off decision, where nashPushFoldIcm
 *     changes shoves on the same spots (the half that failed its bar).
 *  5. It stands aside: no pay jump live, satellite, progressive and mystery knockout, bounty-only event, two left,
 *     no stacks, no payouts, untrusted record, All-In-Or-Fold, sit-and-go, Spin, cash, Omaha, fixed limit.
 *  6. One owner: with nashPushFoldIcm on as well, the decision is nashPushFoldIcm's.
 *  7. The owner's band: the second option does nothing alone; with the first it prices the band the first leaves
 *     out, only as call to fold, and nothing beyond a tenth of the field.
 *  8. A fold receipt is never a false claim: it fires only on a call that became a fold (a hand the chip table
 *     calls outright), the tested band's or the owner's band's, never both; a changed hand the chip table itself mixes
 *     is counted by the mixed receipt (no second draw is made to tell, so the draw census is untouched).
 *  9. Cost; default OFF; each has its cost law.
 *
 * INPUTS: the spots are AShortStackJamPricesThePayJump.test-support's (a recorded final-table state with the stage
 * fields set per case), decided through HorseLogic.decide. The stage fields are not produced by
 * TournamentBrainContext.deriveContext here: that the live record's `entrants` is one row per player and its
 * `spotsPaid` the payout table's places is stated from the lane's read of 323 events (nashcalls28/EVIDENCE.md).
 */
import { describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  NEAR_THE_MONEY_FIELD_SHARE,
  allInCallNearTheMoneyFactor,
  allInCallNearTheMoneyOfLastDecision,
  nearTheMoneyFieldBandLive,
} from './HorseLogic.js';
import {
  CALL_STACKS,
  NO_BOUNTY,
  buildSpot,
  callSpot,
  decideSeeds,
  share,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const A = 'holdemTournamentAllInCallNearTheMoneyWeighsThePrize';
const B = 'holdemTournamentNearTheMoneyIsTenPercentOfTheField';
const ON = { [A]: true } as const;
const BOTH = { [A]: true, [B]: true } as const;
const OLD = { nashPushFoldIcm: true } as const;
const SEEDS = 12;
const CALLS = [
  '99',
  '66',
  '33',
  'AJo',
  'A8o',
  'A4o',
  'A2s',
  'KQo',
  'KJs',
  'KTo',
  'QJs',
  'Q9s',
  'JTs',
  'T9s',
];
const SHOVES = ['85o', '72o', '32o', 'A5o', 'KQo', '66', 'T7o', 'Q4o', '93s', 'J5o'];
const TABLE = Object.values(CALL_STACKS);
/** 86 entered, 13 paid (the support's event). 14 left: the tested band (the larger of 14 and 15). */
const bubble = {
  playersLeft: 14,
  inMoney: false,
  finalTable: false,
  nearBubble: true,
  handForHandExpected: true,
  stacks: [...TABLE, 150_000, 120_000, 90_000, 60_000, 25_000].sort((a, b) => b - a),
};
/** 20 left: beyond the tested band (15), inside the owner's (13 + 9 = 22). */
const field = (left: number) => ({
  playersLeft: left,
  inMoney: false,
  finalTable: false,
  nearBubble: false,
  handForHand: false,
  handForHandExpected: false,
  stacks: [
    ...TABLE,
    ...Array.from({ length: left - TABLE.length }, (_, i) => 40_000 + i * 9_000),
  ].sort((a, b) => b - a),
});
const calls = (extra: Partial<SpotSpec>, opts: Record<string, unknown> = {}) =>
  CALLS.reduce(
    (sum, hand) => sum + share(decideSeeds(callSpot(hand, extra), SEEDS, opts), 'call'),
    0
  );
/** Seed for seed: every difference between the two arms is a call (or the all in a call is) that became a fold. */
function onlyCallToFold(
  spec: SpotSpec,
  on: Record<string, unknown>,
  off: Record<string, unknown> = {}
) {
  const a = decideSeeds(spec, SEEDS, off);
  const b = decideSeeds(spec, SEEDS, on);
  let turned = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    expect(
      a[i].startsWith('call:') || a[i].startsWith('all_in:'),
      `${spec.hand} seed ${i + 1}: ${a[i]} -> ${b[i]}`
    ).toBe(true);
    expect(b[i].startsWith('fold:'), `${spec.hand} seed ${i + 1}: ${a[i]} -> ${b[i]}`).toBe(true);
    turned++;
  }
  return turned;
}

describe('1. both options are default OFF: unset is the decision of today', () => {
  it('unset equals explicit false, seed for seed, at the call and at the first-in shove', () => {
    for (const hand of ['A8o', 'KTo', 'JTs', '66']) {
      for (const extra of [{}, { tournament: bubble }, { tournament: field(20) }])
        expect(decideSeeds(callSpot(hand, extra), SEEDS), hand).toEqual(
          decideSeeds(callSpot(hand, extra), SEEDS, { [A]: false, [B]: false })
        );
    }
    for (const hand of ['85o', '72o', 'A5o'])
      expect(decideSeeds({ hand }, SEEDS), hand).toEqual(
        decideSeeds({ hand }, SEEDS, { [A]: false, [B]: false })
      );
  });

  it('unset, no receipt of either option fires and no factor is read', () => {
    enableBrainTelemetry();
    drainFires();
    for (const hand of CALLS)
      decideSeeds(callSpot(hand, { tournament: bubble }), 3, { telemetry: true });
    const fired = drainFires().map((row) => row.feature);
    expect(fired.filter((f) => f.includes('near_the_money'))).toEqual([]);
    const { gs, hero } = buildSpot(callSpot('A8o'));
    expect(
      allInCallNearTheMoneyFactor(gs, {} as never, hero.stack, hero.user_id, 60_000)
    ).toBeNull();
    expect(
      allInCallNearTheMoneyFactor(gs, { [B]: true } as never, hero.stack, hero.user_id, 60_000)
    ).toBeNull();
  });
});

describe('2. on: the call of a lone first-in all in weighs the prize, and only ever becomes a fold', () => {
  it('in the money and on the bubble the big blind calls less than on chips', () => {
    expect(calls({ tournament: bubble }, ON)).toBeLessThan(calls({ tournament: bubble }) - 3);
    expect(calls({}, ON)).toBeLessThan(calls({}) - 3);
  });

  it('seed for seed, the only change is a call that became a fold', () => {
    let turned = 0;
    for (const hand of CALLS)
      for (const extra of [{}, { tournament: bubble }, { tournament: NO_BOUNTY }])
        turned += onlyCallToFold(callSpot(hand, extra), ON);
    expect(turned).toBeGreaterThan(20);
  });
});

describe('3. it is the old option at the call, exactly', () => {
  it('with the paid-bust valuation on (as in production) it answers a lone all in as nashPushFoldIcm does', () => {
    for (const hand of CALLS)
      for (const extra of [{}, { tournament: bubble }, { tournament: NO_BOUNTY }])
        expect(
          decideSeeds(callSpot(hand, extra), SEEDS, { ...ON, icmBustPaysPlace: true }),
          hand
        ).toEqual(decideSeeds(callSpot(hand, extra), SEEDS, OLD));
  });
});

describe('4. a first-in shove never reads it', () => {
  it('folded to, every seed equals the option-off decision, in the money and on the bubble', () => {
    let oldChanges = 0;
    for (const hand of SHOVES)
      for (const extra of [{}, { tournament: bubble }]) {
        const off = decideSeeds({ hand, ...extra }, SEEDS);
        expect(decideSeeds({ hand, ...extra }, SEEDS, ON), hand).toEqual(off);
        expect(decideSeeds({ hand, ...extra }, SEEDS, BOTH), hand).toEqual(off);
        const old = decideSeeds({ hand, ...extra }, SEEDS, OLD);
        oldChanges += old.filter((x, i) => x !== off[i]).length;
      }
    // the half that stays off: the old option does change first-in shoves on these spots
    expect(oldChanges).toBeGreaterThan(0);
  });
});

describe('5. where it stands aside the decision is the option-off one', () => {
  const early = {
    playersLeft: 70,
    inMoney: false,
    finalTable: false,
    nearBubble: false,
    handForHand: false,
    handForHandExpected: false,
  };
  const contexts: Record<string, Partial<SpotSpec>> = {
    'no pay jump live': { tournament: early },
    'bounty-only event': {
      tournament: { prizePoolCents: 0, bountyPoolCents: 21_500, bountyFactor: 1 },
    },
    'no stack vector': { tournament: { stacks: [], stackByUser: {} } },
    'no payouts': { tournament: { payoutPct: [] } },
    'untrusted record': { tournament: { contextStatus: 'incomplete' } },
    satellite: { tournament: { satellite: true, satelliteSeats: 3 } },
    'progressive knockout': {
      tournament: { isPko: true, bountyPoolCents: 21_500, bountyFactor: 0.25 },
    },
    'mystery knockout': {
      tournament: { isMysteryBounty: true, bountyPoolCents: 21_500, bountyFactor: 0.25 },
    },
    'two left': { tournament: { playersLeft: 2 } },
    'All-In-Or-Fold table': { gs: { allInOrFold: true, aofClosingSeatNashCall: true } },
    'sit-and-go': { gs: { format: 'sng' } },
    'heads-up sit-and-go': { gs: { format: 'hu_sng' } },
    Spin: { gs: { format: 'spin' } },
    'ante cash table': { tournament: null, gs: { gameMode: 'cash', format: undefined } },
  };
  for (const [name, extra] of Object.entries(contexts)) {
    it(`${name}: every seed equals the option-off decision, both options on`, () => {
      for (const hand of ['66', 'A4o', 'KTo', 'JTs', 'A8o']) {
        const opts = name === 'All-In-Or-Fold table' ? { aofClosingSeatNashCall: true } : {};
        expect(decideSeeds(callSpot(hand, extra), SEEDS, { ...opts, ...BOTH }), hand).toEqual(
          decideSeeds(callSpot(hand, extra), SEEDS, opts)
        );
      }
    });
  }
  it('a sit-and-go, a Spin and All-In-Or-Fold read no factor even where a pay jump is live', () => {
    for (const g of [
      { format: 'sng' },
      { format: 'hu_sng' },
      { format: 'spin' },
      { allInOrFold: true },
    ]) {
      const { gs, hero } = buildSpot(callSpot('A8o', { gs: g }));
      expect(
        allInCallNearTheMoneyFactor(gs, BOTH as never, hero.stack, hero.user_id, 60_000)
      ).toBeNull();
    }
    const { gs, hero } = buildSpot(callSpot('A8o'));
    expect(
      allInCallNearTheMoneyFactor(gs, ON as never, hero.stack, hero.user_id, 60_000)
    ).toBeGreaterThan(1);
  });
});

describe('6. one owner per decision', () => {
  it('with nashPushFoldIcm on as well, the decision is nashPushFoldIcm alone', () => {
    for (const hand of CALLS)
      for (const extra of [{}, { tournament: bubble }])
        expect(decideSeeds(callSpot(hand, extra), SEEDS, { ...BOTH, ...OLD }), hand).toEqual(
          decideSeeds(callSpot(hand, extra), SEEDS, OLD)
        );
  });
});

describe("7. the owner's band: within a tenth of the field of the money", () => {
  it('the band itself: paid + a tenth of the players entered, rounded up; nothing in the money or without a field', () => {
    expect(NEAR_THE_MONEY_FIELD_SHARE).toBe(0.1);
    expect(nearTheMoneyFieldBandLive(75, 45, 300)).toBe(true);
    expect(nearTheMoneyFieldBandLive(76, 45, 300)).toBe(false);
    expect(nearTheMoneyFieldBandLive(22, 13, 86)).toBe(true);
    expect(nearTheMoneyFieldBandLive(23, 13, 86)).toBe(false);
    expect(nearTheMoneyFieldBandLive(13, 13, 86)).toBe(false);
    expect(nearTheMoneyFieldBandLive(20, 0, 86)).toBe(false);
    for (const none of [undefined, null, 0, -5, Number.NaN, '86'])
      expect(nearTheMoneyFieldBandLive(20, 13, none)).toBe(false);
  });

  it('alone it does nothing, anywhere', () => {
    for (const hand of CALLS)
      for (const extra of [{}, { tournament: bubble }, { tournament: field(20) }])
        expect(decideSeeds(callSpot(hand, extra), SEEDS, { [B]: true }), hand).toEqual(
          decideSeeds(callSpot(hand, extra), SEEDS)
        );
  });

  it('20 left of 86 with 13 paid: the first option alone does nothing, the pair calls less, only as call to fold', () => {
    let turned = 0;
    for (const hand of CALLS) {
      const spec = callSpot(hand, { tournament: field(20) });
      expect(decideSeeds(spec, SEEDS, ON), hand).toEqual(decideSeeds(spec, SEEDS));
      turned += onlyCallToFold(spec, BOTH);
    }
    expect(turned).toBeGreaterThan(0);
  });

  it('inside the tested band and in the money the pair is the first option, seed for seed', () => {
    for (const hand of CALLS)
      for (const extra of [{}, { tournament: bubble }])
        expect(decideSeeds(callSpot(hand, extra), SEEDS, BOTH), hand).toEqual(
          decideSeeds(callSpot(hand, extra), SEEDS, ON)
        );
  });

  it('23 left (beyond a tenth of the field) and no field on the record: the pair does nothing', () => {
    for (const hand of CALLS) {
      const far = callSpot(hand, { tournament: field(23) });
      expect(decideSeeds(far, SEEDS, BOTH), hand).toEqual(decideSeeds(far, SEEDS));
      const noField = callSpot(hand, { tournament: { ...field(20), entrants: undefined } });
      expect(decideSeeds(noField, SEEDS, BOTH), hand).toEqual(decideSeeds(noField, SEEDS));
    }
  });

  it('entry still open: the band is read on the players entered so far', () => {
    // 60 entered so far, 13 paid: 13 + 6 = 19, so 20 left is outside; at 86 entered it is inside
    for (const hand of CALLS) {
      const open = callSpot(hand, {
        tournament: { ...field(20), entrants: 60, lateRegistrationOpen: true },
      });
      expect(decideSeeds(open, SEEDS, BOTH), hand).toEqual(decideSeeds(open, SEEDS));
    }
    const { gs, hero } = buildSpot(
      callSpot('A8o', { tournament: { ...field(20), lateRegistrationOpen: true } })
    );
    expect(
      allInCallNearTheMoneyFactor(gs, BOTH as never, hero.stack, hero.user_id, 60_000)
    ).toBeGreaterThan(1);
    expect(allInCallNearTheMoneyOfLastDecision()).toEqual({
      factor: expect.any(Number),
      fieldBand: true,
    });
  });
});

describe('8. a fold receipt is never a false claim', () => {
  const fires = (spec: SpotSpec, opts: Record<string, unknown>) => {
    enableBrainTelemetry();
    drainFires();
    const actions = decideSeeds(spec, SEEDS, { ...opts, telemetry: true });
    // one row per receipt name, carrying how many times it fired
    const fired = new Map<string, number>();
    for (const row of drainFires())
      fired.set(row.feature as string, (fired.get(row.feature as string) ?? 0) + Number(row.fires));
    return { actions, fired };
  };
  const count = (xs: Map<string, number>, key: string) => xs.get(key) ?? 0;
  const bands = [
    {
      name: 'the tested band',
      tournament: bubble,
      own: 'holdem_tournament_all_in_call_near_the_money',
      other: 'holdem_tournament_near_the_money_field_band',
    },
    {
      name: "the owner's band",
      tournament: field(20),
      own: 'holdem_tournament_near_the_money_field_band',
      other: 'holdem_tournament_all_in_call_near_the_money',
    },
  ];
  for (const band of bands)
    it(`${band.name}: sure folds are changes, changes are sure or mixed folds, and only this band's receipts fire`, () => {
      let turned = 0;
      let sure = 0;
      for (const hand of CALLS) {
        const spec = callSpot(hand, { tournament: band.tournament });
        const off = decideSeeds(spec, SEEDS, { telemetry: true });
        const on = fires(spec, BOTH);
        const changed = on.actions.filter((x, i) => x !== off[i]).length;
        const s = count(on.fired, `${band.own}_fold`);
        const mixed = count(on.fired, `${band.own}_mixed_fold_seen`);
        expect(s, `${hand}: a fold receipt without a change`).toBeLessThanOrEqual(changed);
        expect(changed, `${hand}: a change with no receipt`).toBeLessThanOrEqual(s + mixed);
        // a hand the chip table calls on every seed: every change carries the rule receipt
        if (off.every((x) => !x.startsWith('fold:')) && mixed === 0) expect(s, hand).toBe(changed);
        expect(
          count(on.fired, `${band.other}_fold`) + count(on.fired, `${band.other}_mixed_fold_seen`)
        ).toBe(0);
        expect(count(on.fired, `${band.own}_priced_seen`)).toBe(SEEDS);
        turned += changed;
        sure += s;
      }
      expect(turned).toBeGreaterThan(0);
      expect(sure).toBeGreaterThan(0);
    });

  it('both fold receipts are per-hand rule receipts of their own option', () => {
    const rules = HAND_OPTION_RULE_RECEIPTS as Record<string, string>;
    expect(rules.holdem_tournament_all_in_call_near_the_money_fold).toBe(A);
    expect(rules.holdem_tournament_near_the_money_field_band_fold).toBe(B);
  });
});

describe('9. registered default OFF, with a cost law, and fast', () => {
  it('both are release-default off and name this file as their cost law', () => {
    for (const name of [A, B]) {
      expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF as readonly string[]).toContain(name);
      expect((OPTION_COST_LAWS as Record<string, string>)[name]).toBe(
        'engine/aHoldemTournamentAllInCallNearTheMoneyWeighsThePrize.law.test.ts'
      );
    }
  });

  it('the pair costs at most 1.5 times the option-off decision on the node it prices', () => {
    const specs = CALLS.flatMap((hand) => [
      callSpot(hand),
      callSpot(hand, { tournament: bubble }),
      callSpot(hand, { tournament: field(20) }),
    ]);
    const all = (opts: Record<string, unknown>) => () => {
      for (const spec of specs) decideSeeds(spec, 1, opts);
    };
    const cost = measureRelativeCost(all(BOTH), all({}), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
