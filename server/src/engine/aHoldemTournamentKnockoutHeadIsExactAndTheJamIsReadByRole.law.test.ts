/**
 * LAW: IN A BOUNTY TOURNAMENT THE HEAD OF A COVERED ALL-IN PLAYER IS PRICED EXACTLY, A LONE JAMMER IS READ FROM THE MEASURED
 * JAM OF HIS ROLE WITH NO DRAW, AND THE OPTION ONLY ADDS A CALL OR A JAM; NOTHING ELSE CHANGES
 * (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole, default OFF; HorseHoldemTournamentExactHead.ts,
 * TournamentBrainContext.finalPoolPerChipOfRow, wired in HorseLogic.ts: holdemPreflopAllInCallScenarios,
 * priceHoldemTournamentPreflopAllInCall, holdemAllInCallReference, holdemExactHeadChartCall, holdemExactHeadOpenJam).
 *
 * Why (lane lead-23 worker bounty4, 2026-12-18; lane record bounty4/WHY.md): its predecessor
 * holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool (#13386) was graded NOT MET. 14 of its 144 added lone-jam calls sat
 * below the measured price by more than 2 standard errors: 9 of 38 calls of a re-jam (its re-jam table gave the caller
 * 1.9 equity points more than the measured re-jam range) and 5 of 101 calls of a first-in jam (a 3,000-draw Monte Carlo:
 * a call was added where the draw came out high). Its head was a median 1.09 times the true head, and it cost 0.91 ms
 * where the chart alone answered.
 *
 * The arithmetic below is checked against an independent hand calculation (lane record bounty4/job/b1_calc.py, exact
 * fractions written from the formulas, not from the engine). Every decision test goes through HorseLogic.decide with
 * the production switch snapshot and the re-dealt production tournament request.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, holdemExactHeadOfLastDecision, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  HOLDEM_CLASSES,
  holdemClassComboCount,
  holdemFirstCallerRange,
  holdemFirstCallerRangeKept,
} from './HorseHoldemTournamentAllInCall.js';
import {
  exactHeadCentsPerChip,
  exactHeadChips,
  FINAL_ADD_ON_SHARE_MAX_EVENT_SHARE,
  FINAL_ADD_ON_SHARE_MIN_EVENTS,
  finalPoolCentsPerChip,
  JAM_BY_ROLE_EQUITY_SE,
  JAM_BY_ROLE_MIN_PLAYERS,
  jamByRoleKey,
  jamByRoleRange,
  jamByRoleRead,
  measuredFinalAddOnShare,
  type ExactHeadContext,
} from './HorseHoldemTournamentExactHead.js';
import { HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS } from './HorseHoldemTournamentJamByRole.data.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { nashV2CallProbabilities, nashV2CallProbability } from './HorseNashPushFoldV2.js';
import type { CommittedPoolTerms } from './HorseTournamentCommittedPool.js';
import { HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS } from './HorseTournamentFinalAddOnShare.data.js';
import {
  finalPoolPerChipOfRow,
  type TournamentRowLite,
} from '../services/TournamentBrainContext.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { KNOCKOUT_HEAD_OWNERS_OFF, liveFileHolding } from './testing/knockoutHeadSwitchStates.js';

const OPT = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const PRICED = 'holdemTournamentAllInCallIsPriced';
const SHORT_BOUNTY = 'holdemTournamentShortStackAndBountyIsPriced';
const DUE_POOL = 'holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool';
const COMMITTED_POOL = 'holdemTournamentBountyHeadIsPricedOnTheCommittedPool';
const FIRST_HEAD = 'holdemTournamentAllInPriceCountsTheBounty';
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

// ---- the arithmetic (B1): 180 players with 40 chips each; the regular pool is worth 62.5 cents a final chip
const field = (extra: Partial<ExactHeadContext>): ExactHeadContext => ({
  finalPoolCentsPerChip: 62.5,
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
const head = (t: ExactHeadContext | null, hero = 40, target = 40, id: string | undefined = 'v') =>
  exactHeadChips({
    tournament: t,
    targetUserId: id,
    heroTotalChips: hero,
    targetTotalChips: target,
  });

describe('the head in chips, against the independent hand calculation', () => {
  it('a chip is worth the regular pool per final chip plus the bounty money in play now over the chips in play now', () => {
    // PKO: 180 heads of 20.00 on 7,200 chips = 50 cents a chip, plus 62.5: half a head (10.00) = 80/9 chips
    close(exactHeadCentsPerChip(PKO)!, 225 / 2);
    const pko = head(PKO)!;
    expect(pko.kind).toBe('pko');
    close(pko.cashCents, 1_000);
    close(pko.chips, 80 / 9);
    // flat: 180 heads of 15.00 = 37.5 cents a chip, plus 62.5: the whole head = 15 chips
    close(exactHeadCentsPerChip(FLAT)!, 100);
    const flat = head(FLAT)!;
    expect(flat.kind).toBe('flat');
    close(flat.cashCents, 1_500);
    close(flat.chips, 15);
    // the average stack times the players left is the same chips in play
    close(head({ ...PKO, stacks: undefined, avgStackChips: 40 })!.chips, 80 / 9);
  });

  it('the bounty money is NOT spread over chips that do not exist yet: only the chips in play now divide it', () => {
    // the predecessor divided the 3,600.00 of heads by 7,200 chips plus 3,240 due add-on chips; here the due chips
    // enter only through the regular pool per final chip
    const open = { ...PKO, finalPoolCentsPerChip: 10 };
    close(exactHeadCentsPerChip(open)!, 60);
    close(head(open)!.chips, 50 / 3);
    // no regular pool at all: the heads alone price the chip
    close(head({ ...PKO, finalPoolCentsPerChip: 0 })!.chips, 20);
  });

  it('a mystery bounty is the mean unopened chest while active, and nothing before or after', () => {
    // 40 chests of 30.00 on 7,200 chips = 50/3 cents a chip, plus 62.5 = 475/6: one chest = 720/19 chips
    const m = head(MYSTERY('active'), 40, 40, undefined)!;
    expect(m.kind).toBe('mystery');
    close(m.chips, 720 / 19);
    expect(head(MYSTERY('pending'), 40, 40, undefined)).toBeNull();
    expect(head(MYSTERY('complete'), 40, 40, undefined)).toBeNull();
    expect(head({ ...MYSTERY('active'), mysteryChestsLeft: 0 }, 40, 40, undefined)).toBeNull();
  });

  it('no head where the Horse does not cover, the player carries none, the event pays none, or a figure is unreadable', () => {
    expect(head(PKO, 39, 40)).toBeNull();
    expect(head(PKO, 40, 40, 'nobody')).toBeNull();
    expect(head({ ...PKO, bountyByUser: { v: 0 } })).toBeNull();
    expect(head(field({ meanBountyCents: 2_000, bountyByUser: { v: 2_000 } }))).toBeNull();
    expect(head({ ...PKO, satellite: true })).toBeNull();
    expect(head(null)).toBeNull();
    for (const bad of [undefined, null, Number.NaN, -1])
      expect(head({ ...PKO, finalPoolCentsPerChip: bad as never })).toBeNull();
    expect(head({ ...PKO, stacks: [], avgStackChips: null })).toBeNull();
    expect(head({ ...PKO, playersLeft: undefined, stacks: [40] })).toBeNull();
    expect(head({ ...PKO, meanBountyCents: undefined })).toBeNull();
  });
});

// ---- the regular pool per final chip
const FB_PKO: CommittedPoolTerms = {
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
const PAID_FLAT: CommittedPoolTerms = {
  format: 'mtt',
  freeBuy: false,
  isPko: false,
  isBounty: true,
  isMysteryBounty: false,
  buyInCents: 500,
  bountyHeadCents: 200,
  recoveryCostCents: 550,
  recoveryPrizeContributionCents: 300,
  addOnCostCents: 550,
  guaranteeCents: 0,
  creditedPrizePoolCents: 0,
  finalized: false,
};
const CHIPS = { startingChips: 1_500, recoveryChips: 1_500, addOnChips: 3_000 };

describe('the regular pool per final chip: the committed-pool rule at the measured final add-ons, over the chips bought', () => {
  it('every share read meets the table rules: 8 events, no event over 30% of the purchases, else the group, else nothing', () => {
    for (const [key, c] of Object.entries(HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS)) {
      expect(c.share, key).toBeGreaterThan(0);
      expect(c.share, key).toBeLessThan(1);
      expect(c.events, key).toBeGreaterThanOrEqual(FINAL_ADD_ON_SHARE_MIN_EVENTS);
      expect(c.maxShare, key).toBeLessThanOrEqual(FINAL_ADD_ON_SHARE_MAX_EVENT_SHARE);
    }
    expect(measuredFinalAddOnShare(FB_PKO)).toEqual({ share: 0.1656, cell: 'fb_pko' });
    expect(measuredFinalAddOnShare(PAID_FLAT)).toEqual({ share: 0.2287, cell: 'paid_flat' });
    expect(
      measuredFinalAddOnShare({
        freeBuy: false,
        isPko: false,
        isBounty: false,
        isMysteryBounty: false,
      })
    ).toEqual({ share: 0.1972, cell: 'paid_regular' });
  });

  it('a free-buy PKO while entry is open: only add-ons fund the pool, and the forecast counts the measured final share', () => {
    // 300 entries and 590 rebuys so far: 0.1656 x 890 = 147.384 final add-ons of 1.00 = 147.384 in the pool,
    // over 890 x 1,500 + 147.384 x 3,000 = 1,777,152 chips
    const v = finalPoolCentsPerChip(
      FB_PKO,
      { entries: 300, recoveries: 590, addOns: 0 },
      { addOnAvailable: true, addOnOver: false, ...CHIPS }
    )!;
    close(v, 14_738.4 / 1_777_152);
    // more taken than the forecast: the count taken stands
    close(
      finalPoolCentsPerChip(
        FB_PKO,
        { entries: 300, recoveries: 590, addOns: 200 },
        { addOnAvailable: true, addOnOver: false, ...CHIPS }
      )!,
      20_000 / (890 * 1_500 + 200 * 3_000)
    );
  });

  it('the add-on period over, or not offered: the purchases taken, nothing forecast; a final pool is read as written', () => {
    const counts = { entries: 300, recoveries: 590, addOns: 120 };
    const taken = 12_000 / (890 * 1_500 + 120 * 3_000);
    close(
      finalPoolCentsPerChip(FB_PKO, counts, { addOnAvailable: true, addOnOver: true, ...CHIPS })!,
      taken
    );
    close(
      finalPoolCentsPerChip(FB_PKO, counts, { addOnAvailable: false, addOnOver: false, ...CHIPS })!,
      taken
    );
    close(
      finalPoolCentsPerChip(
        { ...FB_PKO, finalized: true, creditedPrizePoolCents: 11_500 },
        counts,
        { addOnAvailable: true, addOnOver: false, ...CHIPS }
      )!,
      11_500 / (890 * 1_500 + 120 * 3_000)
    );
  });

  it('a paid flat knockout: buy-in less the head, a rebuy less its fee and the head, an add-on whole', () => {
    // 40 entries x 3.00 + 10 rebuys x 3.00 + 0.2287 x 50 = 11.435 add-ons x 5.50 = 212.8925,
    // over 50 x 1,500 + 11.435 x 3,000 = 109,305 chips
    close(
      finalPoolCentsPerChip(
        PAID_FLAT,
        { entries: 40, recoveries: 10, addOns: 0 },
        { addOnAvailable: true, addOnOver: false, ...CHIPS }
      )!,
      21_289.25 / 109_305
    );
  });

  it('an unreadable figure prices nothing', () => {
    const open = { addOnAvailable: true, addOnOver: false, ...CHIPS };
    const counts = { entries: 300, recoveries: 590, addOns: 0 };
    expect(finalPoolCentsPerChip(FB_PKO, { ...counts, entries: 0 }, open)).toBeNull();
    expect(finalPoolCentsPerChip(FB_PKO, { ...counts, entries: Number.NaN }, open)).toBeNull();
    expect(finalPoolCentsPerChip(FB_PKO, counts, { ...open, startingChips: null })).toBeNull();
    expect(finalPoolCentsPerChip(FB_PKO, counts, { ...open, recoveryChips: null })).toBeNull();
    expect(finalPoolCentsPerChip(FB_PKO, counts, { ...open, addOnChips: null })).toBeNull();
    expect(finalPoolCentsPerChip({ ...FB_PKO, format: 'spin' }, counts, open)).toBeNull();
  });

  it('from the event row, as the live context and a replay compute it', () => {
    const row = {
      tournament_type: 'MTT',
      variant: 'progressive_bounty',
      union_id: 'fade0000-0000-0000-0000-000000000001',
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
    } as TournamentRowLite;
    // 0.1656 x 1,173 = 194.2488 final add-ons of 1.00, over (1,173 + 194.2488) x 1,500 chips
    close(
      finalPoolPerChipOfRow(
        row,
        { entries: 437, recoveries: 736, addOns: 0 },
        { seatedWithoutAddOn: 300, addOnOver: false },
        'mtt'
      )!,
      19_424.88 / 2_050_873.2
    );
    expect(
      finalPoolPerChipOfRow(
        row,
        { entries: 437, recoveries: 736, addOns: 0 },
        { seatedWithoutAddOn: 300, addOnOver: true },
        'mtt'
      )
    ).toBe(0);
    expect(
      finalPoolPerChipOfRow(
        row,
        { entries: 3, recoveries: 0, addOns: 0 },
        { seatedWithoutAddOn: 3, addOnOver: false },
        'spin'
      )
    ).toBeNull();
  });
});

// ---- the measured jam by role
describe('the measured jam of a role: one table for every jammer, the equity of a hand class against it and its standard error', () => {
  it('every cell meets the table rules, its shares sum to 1, and its equities are the class table against its shares', () => {
    const keys = Object.keys(HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS);
    expect(keys.length).toBeGreaterThanOrEqual(15);
    for (const key of keys) {
      const c = HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[key];
      expect(c.known, key).toBeGreaterThanOrEqual(JAM_BY_ROLE_MIN_PLAYERS);
      expect(c.players, key).toBeGreaterThanOrEqual(c.known);
      expect(c.shares.length + c.eq.length + c.se.length, key).toBe(3 * 169);
      close(Math.round(c.shares.reduce((a, b) => a + b, 0) * 1e4) / 1e4, 1);
      // the stored equity (the lane's class table) against the engine's own class table: the same measurement
      for (let h = 0; h < 169; h += 7) {
        let eq = 0;
        for (let v = 0; v < 169; v++) eq += c.shares[v] * classVsClassEquity(h, v);
        expect(Math.abs(eq - c.eq[h]), `${key} ${HOLDEM_CLASSES[h]}`).toBeLessThan(0.01);
        expect(c.se[h], key).toBeGreaterThan(0);
        expect(c.se[h], key).toBeLessThan(0.03);
      }
    }
  });

  it('the cell is the role, the depth (10 bb or less, over 10 to 15, over 15) and, first in, the players behind', () => {
    expect(jamByRoleKey('open', 10, 1)).toBe('open|0|1');
    expect(jamByRoleKey('open', 10.01, 2)).toBe('open|1|2');
    expect(jamByRoleKey('open', 15, 7)).toBe('open|1|3');
    expect(jamByRoleKey('rejam', 15.01, 0)).toBe('rejam|2');
    expect(jamByRoleKey('over3', 9, 0)).toBe('over3|0');
    // a refused cell reads the role pooled; an unreadable depth or a first-in jam with nobody behind reads nothing
    expect(jamByRoleKey('open', 22, 5)).toBe('open');
    expect(jamByRoleKey('open', 12, 0)).toBeNull();
    expect(jamByRoleKey('rejam', Number.NaN, 0)).toBeNull();
  });

  it('a fold has to clear the price at the equity less 2 standard errors; the range the draw reads is the same cell', () => {
    const h = HOLDEM_CLASSES.indexOf('QTo');
    const r = jamByRoleRead('rejam', 14, 0, h)!;
    const cell = HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS['rejam|1'];
    expect(r.cell).toBe('rejam|1');
    expect(r.equity).toBe(cell.eq[h]);
    expect(r.se).toBe(cell.se[h]);
    close(r.lower, cell.eq[h] - JAM_BY_ROLE_EQUITY_SE * cell.se[h]);
    // the dominated hand the predecessor called a re-jam with: about 30% against the measured re-jam, not 34%
    expect(r.equity).toBeGreaterThan(0.27);
    expect(r.equity).toBeLessThan(0.33);
    expect(jamByRoleRead('rejam', 14, 0, -1)).toBeNull();
    expect(jamByRoleRead('rejam', 14, 0, 169)).toBeNull();
    const range = jamByRoleRange('rejam|1')!;
    let total = 0;
    for (let i = 0; i < 169; i++) total += range[i] * holdemClassComboCount(HOLDEM_CLASSES[i]);
    for (let i = 0; i < 169; i += 11)
      expect(
        Math.abs((range[i] * holdemClassComboCount(HOLDEM_CLASSES[i])) / total - cell.shares[i])
      ).toBeLessThan(1e-5);
    expect(jamByRoleRange('nothing')).toBeNull();
  });
});

describe('the caller thresholds of a table cell, read once and kept, give the same range', () => {
  it('value for value, every class, on a grid of cells and depths', () => {
    for (const behind of [1, 2, 3, 5, 8])
      for (const kind of ['bb', 'sb', 'open'] as const)
        for (const anteBB of [0, 0.111, 0.125, 1 / 6])
          for (const depth of [3, 7.5, 9.99, 12, 14.7, 20]) {
            const kept = nashV2CallProbabilities({
              jammerBehind: behind,
              callerKind: kind,
              depthBB: depth,
              anteBB,
            });
            for (let k = 0; k < 169; k++)
              expect(kept?.[k] ?? null).toBe(
                nashV2CallProbability({
                  hand: HOLDEM_CLASSES[k],
                  jammerBehind: behind,
                  callerKind: kind,
                  depthBB: depth,
                  anteBB,
                })
              );
            expect(Array.from(holdemFirstCallerRangeKept(behind, kind, depth, anteBB))).toEqual(
              Array.from(holdemFirstCallerRange(behind, kind, depth, anteBB))
            );
          }
  });
});

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const kind of ['call', 'jam'])
      for (const band of ['under_2bb', '2_to_5bb', '5_to_10bb', '10bb_plus'])
        expect(
          (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[
            `holdem_tournament_exact_head_${kind}_${band}`
          ]
        ).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole.law.test.ts'
    );
  });
});

// ---- through HorseLogic.decide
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
  // the credited pool says nothing yet (entry open); the purchases owe 240.00 over the 60,000 chips bought
  t.prizePoolCents = 0;
  t.finalPoolCentsPerChip = 24_000 / (40 * 15 * BB);
  // read only by the predecessors (the owner tests below)
  t.dueAddOnPricingPoolCents = 24_000;
  t.dueAddOnChips = 0;
  t.committedPrizePoolCents = 24_000;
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
  noPool = false
) {
  const built = buildRaiseDefenceSpot(spec);
  const gs = dress(built.gs, event);
  if (noPool) (gs.tournament as unknown as Record<string, unknown>).finalPoolCentsPerChip = null;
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
    head: holdemExactHeadOfLastDecision(),
  };
}
const headFires = (fires: string[]) =>
  fires.filter((f) => f.startsWith('holdem_tournament_exact_head'));
const anyHeadFires = (fires: string[]) =>
  fires.filter((f) => /^holdem_tournament_(exact|due|pool|bounty)_head/.test(f));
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
/** Nine dealt, the Horse (5) opens to 2.2 bb, the button (7) jams over it, the blinds fold: the Horse closes the action. */
const rejamClosed = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 5,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])), 7: jam * BB, 5: hero * BB },
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', 2.2 * BB],
    [6, 'fold', 0],
    [7, 'all_in', jam * BB],
    [8, 'fold', 0],
    [9, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** Nine dealt, seat 5 jams 6 bb first in, the button (7) jams 9 bb over it, the small blind folds: two all-in players. */
const twoAllIn = (hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: {
    ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])),
    5: 6 * BB,
    7: 9 * BB,
    9: hero * BB,
  },
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'all_in', 6 * BB],
    [6, 'fold', 0],
    [7, 'all_in', 9 * BB],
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
  it('a covering big blind against a lone first-in jam: the only change is a fold turned into the call; the equity is the measured cell less 2 SE, on every seed', () => {
    for (const event of ['pko', 'flat', 'mystery_active'] as const) {
      let changed = 0;
      let priced = 0;
      for (const cls of SAMPLE) {
        const spec = loneJam(9, 15, comboOf(cls));
        const off = run(spec, event, {});
        const on = run(spec, event, { [OPT]: true });
        expect(anyHeadFires(off.fires), `${event} ${cls} off`).toEqual([]);
        if (on.head && on.head.cell !== null && on.head.headEv > 0) {
          priced++;
          // the button's first-in jam of 9 bb with the two blinds behind him
          expect(on.head.cell, cls).toBe('open|0|2');
          const read = jamByRoleRead('open', 9, 2, HOLDEM_CLASSES.indexOf(cls))!;
          expect(Math.abs(on.head.headEv / on.head.headChips - read.lower), cls).toBeLessThan(1e-9);
          // no draw: the same numbers on every seed
          for (const seed of [7, 42]) {
            const again = run(spec, event, { [OPT]: true }, seed);
            expect(again.head, `${cls} seed ${seed}`).toEqual(on.head);
            expect(again.action).toBe(on.action);
          }
        }
        if (on.action === off.action) {
          expect(changeFires(on.fires), `${event} ${cls}`).toEqual([]);
          continue;
        }
        changed++;
        expect([off.action, on.action], `${event} ${cls}`).toEqual(['fold', 'call']);
        expect(changeFires(on.fires).length, `${event} ${cls}`).toBe(1);
        expect(changeFires(on.fires)[0]).toMatch(/_call_/);
        expect(on.head?.changed).toBe(true);
        expect(Math.min(on.head!.chipEv, 0) + on.head!.headEv).toBeGreaterThan(0);
      }
      expect(changed, event).toBeGreaterThan(0);
      expect(priced, event).toBeGreaterThan(0);
    }
  }, 600_000);

  it('the opener facing a re-jam, action closed: read from the measured re-jam cell (never the first-in cell); only a fold becomes a call', () => {
    let changed = 0;
    let read = 0;
    for (const cls of SAMPLE) {
      const spec = rejamClosed(12, 15, comboOf(cls));
      const off = run(spec, 'pko', {});
      const on = run(spec, 'pko', { [OPT]: true });
      if (on.head) {
        expect(on.head.cell, cls).toBe('rejam|1');
        read++;
      }
      if (on.action === off.action) {
        expect(changeFires(on.fires), cls).toEqual([]);
        continue;
      }
      changed++;
      expect([off.action, on.action], cls).toEqual(['fold', 'call']);
      expect(changeFires(on.fires).length, cls).toBe(1);
      // the call holds at the measured lower bound: equity x (pot + head) > the call
      const lower = jamByRoleRead('rejam', 12, 0, HOLDEM_CLASSES.indexOf(cls))!.lower;
      expect(Math.abs(on.head!.headEv / on.head!.headChips - lower), cls).toBeLessThan(1e-9);
      expect(on.head!.chipEv + on.head!.headEv, cls).toBeGreaterThan(0);
    }
    expect(read).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 600_000);

  it('two all-in players, both covered: the option-off scenarios with the exact heads added; no cell is read; only a fold becomes a call', () => {
    let changed = 0;
    for (const cls of SAMPLE) {
      const spec = twoAllIn(15, comboOf(cls));
      const off = run(spec, 'pko', {});
      const on = run(spec, 'pko', { [OPT]: true });
      if (on.head) expect(on.head.cell, cls).toBeNull();
      expect(headFires(on.fires), cls).not.toContain(
        'holdem_tournament_exact_head_unmeasured_seen'
      );
      if (on.action === off.action) {
        expect(changeFires(on.fires), cls).toEqual([]);
        continue;
      }
      changed++;
      expect([off.action, on.action], cls).toEqual(['fold', 'call']);
      expect(changeFires(on.fires).length, cls).toBe(1);
      expect(on.head!.headEv, cls).toBeGreaterThan(0);
      expect(on.head!.chipEv, cls).toBeLessThanOrEqual(0);
      expect(on.head!.chipEv + on.head!.headEv, cls).toBeGreaterThan(0);
      // drawn once, seeded by the hand: the same on every seed
      expect(run(spec, 'pko', { [OPT]: true }, 42).head, cls).toEqual(on.head);
    }
    expect(changed).toBeGreaterThan(0);
  }, 600_000);

  it('the option only adds: a call, a raise or a jam the option-off decision makes is never taken away', () => {
    for (const event of ['pko', 'flat', 'mystery_active'] as const)
      for (const cls of SAMPLE)
        for (const spec of [
          loneJam(9, 15, comboOf(cls)),
          rejam(9, 15, comboOf(cls)),
          rejamClosed(12, 15, comboOf(cls)),
          twoAllIn(15, comboOf(cls)),
          firstIn(10, 8, comboOf(cls)),
        ]) {
          const off = run(spec, event, {});
          if (off.action === 'fold' || off.action === 'check') continue;
          const on = run(spec, event, { [OPT]: true });
          expect([on.action, on.amount], `${event} ${cls}`).toEqual([off.action, off.amount]);
          expect(changeFires(on.fires), `${event} ${cls}`).toEqual([]);
        }
  }, 900_000);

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
  }, 600_000);

  it('nothing changes in a regular event, a satellite, a mystery event before its bounty period, or a cash game', () => {
    for (const event of ['regular', 'satellite', 'mystery_pending', 'cash'] as const)
      for (const cls of SAMPLE) {
        for (const spec of [
          loneJam(9, 15, comboOf(cls)),
          rejamClosed(12, 15, comboOf(cls)),
          firstIn(10, 8, comboOf(cls)),
        ]) {
          const off = run(spec, event, {});
          const on = run(spec, event, { [OPT]: true });
          expect([on.action, on.amount], `${event} ${cls}`).toEqual([off.action, off.amount]);
          expect(headFires(on.fires), `${event} ${cls}`).toEqual([]);
        }
      }
  }, 900_000);

  it('nothing changes where the regular pool per final chip cannot be read: no head is priced', () => {
    for (const cls of SAMPLE.slice(0, 30))
      for (const spec of [loneJam(9, 15, comboOf(cls)), firstIn(10, 8, comboOf(cls))]) {
        const off = run(spec, 'pko', {});
        const blind = run(spec, 'pko', { [OPT]: true }, 1, true);
        expect([blind.action, blind.amount], cls).toEqual([off.action, off.amount]);
        expect(headFires(blind.fires), cls).toEqual([]);
      }
  }, 300_000);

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
  }, 600_000);

  it('the verdict is priced, never rolled: the same on every seed, players behind or not', () => {
    for (const cls of SAMPLE.slice(0, 30))
      for (const spec of [
        loneJam(9, 15, comboOf(cls)),
        rejam(9, 15, comboOf(cls)),
        rejamClosed(12, 15, comboOf(cls)),
        firstIn(10, 8, comboOf(cls)),
      ]) {
        const verdicts = new Set<string>();
        for (const seed of [1, 7, 42]) {
          const on = run(spec, 'pko', { [OPT]: true }, seed);
          if (on.head) verdicts.add(`${on.head.path}:${on.head.changed}:${on.head.headEv}`);
        }
        expect(verdicts.size, cls).toBeLessThanOrEqual(1);
      }
  }, 600_000);

  it('where holdemTournamentShortStackAndBountyIsPriced is on, that option owns the bounty term', () => {
    for (const cls of SAMPLE.slice(0, 30)) {
      const spec = rejam(9, 15, comboOf(cls));
      const bundle = run(spec, 'pko', { [SHORT_BOUNTY]: true });
      const both = run(spec, 'pko', { [SHORT_BOUNTY]: true, [OPT]: true });
      expect([both.action, both.amount], cls).toEqual([bundle.action, bundle.amount]);
      expect(changeFires(both.fires), cls).toEqual([]);
    }
  }, 300_000);

  it('where this option is on it owns the head: its three predecessors are read as off, whichever of them is on', () => {
    let acted = 0;
    for (const cls of SAMPLE.slice(0, 30))
      for (const spec of [
        loneJam(9, 15, comboOf(cls)),
        rejamClosed(12, 15, comboOf(cls)),
        firstIn(10, 8, comboOf(cls)),
      ]) {
        const alone = run(spec, 'pko', { [OPT]: true });
        if (alone.head) acted++;
        for (const extra of [
          { [DUE_POOL]: true },
          { [COMMITTED_POOL]: true },
          { [FIRST_HEAD]: true },
          { [DUE_POOL]: true, [COMMITTED_POOL]: true, [FIRST_HEAD]: true },
        ]) {
          const both = run(spec, 'pko', { ...extra, [OPT]: true });
          expect([both.action, both.amount], cls).toEqual([alone.action, alone.amount]);
          expect(both.head, cls).toEqual(alone.head);
          expect(anyHeadFires(both.fires), cls).toEqual(anyHeadFires(alone.fires));
        }
      }
    expect(acted).toBeGreaterThan(0);
  }, 900_000);

  it('the predecessor under its own switch decides as before: this option off, nothing of it runs', () => {
    for (const cls of SAMPLE.slice(0, 20))
      for (const spec of [loneJam(9, 15, comboOf(cls)), rejam(9, 15, comboOf(cls))]) {
        const pred = run(spec, 'pko', { [DUE_POOL]: true });
        expect(headFires(pred.fires), cls).toEqual([]);
        expect(pred.head, cls).toBeNull();
      }
  }, 300_000);

  it('the switch states are stated, never inherited: whatever the live switch file holds for the four head owners, every arm decides the same', () => {
    const live = PROD;
    const specs = SAMPLE.slice(0, 12).flatMap((cls) => [
      loneJam(9, 15, comboOf(cls)),
      rejam(9, 15, comboOf(cls)),
      rejamClosed(12, 15, comboOf(cls)),
      twoAllIn(15, comboOf(cls)),
      firstIn(10, 8, comboOf(cls)),
    ]);
    const arms: Record<string, unknown>[] = [
      {},
      { [OPT]: true },
      { [DUE_POOL]: true },
      { [DUE_POOL]: true, [COMMITTED_POOL]: true, [FIRST_HEAD]: true, [OPT]: true },
    ];
    const read = () => specs.map((spec) => arms.map((extra) => run(spec, 'pko', extra)));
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

  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = SAMPLE.slice(0, 14).flatMap((cls) => [
      loneJam(9, 15, comboOf(cls)),
      rejam(9, 15, comboOf(cls)),
      rejamClosed(12, 15, comboOf(cls)),
      firstIn(10, 8, comboOf(cls)),
    ]);
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, 'pko', extra);
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
