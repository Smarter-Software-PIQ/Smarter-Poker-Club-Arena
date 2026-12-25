/**
 * LAW: IN A BOUNTY TOURNAMENT THE ALL-IN PRICE COUNTS THE HEAD OF A COVERED PLAYER ON THE POOL THE SEATED FIELD IS DUE,
 * AND A RE-JAM IN THAT POT IS READ FROM ITS MEASURED RANGE; NOTHING ELSE CHANGES
 * (holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool, default OFF; HorseHoldemTournamentDueAddOnPoolHead.ts,
 * HorseTournamentDueAddOns.ts, TournamentBrainContext.dueAddOnPricingOfRow, wired in HorseLogic.ts:
 * holdemPreflopAllInCallScenarios, holdemAllInCallReference, holdemDueHeadChartCall, holdemDueHeadOpenJam).
 *
 * Why (lane lead-20 worker bounty3, 2026-12-13): the committed-pool head (#13367) was graded NOT MET: a free-buy PKO's prize
 * pool is add-ons not yet taken, so its head was a median 1.226 times too large while entry is open (n 1,122), and 21 of
 * 117 changed lone-jam calls sat below the measured price, mostly calls of re-jams priced on the generic re-jam widths.
 *
 * The arithmetic below is checked against an independent hand calculation (lane record bounty3/job/b1_calc.py, exact
 * fractions written from the formulas, not from the engine). Every decision test goes through HorseLogic.decide with
 * the production switch snapshot and the re-dealt production tournament request.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  holdemDueHeadOfLastDecision,
  holdemExactHeadOfLastDecision,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, priceAllInCall } from './HorseHoldemTournamentAllInCall.js';
import {
  dueHeadBand,
  dueHeadCarriesChartFold,
  dueHeadCentsPerChip,
  dueHeadChips,
  dueHeadKind,
  priceDueHeadOpenJam,
  type DueHeadContext,
} from './HorseHoldemTournamentDueAddOnPoolHead.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  committedPrizePoolCents,
  type CommittedPoolTerms,
} from './HorseTournamentCommittedPool.js';
import {
  ADD_ON_RATE_MAX_PLAYER_SHARE,
  ADD_ON_RATE_MIN_PLAYERS,
  addOnRateKey,
  dueAddOnPricingPoolCents,
  dueAddOns,
  isMidwayFreeBuyFormat,
  measuredAddOnRate,
  MIDWAY_FREE_BUY_OWNER_ID,
} from './HorseTournamentDueAddOns.js';
import { HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS } from './HorseTournamentDueAddOns.data.js';
import {
  dueAddOnPricingOfRow,
  type TournamentRowLite,
} from '../services/TournamentBrainContext.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import { KNOCKOUT_HEAD_OWNERS_OFF, liveFileHolding } from './testing/knockoutHeadSwitchStates.js';

const OPT = 'holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool';
const PRICED = 'holdemTournamentAllInCallIsPriced';
const SUCCESSOR = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const SHORT_BOUNTY = 'holdemTournamentShortStackAndBountyIsPriced';
const PREDECESSOR = 'holdemTournamentAllInPriceCountsTheBounty';
const COMMITTED_POOL = 'holdemTournamentBountyHeadIsPricedOnTheCommittedPool';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
const close = (a: number, b: number) =>
  expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(b)));

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

// ── the arithmetic (B1) ──────────────────────────────────────────────────────────────────────────────────────────
const field = (extra: Partial<DueHeadContext>): DueHeadContext => ({
  dueAddOnPricingPoolCents: 450_000,
  dueAddOnChips: 0,
  playersLeft: 180,
  stacks: Array.from({ length: 180 }, () => 40),
  ...extra,
});
const PKO = field({
  isPko: true,
  isBounty: true,
  meanBountyCents: 2_000,
  bountyByUser: { v: 2_000 },
});
const FLAT = field({ isBounty: true, meanBountyCents: 1_500, bountyByUser: { v: 1_500 } });
const MYSTERY = (stage: 'pending' | 'active' | 'complete') =>
  field({
    isBounty: true,
    isMysteryBounty: true,
    mysteryBountyStage: stage,
    mysteryChestsLeft: 40,
    mysteryMeanCents: 3_000,
    meanBountyCents: 0,
  });
const head = (t: DueHeadContext | null, hero = 40, target = 40, id: string | undefined = 'v') =>
  dueHeadChips({
    tournament: t,
    targetUserId: id,
    heroTotalChips: hero,
    targetTotalChips: target,
  });

describe('the head in chips, against the independent hand calculation', () => {
  it('the example: 9 bb to win 12.5 bb with 40% needs 41.9% and folds; a head worth 5 bb makes it 34.0% and a call', () => {
    const chip = priceAllInCall({
      call: 9,
      bubbleFactor: 1,
      scenarios: [{ probability: 1, equity: 0.4, winnable: 12.5 }],
    })!;
    close(chip.requiredEquity, 18 / 43);
    close(chip.ev, -2 / 5);
    expect(chip.verdict).toBe('fold');
    const withHead = priceAllInCall({
      call: 9,
      bubbleFactor: 1,
      scenarios: [{ probability: 1, equity: 0.4, winnable: 12.5, bountyChipValue: 5 }],
    })!;
    close(withHead.requiredEquity, 18 / 53);
    close(withHead.ev, 8 / 5);
    expect(withHead.verdict).toBe('call');
    expect(dueHeadCarriesChartFold(chip.ev, withHead.ev - chip.ev)).toBe(true);
  });

  it('PKO pays half the head now; a flat knockout the whole head; a chip is priced on the prize pool plus the heads still in play', () => {
    close(dueHeadCentsPerChip(PKO)!, 225 / 2);
    const pko = head(PKO)!;
    expect(pko.kind).toBe('pko');
    close(pko.cashCents, 1_000);
    close(pko.chips, 80 / 9);
    close(dueHeadCentsPerChip(FLAT)!, 100);
    const flat = head(FLAT)!;
    expect(flat.kind).toBe('flat');
    close(flat.cashCents, 1_500);
    close(flat.chips, 15);
    // the average stack times the players left is the same chips in play
    const byAverage = { ...PKO, stacks: undefined, avgStackChips: 40 };
    close(head(byAverage)!.chips, 80 / 9);
  });

  it('a free-buy PKO with no prize pool yet: a chip is priced on the heads still in play alone', () => {
    // 180 heads of 20.00 on 7,200 chips and a regular prize pool of 0: 50 cents a chip, half a head = 20 chips
    const noPool = { ...PKO, dueAddOnPricingPoolCents: 0 };
    close(dueHeadCentsPerChip(noPool)!, 50);
    close(head(noPool)!.chips, 20);
    // nothing at all left to win with chips: no price, no head
    expect(head({ ...noPool, meanBountyCents: 0 })).toBeNull();
  });

  it('the due add-ons join the pool and their chips join the chips in play: the head shrinks to its paid-pool size', () => {
    // a free-buy PKO with entry open: no prize money yet, 180 heads of 20.00 on 7,200 chips; 150 seated entries are due an
    // add-on of 1.00 and 40 chips at a rate of 0.9: 135 add-ons, 135.00 to the pool and 5,400 chips
    const due = { ...PKO, dueAddOnPricingPoolCents: 13_500, dueAddOnChips: 5_400 };
    close(dueHeadCentsPerChip(due)!, (13_500 + 360_000) / 12_600);
    close(head(due)!.chips, (1_000 * 12_600) / 373_500);
    expect(head({ ...due, dueAddOnChips: Number.NaN })).toBeNull();
    expect(head({ ...due, dueAddOnChips: undefined })).toBeNull();
    expect(head({ ...due, dueAddOnChips: -1 })).toBeNull();
  });

  it('a mystery bounty is the mean unopened chest while active, and nothing before or after', () => {
    expect(dueHeadKind(MYSTERY('pending'))).toBeNull();
    expect(head(MYSTERY('pending'))).toBeNull();
    expect(head(MYSTERY('complete'))).toBeNull();
    close(dueHeadCentsPerChip(MYSTERY('active'))!, 475 / 6);
    const m = dueHeadChips({
      tournament: MYSTERY('active'),
      targetUserId: undefined,
      heroTotalChips: 40,
      targetTotalChips: 40,
    })!;
    expect(m.kind).toBe('mystery');
    close(m.chips, 720 / 19);
    expect(head({ ...MYSTERY('active'), mysteryChestsLeft: 0 })).toBeNull();
  });

  it('no head where the Horse does not cover, the player carries none, the event pays none, or a figure is unreadable', () => {
    expect(head(PKO, 39.99, 40)).toBeNull();
    expect(head(PKO, 40, 40)).not.toBeNull();
    expect(head(PKO, 40, 40, 'somebody-else')).toBeNull();
    expect(
      dueHeadChips({
        tournament: PKO,
        targetUserId: undefined,
        heroTotalChips: 40,
        targetTotalChips: 40,
      })
    ).toBeNull();
    expect(head(null)).toBeNull();
    expect(head({ ...PKO, satellite: true })).toBeNull();
    expect(head(field({ meanBountyCents: 2_000, bountyByUser: { v: 2_000 } }))).toBeNull();
    expect(head({ ...PKO, stacks: undefined })).toBeNull();
    expect(head({ ...PKO, stacks: [] })).toBeNull();
    expect(head({ ...PKO, dueAddOnPricingPoolCents: Number.NaN })).toBeNull();
    expect(head({ ...PKO, dueAddOnPricingPoolCents: undefined })).toBeNull();
    expect(head({ ...PKO, meanBountyCents: undefined })).toBeNull();
    expect(head({ ...PKO, playersLeft: undefined })).toBeNull();
    expect(head({ ...PKO, bountyByUser: { v: 0 } })).toBeNull();
  });

  it('multiway: each scenario weights the heads by the equity in it, and the pay-jump factor stays on the loss side', () => {
    const scenarios = [
      { probability: 0.8, equity: 0.45, winnable: 20 },
      { probability: 0.2, equity: 0.3, winnable: 32 },
    ];
    const chip = priceAllInCall({ call: 10, bubbleFactor: 1.2, scenarios })!;
    const withHeads = priceAllInCall({
      call: 10,
      bubbleFactor: 1.2,
      scenarios: scenarios.map((s) => ({ ...s, bountyChipValue: 6 })),
    })!;
    close(chip.ev, 54 / 25);
    close(withHeads.ev, 117 / 25);
    close(withHeads.ev - chip.ev, 63 / 25);
    expect(withHeads.bubbleFactor).toBe(1.2);
  });

  it('a chip-only chart fold changes only where min(chip EV, 0) + head EV > 0', () => {
    expect(dueHeadCarriesChartFold(-1, 0.9)).toBe(false);
    expect(dueHeadCarriesChartFold(-1, 1.1)).toBe(true);
    expect(dueHeadCarriesChartFold(-0.5, 0.5)).toBe(false);
    expect(dueHeadCarriesChartFold(2, 0.1)).toBe(true);
    expect(dueHeadCarriesChartFold(2, 0)).toBe(false);
    expect(dueHeadCarriesChartFold(Number.NaN, 1)).toBe(false);
  });

  it('the first-in jam: the first caller is priced, a covered caller adds his head', () => {
    const one = priceDueHeadOpenJam({
      pot: 2.5,
      heroBet: 0,
      bubbleFactor: 1,
      callers: [
        { callProbability: 0.1, equity: 0.35, effective: 10, bet: 0.5, headChips: 4 },
        { callProbability: 0.25, equity: 0.4, effective: 8, bet: 1, headChips: 0 },
      ],
    })!;
    close(one.chipEv, 493 / 400);
    close(one.headEv, 7 / 50);
    expect(one.jam).toBe(true);
    expect(one.headChips).toBe(4);
    const two = priceDueHeadOpenJam({
      pot: 2.5,
      heroBet: 0,
      bubbleFactor: 1,
      callers: [{ callProbability: 0.5, equity: 0.3, effective: 10, bet: 1, headChips: 3 }],
    })!;
    close(two.chipEv, -21 / 40);
    close(two.headEv, 9 / 20);
    expect(two.jam).toBe(false);
    const none = priceDueHeadOpenJam({
      pot: 2.5,
      heroBet: 0,
      bubbleFactor: 1,
      callers: [{ callProbability: 0.5, equity: 0.6, effective: 10, bet: 1, headChips: 0 }],
    })!;
    expect(none.headEv).toBe(0);
    expect(none.jam).toBe(false);
    expect(priceDueHeadOpenJam({ pot: 2.5, heroBet: 0, bubbleFactor: 1, callers: [] })).toBeNull();
  });

  it('the per-hand record names the band of the head used', () => {
    expect(dueHeadBand(150, 100)).toBe('under_2bb');
    expect(dueHeadBand(200, 100)).toBe('2_to_5bb');
    expect(dueHeadBand(500, 100)).toBe('5_to_10bb');
    expect(dueHeadBand(1_000, 100)).toBe('10bb_plus');
  });
});

// ── the committed pool ───────────────────────────────────────────────────────────────────────────────────────────
describe('the committed prize pool: what the purchases taken already owe, floored at the guarantee, no bounty money', () => {
  const terms = (extra: Partial<CommittedPoolTerms>): CommittedPoolTerms => ({
    format: 'mtt',
    freeBuy: false,
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    buyInCents: 0,
    bountyHeadCents: 0,
    recoveryCostCents: null,
    recoveryPrizeContributionCents: null,
    addOnCostCents: null,
    guaranteeCents: 0,
    creditedPrizePoolCents: 0,
    finalized: false,
    ...extra,
  });
  // the terms and the pools paid are real completed events of 2026-12-06 to 12-10 (lane record v2/job/work/terms.jsonl)
  it('a paid PKO: buy-in less the head, a rebuy less its fee and the head, an add-on whole (2,346.00 paid)', () => {
    const t = terms({
      isPko: true,
      isBounty: true,
      buyInCents: 2_700,
      bountyHeadCents: 1_500,
      recoveryCostCents: 3_000,
      recoveryPrizeContributionCents: 1_200,
      addOnCostCents: 3_000,
      guaranteeCents: 150_000,
    });
    expect(committedPrizePoolCents(t, { entries: 73, recoveries: 50, addOns: 29 })).toBe(234_600);
    // early: the guarantee is met by prize and bounty money together, so the floor is the guarantee less the heads
    expect(committedPrizePoolCents(t, { entries: 20, recoveries: 0, addOns: 0 })).toBe(120_000);
  });
  it('a free-buy PKO is credited nothing while entry is open; entries and rebuys buy heads, add-ons the prize pool', () => {
    const t = terms({
      freeBuy: true,
      isPko: true,
      isBounty: true,
      buyInCents: 0,
      bountyHeadCents: 100,
      recoveryCostCents: 100,
      recoveryPrizeContributionCents: 0,
      addOnCostCents: 100,
    });
    expect(committedPrizePoolCents(t, { entries: 437, recoveries: 736, addOns: 0 })).toBe(0);
    expect(committedPrizePoolCents(t, { entries: 411, recoveries: 803, addOns: 224 })).toBe(22_400);
  });
  it('a free-buy mystery bounty splits every voucher, rebuy and add-on (759.50 paid)', () => {
    const t = terms({
      freeBuy: true,
      isBounty: true,
      isMysteryBounty: true,
      bountyHeadCents: 50,
      recoveryCostCents: 100,
      recoveryPrizeContributionCents: 50,
      addOnCostCents: 100,
    });
    expect(committedPrizePoolCents(t, { entries: 415, recoveries: 879, addOns: 225 })).toBe(75_950);
  });
  it('a guaranteed free buy: tickets add nothing, the guarantee is only a floor (1,526.00 paid)', () => {
    const t = terms({
      freeBuy: true,
      recoveryCostCents: 100,
      recoveryPrizeContributionCents: 100,
      addOnCostCents: 100,
      guaranteeCents: 50_000,
    });
    expect(committedPrizePoolCents(t, { entries: 589, recoveries: 1_145, addOns: 381 })).toBe(
      152_600
    );
    expect(committedPrizePoolCents(t, { entries: 300, recoveries: 120, addOns: 0 })).toBe(50_000);
    // not guaranteed: each ticket is a one-unit voucher
    expect(
      committedPrizePoolCents(
        { ...t, guaranteeCents: 0 },
        { entries: 300, recoveries: 120, addOns: 0 }
      )
    ).toBe(42_000);
  });
  it('a flat-knockout freezeout under its guarantee in prize money alone (1,222.00 paid, guarantee 1,500.00)', () => {
    const t = terms({
      isBounty: true,
      buyInCents: 3_600,
      bountyHeadCents: 1_000,
      guaranteeCents: 150_000,
    });
    expect(committedPrizePoolCents(t, { entries: 47, recoveries: 0, addOns: 0 })).toBe(122_200);
  });
  it('a finalized pool is read as written; a Spin and an unreadable figure give none; no forecast is added', () => {
    const t = terms({
      buyInCents: 2_250,
      recoveryCostCents: 2_500,
      recoveryPrizeContributionCents: 2_250,
    });
    expect(
      committedPrizePoolCents(
        { ...t, finalized: true, creditedPrizePoolCents: 213_500 },
        { entries: 1, recoveries: 0, addOns: 0 }
      )
    ).toBe(213_500);
    expect(
      committedPrizePoolCents({ ...t, format: 'spin' }, { entries: 3, recoveries: 0, addOns: 0 })
    ).toBeNull();
    expect(
      committedPrizePoolCents({ ...t, buyInCents: null }, { entries: 3, recoveries: 0, addOns: 0 })
    ).toBeNull();
    expect(
      committedPrizePoolCents(
        { ...t, recoveryPrizeContributionCents: null },
        { entries: 3, recoveries: 1, addOns: 0 }
      )
    ).toBeNull();
    expect(
      committedPrizePoolCents(t, { entries: Number.NaN, recoveries: 0, addOns: 0 })
    ).toBeNull();
    // 52 entries and 24 rebuys owe exactly 52 x 22.50 + 24 x 22.50; the next entry is not counted before it is taken
    expect(committedPrizePoolCents(t, { entries: 52, recoveries: 24, addOns: 0 })).toBe(171_000);
  });
});

// ── the add-ons the seated field is due, and the free-buy rebuy that takes no fee ───────────────────────────────────
describe('the due add-ons: the measured rate of the event class, each player once, one rate for every entry', () => {
  it('every cell read meets the table rules, and the key is the event class', () => {
    for (const [k, c] of Object.entries(HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS)) {
      expect(c.players, k).toBeGreaterThanOrEqual(ADD_ON_RATE_MIN_PLAYERS);
      expect(c.maxShare, k).toBeLessThanOrEqual(ADD_ON_RATE_MAX_PLAYER_SHARE);
      expect(c.rate, k).toBeGreaterThanOrEqual(0);
      expect(c.rate, k).toBeLessThanOrEqual(1);
    }
    const fbPko = { freeBuy: true, isPko: true, isBounty: true, isMysteryBounty: false };
    expect(addOnRateKey(fbPko)).toBe('fb_pko');
    expect(measuredAddOnRate(fbPko)).toEqual({ rate: 0.8978, cell: 'fb_pko' });
    // no free-buy flat knockout cell: its group
    expect(
      measuredAddOnRate({ freeBuy: true, isPko: false, isBounty: true, isMysteryBounty: false })
    ).toEqual({
      rate: 0.8958,
      cell: 'fb_all',
    });
    expect(
      measuredAddOnRate({ freeBuy: false, isPko: false, isBounty: true, isMysteryBounty: true })
    ).toEqual({ rate: 0.7525, cell: 'paid_mystery' });
  });
  it('seated entries without an add-on x the rate, while the add-on is offered and its period not over', () => {
    const t = { freeBuy: true, isPko: true, isBounty: true, isMysteryBounty: false };
    const s = {
      addOnAvailable: true,
      addOnOver: false,
      seatedWithoutAddOn: 300,
      addOnChips: 1_500,
    };
    const d = dueAddOns(t, s)!;
    close(d.expected, 300 * 0.8978);
    close(d.chips, 300 * 0.8978 * 1_500);
    expect(d.cell).toBe('fb_pko');
    expect(dueAddOns(t, { ...s, addOnOver: true })).toEqual({ expected: 0, chips: 0, cell: '' });
    expect(dueAddOns(t, { ...s, addOnAvailable: false })).toEqual({
      expected: 0,
      chips: 0,
      cell: '',
    });
    expect(dueAddOns(t, { ...s, seatedWithoutAddOn: 0 })).toEqual({
      expected: 0,
      chips: 0,
      cell: '',
    });
    expect(dueAddOns(t, { ...s, addOnChips: null })).toBeNull();
    expect(dueAddOns(t, { ...s, seatedWithoutAddOn: Number.NaN })).toBeNull();
  });
  it('the pricing pool is the committed-pool rule with the add-on count raised by the due add-ons (same guarantee floor)', () => {
    const t: CommittedPoolTerms = {
      format: 'mtt',
      freeBuy: true,
      isPko: true,
      isBounty: true,
      isMysteryBounty: false,
      buyInCents: 0,
      bountyHeadCents: 100,
      recoveryCostCents: 100,
      recoveryPrizeContributionCents: 0,
      addOnCostCents: 100,
      guaranteeCents: 0,
      creditedPrizePoolCents: 0,
      finalized: false,
    };
    const counts = { entries: 437, recoveries: 736, addOns: 0 };
    // #13367: 0.00 while entry is open; with 300 seated entries due at 0.8978: 269.34 add-ons of 1.00
    expect(committedPrizePoolCents(t, counts)).toBe(0);
    const d = dueAddOns(t, {
      addOnAvailable: true,
      addOnOver: false,
      seatedWithoutAddOn: 300,
      addOnChips: 1_500,
    });
    close(dueAddOnPricingPoolCents(t, counts, d)!, 26_934);
    expect(dueAddOnPricingPoolCents(t, counts, null)).toBeNull();
    // a guaranteed paid event under its floor stays on the floor
    const g: CommittedPoolTerms = {
      ...t,
      freeBuy: false,
      isPko: false,
      isBounty: false,
      buyInCents: 2_250,
      bountyHeadCents: 0,
      recoveryPrizeContributionCents: 2_250,
      addOnCostCents: 2_500,
      guaranteeCents: 1_000_000,
    };
    expect(
      dueAddOnPricingPoolCents(
        g,
        { entries: 40, recoveries: 0, addOns: 0 },
        {
          expected: 30,
          chips: 0,
          cell: 'paid_regular',
        }
      )
    ).toBe(1_000_000);
  });
});

describe('the rebuy quote of the pricing pool takes no fee where the database takes none (a Midway free-buy format)', () => {
  const row = (extra: Partial<TournamentRowLite>): TournamentRowLite =>
    ({
      tournament_type: 'MTT',
      variant: 'progressive_bounty',
      union_id: MIDWAY_FREE_BUY_OWNER_ID,
      free_buy: true,
      buy_in_amount: 0,
      buy_in_fee: 0,
      rebuy_cost: 1,
      rebuy_chips: 1_500,
      starting_chips: 1_500,
      addon_cost: 1,
      addon_chips: 1_500,
      add_on_available: true,
      is_pko: true,
      is_bounty: true,
      bounty_amount: 1,
      guaranteed_prize: 0,
      prize_pool: 0,
      ...extra,
    }) as TournamentRowLite;
  it('mirrors fn_ca_midway_free_buy_format', () => {
    expect(isMidwayFreeBuyFormat(row({}))).toBe(true);
    expect(isMidwayFreeBuyFormat(row({ union_id: null, club_id: MIDWAY_FREE_BUY_OWNER_ID }))).toBe(
      true
    );
    expect(isMidwayFreeBuyFormat(row({ union_id: 'another' }))).toBe(false);
    expect(isMidwayFreeBuyFormat(row({ free_buy: false }))).toBe(false);
    expect(isMidwayFreeBuyFormat(row({ buy_in_fee: 1 }))).toBe(false);
    expect(isMidwayFreeBuyFormat(row({ bounty_amount: 2 }))).toBe(false);
    expect(isMidwayFreeBuyFormat(row({ guaranteed_prize: 250 }))).toBe(false);
    expect(
      isMidwayFreeBuyFormat(row({ is_pko: false, is_mystery_bounty: true, bounty_amount: 0.5 }))
    ).toBe(true);
    expect(isMidwayFreeBuyFormat(row({ is_pko: false, is_bounty: false, bounty_amount: 0 }))).toBe(
      true
    );
    // a free-buy flat knockout is not a Midway free-buy format: the database takes the fee there
    expect(isMidwayFreeBuyFormat(row({ is_pko: false, is_bounty: true }))).toBe(false);
    expect(isMidwayFreeBuyFormat(row({ satellite_target_id: 'x' }))).toBe(false);
    expect(isMidwayFreeBuyFormat(row({ tournament_type: 'SNG' }))).toBe(false);
  });
  it('a free-buy regular event without a guarantee: every voucher and rebuy whole, no fee; a paid event keeps its fee', () => {
    const fb = row({ is_pko: false, is_bounty: false, bounty_amount: 0, variant: 'freezeout' });
    const seated = { seatedWithoutAddOn: 0, addOnOver: true };
    expect(
      dueAddOnPricingOfRow(fb, { entries: 300, recoveries: 120, addOns: 10 }, seated, 'mtt')
        .dueAddOnPricingPoolCents
    ).toBe(43_000);
    const paid = row({
      union_id: null,
      free_buy: false,
      is_pko: false,
      is_bounty: false,
      bounty_amount: 0,
      buy_in_amount: 20,
      buy_in_fee: 2,
      rebuy_cost: 22,
    });
    // a 22.00 rebuy at the event's 2/22 ratio leaves 20.00 for the pool
    expect(
      dueAddOnPricingOfRow(paid, { entries: 10, recoveries: 5, addOns: 0 }, seated, 'mtt')
        .dueAddOnPricingPoolCents
    ).toBe(30_000);
  });
  it('the free-buy PKO counts the add-ons its seated entries are due, and their chips', () => {
    const r = dueAddOnPricingOfRow(
      row({}),
      { entries: 437, recoveries: 736, addOns: 0 },
      { seatedWithoutAddOn: 300, addOnOver: false },
      'mtt'
    );
    close(r.dueAddOnPricingPoolCents!, 26_934);
    close(r.dueAddOnChips!, 300 * 0.8978 * 1_500);
    const over = dueAddOnPricingOfRow(
      row({}),
      { entries: 437, recoveries: 736, addOns: 0 },
      { seatedWithoutAddOn: 300, addOnOver: true },
      'mtt'
    );
    expect(over).toEqual({ dueAddOnPricingPoolCents: 0, dueAddOnChips: 0 });
    expect(
      dueAddOnPricingOfRow(
        row({}),
        { entries: 3, recoveries: 0, addOns: 0 },
        { seatedWithoutAddOn: 3, addOnOver: false },
        'spin'
      )
    ).toEqual({ dueAddOnPricingPoolCents: null, dueAddOnChips: null });
  });
});

// ── registration ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect(
      (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[
        'holdem_tournament_due_head_rejam_call_to_fold'
      ]
    ).toBe(OPT);
    for (const kind of ['call', 'jam'])
      for (const band of ['under_2bb', '2_to_5bb', '5_to_10bb', '10bb_plus'])
        expect(
          (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[
            `holdem_tournament_due_head_${kind}_${band}`
          ]
        ).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentBountyHeadIsPricedOnTheDueAddOnPool.law.test.ts'
    );
  });
});

// ── through HorseLogic.decide ────────────────────────────────────────────────────────────────────────────────────
type Event =
  | 'pko'
  | 'flat'
  | 'mystery_pending'
  | 'mystery_active'
  | 'regular'
  | 'satellite'
  | 'cash';
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 3 === 0);
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Installs what the live context of the event carries (TournamentBrainContext): 40 players left with 15 bb each. */
function dress(gs: HorseGameStateV2, event: Event): HorseGameStateV2 {
  if (event === 'cash') {
    const g = gs as unknown as Record<string, unknown>;
    g.gameMode = 'cash';
    delete g.tournament;
    delete g.format;
    return gs;
  }
  const t = gs.tournament as unknown as Record<string, unknown>;
  t.playersLeft = 40;
  t.stacks = Array.from({ length: 40 }, () => 15 * BB);
  // the credited pool says nothing yet (entry open); the purchases taken already owe 240.00
  t.prizePoolCents = 0;
  t.dueAddOnPricingPoolCents = 24_000;
  // read only by holdemTournamentBountyHeadIsPricedOnTheCommittedPool (the owner test below)
  t.committedPrizePoolCents = 24_000;
  t.dueAddOnChips = 0;
  t.isPko = false;
  t.isBounty = false;
  t.isMysteryBounty = false;
  t.mysteryBountyStage = 'none';
  t.satellite = false;
  if (event === 'regular') return gs;
  if (event === 'satellite') {
    t.satellite = true;
    t.satelliteSeats = 5;
    t.isPko = true;
    t.isBounty = true;
  } else if (event === 'pko') {
    t.isPko = true;
    t.isBounty = true;
  } else if (event === 'flat') t.isBounty = true;
  else {
    t.isBounty = true;
    t.isMysteryBounty = true;
    t.mysteryBountyStage = event === 'mystery_active' ? 'active' : 'pending';
    t.mysteryChestsLeft = 30;
    t.mysteryMeanCents = 1_200;
    t.mysteryTopCents = 20_000;
    t.mysteryTopLive = true;
  }
  if (event === 'pko' || event === 'flat' || event === 'satellite') {
    t.meanBountyCents = 1_600;
    t.bountyPoolCents = 64_000;
    t.bountyFactor = 0.5;
    t.bountyByUser = Object.fromEntries(gs.players.map((p) => [p.user_id, 1_600]));
  }
  return gs;
}

function run(
  spec: RaiseDefenceSpotSpec,
  event: Event,
  extra: Record<string, unknown>,
  seed = 1,
  successorPool = false
) {
  const built = buildRaiseDefenceSpot(spec);
  const gs = dress(built.gs, event);
  // what the successor reads (the regular pool per final chip): the same event, 240.00 over the 60,000 chips in play
  if (successorPool && gs.tournament)
    (gs.tournament as unknown as Record<string, unknown>).finalPoolCentsPerChip =
      24_000 / (40 * 15 * BB);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(built.player),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        [PRICED]: true,
        // the four head owners are stated by the law, never read from the live file (testing/knockoutHeadSwitchStates.ts)
        ...KNOCKOUT_HEAD_OWNERS_OFF,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  const fires = drainFires().map((f) => f.feature);
  return {
    action: d.action,
    amount: d.amount ?? null,
    fires,
    head: holdemDueHeadOfLastDecision(),
  };
}
const headFires = (fires: string[]) =>
  fires.filter((f) => f.startsWith('holdem_tournament_due_head'));
const changeFires = (fires: string[]) =>
  headFires(fires).filter((f) => /_(call|jam)_(under_2bb|2_to_5bb|5_to_10bb|10bb_plus)$/.test(f));

/** Nine dealt, the button (7) jams `jam` bb first in, the small blind folds, the big blind (9) decides with `hero` bb. */
const loneJam = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])), 7: jam * BB, 9: hero * BB },
  preflop: [
    ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
    [7, 'all_in', jam * BB],
    [8, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** Nine dealt, seat 5 opens to 2.2 bb, the button (7) jams over it, the opener is still in; the big blind decides. */
const rejam = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])), 7: jam * BB, 9: hero * BB },
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', 2.2 * BB],
    [6, 'fold', 0],
    [7, 'all_in', jam * BB],
    [8, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** Nine dealt, folded to the button (7) with `hero` bb; the blinds hold `blinds` bb each. */
const firstIn = (hero: number, blinds: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 7,
  heroCards,
  stacks: {
    ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])),
    7: hero * BB,
    8: blinds * BB,
    9: blinds * BB,
  },
  preflop: [1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});

describe('through HorseLogic.decide', () => {
  it('a covering big blind against a lone jam: the only change is a fold turned into the call, with its record', () => {
    for (const event of ['pko', 'flat', 'mystery_active'] as const) {
      let changed = 0;
      for (const cls of SAMPLE) {
        const spec = loneJam(9, 15, comboOf(cls));
        const off = run(spec, event, {});
        const on = run(spec, event, { [OPT]: true });
        expect(headFires(off.fires), `${event} ${cls} off`).toEqual([]);
        if (on.action === off.action) {
          expect(changeFires(on.fires), `${event} ${cls}`).toEqual([]);
          continue;
        }
        changed++;
        expect([off.action, on.action], `${event} ${cls}`).toEqual(['fold', 'call']);
        expect(changeFires(on.fires).length, `${event} ${cls}`).toBe(1);
        expect(changeFires(on.fires)[0]).toMatch(/_call_/);
        expect(on.head?.changed).toBe(true);
        expect(on.head!.headEv).toBeGreaterThan(0);
        expect(Math.min(on.head!.chipEv, 0) + on.head!.headEv).toBeGreaterThan(0);
      }
      expect(changed, event).toBeGreaterThan(0);
    }
  }, 300_000);

  it('a jam over an open (the priced call on the measured re-jam range, a player still to act): every change is named', () => {
    let changed = 0;
    let priced = 0;
    for (const cls of SAMPLE) {
      const spec = rejam(9, 15, comboOf(cls));
      const off = run(spec, 'pko', {});
      const on = run(spec, 'pko', { [OPT]: true });
      if (on.head === null) {
        // no head priced (the reference keeps a raise, or the price does not run): nothing changes, nothing is read
        expect([on.action, on.amount], cls).toEqual([off.action, off.amount]);
        expect(headFires(on.fires), cls).toEqual([]);
        continue;
      }
      priced++;
      expect(on.head.path, cls).toBe('priced_call');
      expect(headFires(on.fires), cls).toContain('holdem_tournament_due_head_rejam_read_seen');
      if (on.action === off.action) {
        expect(on.head!.changed, cls).toBe(false);
        expect(changeFires(on.fires), cls).toEqual([]);
        expect(headFires(on.fires), cls).not.toContain(
          'holdem_tournament_due_head_rejam_call_to_fold'
        );
        continue;
      }
      changed++;
      expect(on.head!.changed, cls).toBe(true);
      if (on.action === 'call') {
        expect(off.action, cls).toBe('fold');
        expect(changeFires(on.fires).length, cls).toBe(1);
      } else {
        expect([off.action, on.action], cls).toEqual(['call', 'fold']);
        expect(headFires(on.fires), cls).toContain('holdem_tournament_due_head_rejam_call_to_fold');
      }
    }
    expect(priced).toBeGreaterThan(SAMPLE.length / 2);
    expect(changed).toBeGreaterThan(0);
  }, 300_000);

  it('a first-in lone jam is not a re-jam: the measured re-jam range is never read there', () => {
    for (const cls of SAMPLE.slice(0, 20)) {
      const on = run(loneJam(9, 15, comboOf(cls)), 'pko', { [OPT]: true });
      expect(headFires(on.fires), cls).not.toContain('holdem_tournament_due_head_rejam_read_seen');
    }
  }, 300_000);

  it('nothing changes where the Horse does not cover the all-in player', () => {
    for (const event of ['pko', 'flat', 'mystery_active'] as const)
      for (const cls of SAMPLE) {
        for (const spec of [loneJam(16, 15, comboOf(cls)), rejam(16, 15, comboOf(cls))]) {
          const off = run(spec, event, {});
          const on = run(spec, event, { [OPT]: true });
          expect([on.action, on.amount], `${event} ${cls}`).toEqual([off.action, off.amount]);
          expect(headFires(on.fires), `${event} ${cls}`).toEqual([]);
        }
      }
  }, 300_000);

  it('nothing changes in a regular event, a satellite, a mystery event before its bounty period, or a cash game', () => {
    for (const event of ['regular', 'satellite', 'mystery_pending', 'cash'] as const)
      for (const cls of SAMPLE) {
        for (const spec of [
          loneJam(9, 15, comboOf(cls)),
          rejam(9, 15, comboOf(cls)),
          firstIn(10, 8, comboOf(cls)),
        ]) {
          const off = run(spec, event, {});
          const on = run(spec, event, { [OPT]: true });
          expect([on.action, on.amount], `${event} ${cls}`).toEqual([off.action, off.amount]);
          expect(headFires(on.fires), `${event} ${cls}`).toEqual([]);
        }
      }
  }, 600_000);

  it('first in at 10 bb covering both blinds: the only change is the chart fold turned into the jam; covered by both, nothing', () => {
    let changed = 0;
    for (const cls of SAMPLE) {
      const spec = firstIn(10, 8, comboOf(cls));
      const off = run(spec, 'pko', {});
      const on = run(spec, 'pko', { [OPT]: true });
      if (on.action !== off.action) {
        changed++;
        // the jam is the all-in, or (the shove discipline's cover-only form) a raise to the deepest stack behind
        expect(off.action, cls).toBe('fold');
        expect(
          on.action === 'all_in' || (on.action === 'raise' && (on.amount ?? 0) >= 8 * BB - 1e-9),
          `${cls} ${on.action} ${on.amount}`
        ).toBe(true);
        expect(changeFires(on.fires).length).toBe(1);
        expect(changeFires(on.fires)[0]).toMatch(/_jam_/);
        expect(on.head?.path).toBe('open_jam');
        expect(Math.min(on.head!.chipEv, 0) + on.head!.headEv).toBeGreaterThan(0);
      } else expect(changeFires(on.fires)).toEqual([]);
      const covered = firstIn(10, 14, comboOf(cls));
      const offC = run(covered, 'pko', {});
      const onC = run(covered, 'pko', { [OPT]: true });
      expect([onC.action, onC.amount], `${cls} covered`).toEqual([offC.action, offC.amount]);
      expect(headFires(onC.fires), `${cls} covered`).toEqual([]);
    }
    expect(changed).toBeGreaterThan(0);
  }, 300_000);

  it('the verdict is priced, never rolled: the same on every seed', () => {
    for (const cls of SAMPLE.slice(0, 30))
      for (const spec of [loneJam(9, 15, comboOf(cls)), firstIn(10, 8, comboOf(cls))]) {
        const verdicts = new Set<string>();
        for (const seed of [1, 7, 42]) {
          const on = run(spec, 'pko', { [OPT]: true }, seed);
          if (on.head) verdicts.add(`${on.head.path}:${on.head.changed}`);
        }
        expect(verdicts.size, cls).toBeLessThanOrEqual(1);
      }
  }, 300_000);

  it('where holdemTournamentShortStackAndBountyIsPriced is on, that option owns the bounty term', () => {
    for (const cls of SAMPLE.slice(0, 30)) {
      const spec = rejam(9, 15, comboOf(cls));
      const bundle = run(spec, 'pko', { [SHORT_BOUNTY]: true });
      const both = run(spec, 'pko', { [SHORT_BOUNTY]: true, [OPT]: true });
      expect([both.action, both.amount], cls).toEqual([bundle.action, bundle.amount]);
      expect(changeFires(both.fires), cls).toEqual([]);
    }
  }, 300_000);

  it('where holdemTournamentAllInPriceCountsTheBounty (the predecessor, merged OFF) is on, that option owns the head', () => {
    for (const cls of SAMPLE.slice(0, 30))
      for (const spec of [
        loneJam(9, 15, comboOf(cls)),
        rejam(9, 15, comboOf(cls)),
        firstIn(10, 8, comboOf(cls)),
      ]) {
        const pred = run(spec, 'pko', { [PREDECESSOR]: true });
        const both = run(spec, 'pko', { [PREDECESSOR]: true, [OPT]: true });
        expect([both.action, both.amount], cls).toEqual([pred.action, pred.amount]);
        expect(headFires(both.fires), cls).toEqual([]);
      }
  }, 300_000);

  it('where holdemTournamentBountyHeadIsPricedOnTheCommittedPool (#13367, merged OFF) is on, that option owns the head', () => {
    let poolPriced = 0;
    for (const cls of SAMPLE.slice(0, 30))
      for (const spec of [
        loneJam(9, 15, comboOf(cls)),
        rejam(9, 15, comboOf(cls)),
        firstIn(10, 8, comboOf(cls)),
      ]) {
        for (const extra of [{}, { [PREDECESSOR]: true }]) {
          const pred = run(spec, 'pko', { ...extra, [COMMITTED_POOL]: true });
          const both = run(spec, 'pko', { ...extra, [COMMITTED_POOL]: true, [OPT]: true });
          expect([both.action, both.amount], cls).toEqual([pred.action, pred.amount]);
          expect(headFires(both.fires), cls).toEqual([]);
          if (both.fires.some((f) => f.startsWith('holdem_tournament_pool_head'))) poolPriced += 1;
        }
      }
    // the owner does act on these spots (the test is not passed by an idle option)
    expect(poolPriced).toBeGreaterThan(0);
  }, 300_000);

  it('the switch states are stated, never inherited: whatever the live switch file holds for the four head owners, every arm decides the same', () => {
    const live = PROD;
    const specs = SAMPLE.slice(0, 12).flatMap((cls) => [
      loneJam(9, 15, comboOf(cls)),
      rejam(9, 15, comboOf(cls)),
      firstIn(10, 8, comboOf(cls)),
    ]);
    const arms: Record<string, unknown>[] = [
      {},
      { [OPT]: true },
      { [SUCCESSOR]: true },
      { [SUCCESSOR]: true, [OPT]: true },
      { [PREDECESSOR]: true, [OPT]: true },
      { [COMMITTED_POOL]: true, [OPT]: true },
    ];
    const read = () => specs.map((spec) => arms.map((extra) => run(spec, 'pko', extra, 1, true)));
    try {
      PROD = liveFileHolding(live, false);
      const everyOwnerOff = read();
      PROD = liveFileHolding(live, true);
      const everyOwnerOn = read();
      expect(everyOwnerOn).toEqual(everyOwnerOff);
      // the arms are not idle: this option's own arm prices a head on these spots
      expect(everyOwnerOff.some((byArm) => byArm[1].head !== null)).toBe(true);
    } finally {
      PROD = live;
    }
  }, 600_000);

  it('with its successor on (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole, live since audit 297) this option is read as off: one owner of the head, and the price still counts the bounty', () => {
    let counted = 0;
    let headsPriced = 0;
    for (const cls of SAMPLE)
      for (const spec of [
        loneJam(9, 15, comboOf(cls)),
        rejam(9, 15, comboOf(cls)),
        firstIn(10, 8, comboOf(cls)),
      ]) {
        const none = run(spec, 'pko', {}, 1, true);
        const successor = run(spec, 'pko', { [SUCCESSOR]: true }, 1, true);
        const both = run(spec, 'pko', { [SUCCESSOR]: true, [OPT]: true }, 1, true);
        const exact = holdemExactHeadOfLastDecision();
        // one owner: this option adds nothing to the successor's decision, writes no receipt and prices no head
        expect([both.action, both.amount], cls).toEqual([successor.action, successor.amount]);
        expect(both.fires, cls).toEqual(successor.fires);
        expect(headFires(both.fires), cls).toEqual([]);
        expect(both.head, cls).toBeNull();
        if (exact) headsPriced++;
        if (both.action === none.action) continue;
        // the bounty still counts: the only change from no head at all is a fold given up for the head, at the
        // successor's own price (the chips the call or jam loses are less than the head it wins)
        counted++;
        expect(none.action, cls).toBe('fold');
        expect(exact?.changed, cls).toBe(true);
        expect(exact!.headEv, cls).toBeGreaterThan(0);
        expect(Math.min(exact!.chipEv, 0) + exact!.headEv, cls).toBeGreaterThan(0);
      }
    expect(headsPriced).toBeGreaterThan(0);
    expect(counted).toBeGreaterThan(0);
  }, 900_000);

  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = SAMPLE.slice(0, 14).flatMap((cls) => [
      loneJam(9, 15, comboOf(cls)),
      rejam(9, 15, comboOf(cls)),
      firstIn(10, 8, comboOf(cls)),
    ]);
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, 'pko', extra);
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
      settle: SETTLE_NEAR_LIMIT,
    });
    console.info(settledCostLine('aHoldemTournamentBountyHeadIsPricedOnTheDueAddOnPool', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);

  it('a real cost fails it: the option-off decisions made once more on the option\u2019s side', () => {
    const specs = SAMPLE.slice(0, 14).flatMap((cls) => [
      loneJam(9, 15, comboOf(cls)),
      rejam(9, 15, comboOf(cls)),
      firstIn(10, 8, comboOf(cls)),
    ]);
    const all = (extra: Record<string, unknown>) => {
      for (const spec of specs) run(spec, 'pko', extra);
    };
    const cost = measureRelativeCost(
      () => {
        all({ [OPT]: true });
        all({});
      },
      () => all({}),
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(
      settledCostLine('aHoldemTournamentBountyHeadIsPricedOnTheDueAddOnPool, added cost', cost)
    );
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(1.5);
  }, 300_000);
});
