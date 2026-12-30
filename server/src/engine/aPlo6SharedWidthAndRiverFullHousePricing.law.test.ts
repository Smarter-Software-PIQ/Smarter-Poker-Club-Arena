/**
 * LAW: SIX-CARD PLO6 SHARED-MEMORY BIDIRECTIONAL AGGRESSOR WIDTH AND DEFENDER FOLD
 * ADAPTATION, V58/V59 RIVER FULL-HOUSE AND NUT-BLOCKER CALL PRICING, AND PAIRED-BOARD
 * TINY-PRICE MADE-HAND GUARD
 * (Wave-4 Builder W4B, 2026-12-30;
 *  docs/horse-root-causes.d/w4b-plo6-shared-width-and-river-fullhouse-pricing.md).
 *
 * Registry: docs/laws.d/server-src-engine-aPlo6SharedWidthAndRiverFullHousePricing.md
 *
 * Pins:
 *  1. Six-Card-Calibrated `HorsePlo6SharedAggressorWidth.ts` (`holeCardCount === 6` ONLY):
 *     - Reads exclusively `decisionOpponentKnowledge` with six-card people priors
 *       (`PLO6_SHARED_PEOPLE_PRIORS`), zero imports from four- or five-card measured tables.
 *     - Returns exact `1.0` (`neutral`) whenever `hasAnySharedRead === false` (`tier === 'prior'`),
 *       whenever `holeCardCount !== 6` (`2, 4, 5`), or when observed rates equal the six-card
 *       people baseline (`PLO6_SHARED_PEOPLE_PRIORS`).
 *     - Aggressor width multiplier is strictly bounded to `[0.74, 1.65]` (tighter upper bound
 *       than two-card NLH `1.85` and four/five-card PLO `2.20` due to 15-combo nut saturation),
 *       and defender fold multiplier is strictly bounded to `[0.58, 1.25]` (capped at `<= 1.10`
 *       once the defender has called two postflop streets).
 *     - Through `HorseLogic.decide`, verified PLO6 nits tighten borderline facing-bet calls
 *       (`call -> fold`), verified PLO6 maniacs widen borderline facing-bet calls (`fold -> call`),
 *       verified sticky PLO6 calling stations suppress marginal bluffs (`bet -> check`), and
 *       verified PLO6 over-folders expand marginal bluffs (`check -> bet`).
 *  2. V58 & V59 PLO6 River Full-House and Nut-Blocker Over-Fold Repair (`HorsePlo6PricingPort.ts`
 *     & `HorseLogic.ts`):
 *     - Paired rivers (`v58_plo6_river_nuts`): made PLO6 full houses (`cat >= 7`, including
 *       underfulls) defend (`call`, never fold, flattening non-nut raises to `call`) against
 *       affordable river bets (`betToPot <= 0.40`), tiny-price probes (`potOdds <= 0.15`, even
 *       when committing `>= 15%` of stack), and verified wide shared-memory river bettors
 *       (`aggressorWidth > 1.18`), while still folding weak trips (`cat < 7`) and dominated
 *       underfulls facing large polar bets (`betToPot > 0.65`) from nit or prior opponents
 *       (`aggressorWidth <= 1.18`).
 *     - Unpaired rivers (`v59_plo6_river_unpaired_nuts`): strong made bluff-catchers (`cat >= 4`,
 *       `equity > potOdds + margin`) holding key nut blockers (such as the bare `Ah` nut-flush
 *       blocker with the nut straight) defend (`call`) against affordable river bets
 *       (`betToPot <= 0.40`) and verified wide aggressors (`aggressorWidth > 1.20`), while still
 *       folding holdings without nut blockers or against nit/prior large polar bets.
 *  3. Paired-Board Tiny-Price Guard (`HorsePloPairedBoardFold.ts`):
 *     - `ploPairedBoardMustFold` and `HorseLogic.decide` never fold a six-card PLO6 made hand
 *       (`cat >= 4`) facing a tiny-price (`potOdds <= 0.15`, including exact `0.15` boundary
 *       committing `>= 25%` of stack) bet when `equity >= 3 * potOdds`.
 *  4. Strict Cross-Game Isolation, Determinism, Receipt Validity, and Identity-Blindness:
 *     - Zero impact on PLO4, PLO5, and NLH decisions (`0` differences across seeds), zero
 *       `fastRandom()` consumption by `HorsePlo6SharedAggressorWidth`, valid decision receipts,
 *       and identical decisions regardless of `is_horse`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  fastRandom,
  omahaRiverBeatProbability,
  restoreFastRandom,
  saveFastRandom,
  seedFastRandom,
} from './HorseEval.js';
import { HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION } from './HorseHoldemSharedAggressorWidth.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION } from './HorseOmahaSharedAggressorWidth.js';
import { plo6RiverLiveFoldTest, plo6RiverTokenCallStands } from './HorsePlo6PricingPort.js';
import {
  PLO6_SHARED_AFFORDABLE_BET_TO_POT,
  PLO6_SHARED_AGGRESSOR_MAX_WIDTH,
  PLO6_SHARED_AGGRESSOR_MIN_WIDTH,
  PLO6_SHARED_DEFENDER_MAX_FOLD_MULT,
  PLO6_SHARED_DEFENDER_MIN_FOLD_MULT,
  PLO6_SHARED_DEFENDER_TWO_STREET_CAP,
  PLO6_SHARED_PAIRED_WIDE_THRESHOLD,
  PLO6_SHARED_PEOPLE_PRIORS,
  PLO6_SHARED_POLAR_BET_TO_POT,
  PLO6_SHARED_TINY_POT_ODDS,
  PLO6_SHARED_UNPAIRED_WIDE_THRESHOLD,
  plo6SharedAggressorWidthOf,
  plo6SharedDefenderFoldMultiplier,
  plo6UnpairedNutBlockerScore,
  readPlo6SharedOpponentKnowledge,
} from './HorsePlo6SharedAggressorWidth.js';
import { pairedBoardCallablePrice, ploPairedBoardMustFold } from './HorsePloPairedBoardFold.js';
import { horseDecisionReceiptIsValid } from './horseDecision/responseValidation.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile, type HudFamily } from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  const tokens = spec.trim().includes(' ')
    ? spec.trim().split(/\s+/)
    : (spec.replace(/\s+/g, '').match(/.{1,2}/g) ?? []);
  return tokens.map((tok) => ({
    rank: tok.slice(0, -1) as CardRank,
    suit: SUITS[tok.slice(-1)]!,
  }));
}

const AT_MS = Date.UTC(2026, 11, 30, 12, 0, 0);
const SEEDS = Array.from({ length: 24 }, (_, i) => (i + 1) * 7919);

function installOmahaHud(
  oppId: string,
  counts: {
    hands?: number;
    vpip?: [number, number];
    pfr?: [number, number];
    threeBet?: [number, number];
    foldSmHu?: [number, number];
    foldBgHu?: [number, number];
    stabFlopHu?: [number, number];
    stabTurnHu?: [number, number];
  },
  street: 'preflop' | 'flop' | 'turn' | 'river' = 'river',
  family: HudFamily = 'plo5'
): void {
  const p = emptyHudProfile(oppId, family);
  p.hands = counts.hands ?? 300;
  p.recAt = AT_MS;
  if (counts.vpip) {
    p.life['pf.vpip'] = counts.vpip;
    p.rec['pf.vpip'] = counts.vpip;
  }
  if (counts.pfr) {
    p.life['pf.pfr'] = counts.pfr;
    p.rec['pf.pfr'] = counts.pfr;
  }
  if (counts.threeBet) {
    p.life['pf.3bet'] = counts.threeBet;
    p.rec['pf.3bet'] = counts.threeBet;
  }
  if (counts.foldSmHu) {
    p.life['r.fb.sm.hu'] = counts.foldSmHu;
    p.rec['r.fb.sm.hu'] = counts.foldSmHu;
  }
  if (counts.foldBgHu) {
    p.life['t.fb.bg.hu'] = counts.foldBgHu;
    p.rec['t.fb.bg.hu'] = counts.foldBgHu;
  }
  if (counts.stabFlopHu) {
    p.life['f.stab.hu'] = counts.stabFlopHu;
    p.rec['f.stab.hu'] = counts.stabFlopHu;
  }
  if (counts.stabTurnHu) {
    p.life['t.stab.hu'] = counts.stabTurnHu;
    p.rec['t.stab.hu'] = counts.stabTurnHu;
  }
  installDecisionHud(buildHudPacket(family, [p], {}, AT_MS, street));
}

function makeSeat(seat: number, id: string, over: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    seat,
    user_id: id,
    username: `seat-${seat}`,
    stack: 400,
    bet: 0,
    totalInvested: 10,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...over,
  };
}

function buildRiverFacingState(params: {
  hole: string;
  board: string;
  variant?: string;
  bet: number;
  potBefore: number;
  heroStack?: number;
  oppId?: string;
  oppIsHorse?: boolean;
  extraOpponents?: number;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const oppId = params.oppId ?? '00000000-0000-4000-8000-00000000b601';
  const hero = makeSeat(1, '00000000-0000-4000-8000-00000000a601', {
    stack: params.heroStack ?? 400,
    cards: parseCards(params.hole),
  });
  const villain = makeSeat(2, oppId, {
    stack: 500,
    bet: params.bet,
    is_horse: params.oppIsHorse ?? false,
  });
  const extras = Array.from({ length: params.extraOpponents ?? 0 }, (_, idx) =>
    makeSeat(3 + idx, `00000000-0000-4000-8000-00000000c60${idx + 1}`, {
      stack: 400,
      bet: 0,
    })
  );
  const history: ActionRecord[] = [
    {
      seat: 1,
      userId: hero.user_id,
      action: 'check',
      amount: 0,
      timestamp: AT_MS - 1_000,
      stage: 'river',
    },
    {
      seat: 2,
      userId: oppId,
      action: 'bet',
      amount: params.bet,
      timestamp: AT_MS,
      stage: 'river',
    },
  ];
  const gs = {
    players: [hero, villain, ...extras],
    communityCards: parseCards(params.board),
    pot: params.potBefore + params.bet,
    currentBet: params.bet,
    toCall: params.bet,
    minRaise: params.bet,
    lastRaise: params.bet,
    stage: 'river',
    gameVariant: params.variant ?? 'plo6',
    bigBlind: 2,
    dealerSeat: 2,
    actionHistory: history,
    gameMode: 'cash',
    format: 'cash',
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('1. Six-card-calibrated HorsePlo6SharedAggressorWidth bounds and prior neutrality', () => {
  const OPP = '00000000-0000-4000-8000-00000000b601';

  it('enforces 6-card bounds [0.74, 1.65] and [0.58, 1.25] strictly tighter than NLH and 4/5-card PLO, and returns 1.0 on empty/prior HUD or non-6-card counts', () => {
    clearDecisionHud();
    expect(PLO6_SHARED_AGGRESSOR_MIN_WIDTH).toBe(0.74);
    expect(PLO6_SHARED_AGGRESSOR_MAX_WIDTH).toBe(1.65);
    expect(PLO6_SHARED_AGGRESSOR_MAX_WIDTH).toBeLessThan(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION);
    expect(PLO6_SHARED_AGGRESSOR_MAX_WIDTH).toBeLessThan(OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION);
    expect(PLO6_SHARED_DEFENDER_MIN_FOLD_MULT).toBe(0.58);
    expect(PLO6_SHARED_DEFENDER_MAX_FOLD_MULT).toBe(1.25);
    expect(PLO6_SHARED_DEFENDER_TWO_STREET_CAP).toBe(1.1);
    expect(PLO6_SHARED_PAIRED_WIDE_THRESHOLD).toBe(1.18);
    expect(PLO6_SHARED_UNPAIRED_WIDE_THRESHOLD).toBe(1.2);
    expect(PLO6_SHARED_AFFORDABLE_BET_TO_POT).toBe(0.4);
    expect(PLO6_SHARED_POLAR_BET_TO_POT).toBe(0.65);
    expect(PLO6_SHARED_TINY_POT_ODDS).toBe(0.15);

    const priorKn = readPlo6SharedOpponentKnowledge(OPP, 6, { atMs: AT_MS });
    expect(priorKn).not.toBeNull();
    expect(priorKn!.tier).toBe('prior');
    expect(priorKn!.hasAnySharedRead).toBe(false);
    expect(plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS })).toBe(1.0);
    expect(plo6SharedDefenderFoldMultiplier(OPP, 6, { atMs: AT_MS, priorStreetsCalled: 0 })).toBe(
      1.0
    );

    // Non-6-card hole counts ALWAYS return null / 1.0 even when an Omaha HUD packet is installed.
    installOmahaHud(OPP, {
      hands: 400,
      vpip: [400, 380],
      pfr: [400, 220],
      threeBet: [400, 110],
      foldSmHu: [200, 20],
      stabFlopHu: [200, 150],
    });
    for (const nonSix of [2, 4, 5]) {
      expect(readPlo6SharedOpponentKnowledge(OPP, nonSix, { atMs: AT_MS })).toBeNull();
      expect(plo6SharedAggressorWidthOf(OPP, nonSix, { atMs: AT_MS })).toBe(1.0);
      expect(plo6SharedDefenderFoldMultiplier(OPP, nonSix, { atMs: AT_MS })).toBe(1.0);
    }
  });

  it('leaves aggressor width and defender fold multiplier at 1.0 for an average six-card person matching PLO6_SHARED_PEOPLE_PRIORS, and never consumes fastRandom()', () => {
    installOmahaHud(OPP, {
      hands: 1000,
      vpip: [1000, Math.round(PLO6_SHARED_PEOPLE_PRIORS.vpip * 1000)],
      pfr: [1000, Math.round(PLO6_SHARED_PEOPLE_PRIORS.preflopRaise * 1000)],
      threeBet: [1000, Math.round(PLO6_SHARED_PEOPLE_PRIORS.threeBet * 1000)],
      stabFlopHu: [1000, Math.round(PLO6_SHARED_PEOPLE_PRIORS.betWhenCheckedTo * 1000)],
      foldSmHu: [1000, Math.round(PLO6_SHARED_PEOPLE_PRIORS.foldToBet * 1000)],
    });

    seedFastRandom(9191);
    const snap = saveFastRandom();
    const expectedNext = fastRandom();
    restoreFastRandom(snap);

    const w = plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS });
    const f = plo6SharedDefenderFoldMultiplier(OPP, 6, { atMs: AT_MS, priorStreetsCalled: 0 });
    expect(fastRandom()).toBe(expectedNext);
    expect(w).toBeCloseTo(1.0, 2);
    expect(f).toBeCloseTo(1.0, 2);
  });

  it('contracts into [0.74, 1.0) against verified PLO6 nits, expands into (1.0, 1.65] against verified PLO6 maniacs, and scales defender fold into [0.58, 1.25] with <= 1.10 two-street cap', () => {
    // Verified PLO6 nit (42% VPIP vs 85% baseline, 4% PFR, 1% 3-bet, 8% stab)
    installOmahaHud(OPP, {
      hands: 300,
      vpip: [300, 126],
      pfr: [300, 12],
      threeBet: [300, 3],
      stabFlopHu: [150, 12],
    });
    const nitWidth = plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS });
    expect(nitWidth).toBeGreaterThanOrEqual(PLO6_SHARED_AGGRESSOR_MIN_WIDTH);
    expect(nitWidth).toBeLessThan(0.84);

    // Verified extreme PLO6 maniac (98% VPIP, 75% PFR, 45% 3-bet, 85% stab) -> strictly capped at 1.65
    clearDecisionHud();
    installOmahaHud(OPP, {
      hands: 500,
      vpip: [500, 490],
      pfr: [500, 375],
      threeBet: [500, 225],
      stabFlopHu: [300, 255],
    });
    const maniacWidth = plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS });
    expect(maniacWidth).toBeGreaterThan(1.45);
    expect(maniacWidth).toBeLessThanOrEqual(PLO6_SHARED_AGGRESSOR_MAX_WIDTH);

    // Sticky calling station (96% VPIP, 6% fold to bet) -> [0.58, 1.0)
    clearDecisionHud();
    installOmahaHud(OPP, {
      hands: 300,
      vpip: [300, 288],
      foldSmHu: [200, 12],
    });
    const stationFold = plo6SharedDefenderFoldMultiplier(OPP, 6, {
      atMs: AT_MS,
      priorStreetsCalled: 0,
    });
    expect(stationFold).toBeGreaterThanOrEqual(PLO6_SHARED_DEFENDER_MIN_FOLD_MULT);
    expect(stationFold).toBeLessThan(0.75);

    // Verified over-folder (82% fold to bet vs 36% baseline) -> (1.0, 1.25], capped <= 1.10 after 2 called streets
    clearDecisionHud();
    installOmahaHud(OPP, {
      hands: 300,
      vpip: [300, 220],
      foldSmHu: [200, 164],
    });
    const overFolderFresh = plo6SharedDefenderFoldMultiplier(OPP, 6, {
      atMs: AT_MS,
      priorStreetsCalled: 0,
    });
    const overFolderTwoStreets = plo6SharedDefenderFoldMultiplier(OPP, 6, {
      atMs: AT_MS,
      priorStreetsCalled: 2,
    });
    expect(overFolderFresh).toBeGreaterThan(1.14);
    expect(overFolderFresh).toBeLessThanOrEqual(PLO6_SHARED_DEFENDER_MAX_FOLD_MULT);
    expect(overFolderTwoStreets).toBeLessThanOrEqual(PLO6_SHARED_DEFENDER_TWO_STREET_CAP);
  });

  it('drives HorseLogic.decide in PLO6 postflop facing-bet and continuation spots (nit tightening, maniac widening, station bluff suppression, over-folder continuation expansion)', () => {
    const oppId = '00000000-0000-4000-8000-00000000d602';
    // Turn facing-bet borderline call/fold spots in 6-card PLO6:
    // Board Ks 9d 4c 2h, Hero holds Kc Jd Td 8s 6h 3c (top pair + gutshot, borderline turn bluff-catcher).
    const makeTurnFacing = (bet: number) => {
      const hero = makeSeat(1, '00000000-0000-4000-8000-00000000a602', {
        stack: 300,
        cards: parseCards('Kc Jd Td 8s 6h 3c'),
      });
      const villain = makeSeat(2, oppId, { stack: 300, bet, is_horse: false });
      const gs = {
        players: [hero, villain],
        communityCards: parseCards('Ks 9d 4c 2h'),
        pot: 100 + bet,
        currentBet: bet,
        toCall: bet,
        minRaise: bet,
        lastRaise: bet,
        stage: 'turn',
        gameVariant: 'plo6',
        bigBlind: 2,
        dealerSeat: 1,
        actionHistory: [
          {
            seat: 2,
            userId: oppId,
            action: 'bet',
            amount: bet,
            timestamp: AT_MS,
            stage: 'turn',
          },
        ],
        gameMode: 'cash',
        format: 'cash',
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    const countTurnCalls = (bet: number): number => {
      let calls = 0;
      for (const seed of SEEDS) {
        const { hero, gs } = makeTurnFacing(bet);
        seedFastRandom(seed);
        const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts);
        expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
        if (d.action === 'call' || d.action === 'raise' || d.action === 'all_in') calls++;
      }
      return calls;
    };

    // At bet = 70 into 100: prior calls on 24/24 seeds, while verified PLO6 nit tightens call -> fold!
    clearDecisionHud();
    const priorCalls70 = countTurnCalls(70);
    installOmahaHud(
      oppId,
      { hands: 300, vpip: [300, 110], pfr: [300, 10], threeBet: [300, 2], stabTurnHu: [120, 8] },
      'turn'
    );
    const nitCalls70 = countTurnCalls(70);
    expect(nitCalls70).toBeLessThan(priorCalls70);

    // At bet = 92 into 100: prior mostly folds, while verified PLO6 maniac widens fold -> call!
    clearDecisionHud();
    const priorCalls92 = countTurnCalls(92);
    installOmahaHud(
      oppId,
      {
        hands: 300,
        vpip: [300, 292],
        pfr: [300, 195],
        threeBet: [300, 110],
        stabTurnHu: [120, 98],
      },
      'turn'
    );
    const maniacCalls92 = countTurnCalls(92);
    expect(maniacCalls92).toBeGreaterThan(priorCalls92);

    // Flop checked-to continuation spot in 6-card PLO6: over-folder gets bet into more often than sticky station.
    const makeFlopCheckedTo = () => {
      const hero = makeSeat(1, '00000000-0000-4000-8000-00000000a603', {
        stack: 300,
        cards: parseCards('Ah Qd 8c 7s 3d 2c'),
      });
      const villain = makeSeat(2, oppId, { stack: 300, bet: 0, is_horse: false });
      const gs = {
        players: [hero, villain],
        communityCards: parseCards('Ks 9d 4c'),
        pot: 24,
        currentBet: 0,
        toCall: 0,
        minRaise: 2,
        lastRaise: 2,
        stage: 'flop',
        gameVariant: 'plo6',
        bigBlind: 2,
        dealerSeat: 1,
        actionHistory: [
          {
            seat: 1,
            userId: hero.user_id,
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 3_000,
            stage: 'preflop',
          },
          {
            seat: 2,
            userId: oppId,
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 2_000,
            stage: 'preflop',
          },
          {
            seat: 2,
            userId: oppId,
            action: 'check',
            amount: 0,
            timestamp: AT_MS,
            stage: 'flop',
          },
        ],
        gameMode: 'cash',
        format: 'cash',
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    const countFlopBets = (): number => {
      let bets = 0;
      const seeds60 = Array.from({ length: 60 }, (_, i) => (i + 1) * 3571);
      for (const seed of seeds60) {
        const { hero, gs } = makeFlopCheckedTo();
        seedFastRandom(seed);
        const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts);
        expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
        if (d.action === 'bet' || d.action === 'all_in') bets++;
      }
      return bets;
    };

    clearDecisionHud();
    installOmahaHud(oppId, { hands: 300, vpip: [300, 290], foldSmHu: [200, 10] }, 'flop');
    const stationBets = countFlopBets();

    clearDecisionHud();
    installOmahaHud(oppId, { hands: 300, vpip: [300, 200], foldSmHu: [200, 175] }, 'flop');
    const overFolderBets = countFlopBets();

    expect(overFolderBets).toBeGreaterThan(stationBets);
  });
});

describe('2. V58 & V59 PLO6 river full-house and nut-blocker over-fold repair', () => {
  const OPP = '00000000-0000-4000-8000-00000000b601';

  it('V58 paired river: made full houses (cat >= 7) defend against <= 40% pot bets, tiny <= 15% potOdds multiway probes, and verified wide river bettors (> 1.18), while still folding weak trips and polar > 65% pot nit/prior bets', () => {
    // 1. Affordable 33% pot bet (50 into 150, potOdds = 50 / 250 = 0.20, betToPot = 0.333 <= 0.40):
    // Underfull Jacks Full (Js As Th Jh 5c 6c on Ts 2h 2d 3d 2s) and Fours Full (4h 4s 7c 8d 2h Js on 9d 4c 9c Ad 9h)
    // previously blanket-folded on 24/24 seeds; now both call cleanly on 24/24 seeds!
    for (const [hole, board] of [
      ['Js As Th Jh 5c 6c', 'Ts 2h 2d 3d 2s'],
      ['4h 4s 7c 8d 2h Js', '9d 4c 9c Ad 9h'],
    ] as const) {
      clearDecisionHud();
      for (const seed of SEEDS) {
        const { hero, gs } = buildRiverFacingState({
          hole,
          board,
          bet: 50,
          potBefore: 150,
          oppId: OPP,
        });
        expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(false);
        seedFastRandom(seed);
        const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts);
        expect(d.action).toBe('call');
        expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
      }
    }

    // 2. Tiny-price <= 15% potOdds stack-committing probe (22 into 150 with heroStack = 60 -> potOdds = 22 / 194 = 0.1134 <= 0.15,
    //    but 22 / 60 = 36.7% of stack so plo6RiverTokenCallStands is false!): V58 made full house defends 24/24 seeds!
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: 'Js As Th Jh 5c 6c',
        board: 'Ts 2h 2d 3d 2s',
        bet: 22,
        potBefore: 150,
        heroStack: 60,
        oppId: OPP,
      });
      expect(plo6RiverTokenCallStands(hero, gs)).toBe(false);
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(false);
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
        mind: true,
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      expect(d.action).toBe('call');
      expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
    }

    // 3. Large 75% pot bet (113 into 150, betToPot = 0.753 > 0.65):
    // Folds 24/24 seeds against prior/empty HUD AND against a verified PLO6 nit,
    // but defends (`call`) against a verified wide PLO6 aggressor (`aggressorWidth > 1.18`)!
    clearDecisionHud();
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: 'Js As Th Jh 5c 6c',
        board: 'Ts 2h 2d 3d 2s',
        bet: 113,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(true);
      seedFastRandom(seed);
      expect(
        HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts).action
      ).toBe('fold');
    }

    // Nit HUD on large 75% pot bet -> still folds 24/24 seeds
    installOmahaHud(OPP, {
      hands: 300,
      vpip: [300, 115],
      pfr: [300, 10],
      threeBet: [300, 3],
      stabFlopHu: [150, 12],
    });
    expect(plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS })).toBeLessThan(0.85);
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: 'Js As Th Jh 5c 6c',
        board: 'Ts 2h 2d 3d 2s',
        bet: 113,
        potBefore: 150,
        oppId: OPP,
      });
      seedFastRandom(seed);
      expect(
        HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts).action
      ).toBe('fold');
    }

    // Verified wide aggressor HUD (`aggressorWidth > 1.18`) on 75% pot bet -> defends (`call`)!
    clearDecisionHud();
    installOmahaHud(OPP, {
      hands: 300,
      vpip: [300, 290],
      pfr: [300, 185],
      threeBet: [300, 95],
      stabFlopHu: [150, 110],
    });
    expect(plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS })).toBeGreaterThan(
      PLO6_SHARED_PAIRED_WIDE_THRESHOLD
    );
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: 'Js As Th Jh 5c 6c',
        board: 'Ts 2h 2d 3d 2s',
        bet: 113,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(false);
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
        mind: true,
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      expect(d.action).toBe('call');
      expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
    }

    // 4. Weak trips (`cat = 4 < 7`) on a paired river STILL folds even to an affordable 33% pot bet!
    clearDecisionHud();
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: 'Kh Qd Jc 9h 8d 3c',
        board: 'Ks Kd 7h 4c 2s',
        bet: 50,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(true);
      seedFastRandom(seed);
      expect(
        HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts).action
      ).toBe('fold');
    }
  });

  it('V59 unpaired river: strong bluff-catcher with key nut blocker defends against <= 40% pot bets and verified wide aggressors (> 1.20), while folding without nut blockers or against nit/prior polar bets', () => {
    // Board Kh 9h 4h 2s Jd (unpaired 3-heart flush board).
    // Hero holds Ah Qc Td 8c 3c 5s: King-high Straight + bare Ah Nut-Flush Blocker!
    const nutBlockerHole = 'Ah Qc Td 8c 3c 5s';
    const flushBoard = 'Kh 9h 4h 2s Jd';
    expect(
      omahaRiverBeatProbability(parseCards(nutBlockerHole), parseCards(flushBoard), 6)!
    ).toBeGreaterThanOrEqual(0.3);
    expect(plo6UnpairedNutBlockerScore(parseCards(nutBlockerHole), parseCards(flushBoard))).toBe(
      1.0
    );

    // 1. Affordable 33% pot bet (50 into 150, betToPot = 0.333 <= 0.40) at prior -> defends (`call`)!
    clearDecisionHud();
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: nutBlockerHole,
        board: flushBoard,
        bet: 50,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(false);
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
        mind: true,
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      expect(d.action).toBe('call');
      expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
    }

    // 2. Large 75% pot bet (113 into 150, betToPot = 0.753 > 0.40):
    // Folds at prior (`aggressorWidth = 1.0`), but defends (`call`) against verified wide aggressor (`> 1.20`)!
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: nutBlockerHole,
        board: flushBoard,
        bet: 113,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(true);
      seedFastRandom(seed);
      expect(
        HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts).action
      ).toBe('fold');
    }

    installOmahaHud(OPP, {
      hands: 300,
      vpip: [300, 292],
      pfr: [300, 190],
      threeBet: [300, 100],
      stabFlopHu: [150, 115],
    });
    expect(plo6SharedAggressorWidthOf(OPP, 6, { atMs: AT_MS })).toBeGreaterThan(
      PLO6_SHARED_UNPAIRED_WIDE_THRESHOLD
    );
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: nutBlockerHole,
        board: flushBoard,
        bet: 113,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(false);
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
        mind: true,
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      expect(d.action).toBe('call');
      expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);
    }

    // 3. Without nut blockers (6h 5h 7c 8d 3c 5s low flush, blockerScore = 0), STILL folds even to 33% pot!
    clearDecisionHud();
    expect(
      plo6UnpairedNutBlockerScore(parseCards('6h 5h 7c 8d 3c 5s'), parseCards(flushBoard))
    ).toBe(0);
    for (const seed of SEEDS) {
      const { hero, gs } = buildRiverFacingState({
        hole: '6h 5h 7c 8d 3c 5s',
        board: flushBoard,
        bet: 50,
        potBefore: 150,
        oppId: OPP,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(true);
      seedFastRandom(seed);
      expect(
        HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: AT_MS,
        } as HorseDecideOpts).action
      ).toBe('fold');
    }
  });
});

describe('3. HorsePloPairedBoardFold PLO6 tiny-price made-hand guard and cross-game isolation', () => {
  it('never folds a PLO6 made hand (cat >= 4) at potOdds <= 0.15 when equity >= 3 * potOdds (including exact 0.15 boundary committing >= 25% of stack), while folding two pair (cat < 4) or dearer bets', () => {
    // Exact 0.15 potOdds boundary: toCall = 30, gs.pot = 170 (potBefore = 140 + bet 30 -> 30 / (170 + 30) = 0.15),
    // Hero stack = 100 (toCall = 30 >= 0.25 * 100 committing!).
    // Before fix: requiredEquity = 0.15 was NOT < 0.15, and 30 / 100 = 0.30 was NOT < 0.15 of stack, so
    // ploPairedBoardMustFold folded! Now PLO6 made hand (cat >= 4, Ace-high flush on paired flop) with equity >= 0.45 stands aside!
    const heroFlush = makeSeat(1, 'hero-p6', {
      stack: 100,
      bet: 0,
      cards: parseCards('Ah Qh Td 9s 6c 3c'), // Ace-high heart flush (cat = 6 >= 4) on Kh 7h 7s 2h
    });
    const villain = makeSeat(2, 'villain-p6', {
      stack: 0,
      bet: 30,
      is_all_in: true,
    });
    const board = parseCards('Kh 7h 7s 2h');
    const callable = pairedBoardCallablePrice({
      hero: heroFlush,
      players: [heroFlush, villain],
      toCall: 30,
      pot: 170,
    });
    expect(callable.price).toBeCloseTo(0.15, 9);

    expect(
      ploPairedBoardMustFold({
        gameVariant: 'plo6',
        hiLo: false,
        multiBoard: false,
        board,
        hero: heroFlush,
        players: [heroFlush, villain],
        currentBet: 30,
        toCall: 30,
        pot: 170,
        hudActive: true,
      })
    ).toBe(false);
    // opts = {} parity: without omahaOpponentLifetimeHud / hudActive, baseline fold stands untouched
    expect(
      ploPairedBoardMustFold({
        gameVariant: 'plo6',
        hiLo: false,
        multiBoard: false,
        board,
        hero: heroFlush,
        players: [heroFlush, villain],
        currentBet: 30,
        toCall: 30,
        pot: 170,
      })
    ).toBe(true);

    // Through HorseLogic.decide on the exact same node: calls, never folds!
    const gsTurn = {
      players: [heroFlush, villain],
      communityCards: board,
      pot: 170,
      currentBet: 30,
      toCall: 30,
      minRaise: 30,
      lastRaise: 30,
      stage: 'turn',
      gameVariant: 'plo6',
      bigBlind: 2,
      dealerSeat: 2,
      actionHistory: [
        {
          seat: 2,
          userId: villain.user_id,
          action: 'all_in',
          amount: 30,
          timestamp: AT_MS,
          stage: 'turn',
        },
      ],
      gameMode: 'cash',
      format: 'cash',
    } as unknown as HorseGameStateV2;
    for (const seed of SEEDS.slice(0, 12)) {
      seedFastRandom(seed);
      const d = HorseLogic.decide(heroFlush, gsTurn, 'balanced', {}, {
        mind: false,
        omahaOpponentLifetimeHud: true,
      } as HorseDecideOpts);
      expect(d.action).toBe('call');
      expect(horseDecisionReceiptIsValid(d, 'plo6')).toBe(true);

      seedFastRandom(seed);
      const dBase = HorseLogic.decide(heroFlush, gsTurn, 'balanced', {}, {});
      expect(dBase.action).toBe('fold');
    }

    // Two pair (`cat = 3 < 4`) at exact 0.15 boundary STILL folds even with hudActive: true!
    const heroTwoPair = {
      ...heroFlush,
      cards: parseCards('Ks Qd Jc 9s 6c 3c'),
    };
    expect(
      ploPairedBoardMustFold({
        gameVariant: 'plo6',
        hiLo: false,
        multiBoard: false,
        board,
        hero: heroTwoPair,
        players: [heroTwoPair, villain],
        currentBet: 30,
        toCall: 30,
        pot: 170,
        hudActive: true,
      })
    ).toBe(true);
  });

  it('is 100% identity-blind (is_horse true vs false) and produces zero impact on PLO4, PLO5, and NLH', () => {
    const oppId = '00000000-0000-4000-8000-00000000e699';
    installOmahaHud(oppId, {
      hands: 300,
      vpip: [300, 288],
      pfr: [300, 180],
      threeBet: [300, 92],
      stabFlopHu: [150, 108],
    });

    // Identity-blindness in PLO6
    for (const seed of SEEDS.slice(0, 12)) {
      const humanOpp = buildRiverFacingState({
        hole: 'Js As Th Jh 5c 6c',
        board: 'Ts 2h 2d 3d 2s',
        bet: 113,
        potBefore: 150,
        oppId,
        oppIsHorse: false,
      });
      const horseOpp = buildRiverFacingState({
        hole: 'Js As Th Jh 5c 6c',
        board: 'Ts 2h 2d 3d 2s',
        bet: 113,
        potBefore: 150,
        oppId,
        oppIsHorse: true,
      });
      seedFastRandom(seed);
      const dHuman = HorseLogic.decide(humanOpp.hero, humanOpp.gs, 'balanced', {}, {
        mind: true,
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      seedFastRandom(seed);
      const dHorse = HorseLogic.decide(horseOpp.hero, horseOpp.gs, 'balanced', {}, {
        mind: true,
        omahaOpponentLifetimeHud: true,
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      expect(dHuman.action).toBe(dHorse.action);
      expect(dHuman.amount).toBe(dHorse.amount);

      // opts = {} parity on river full-house node too:
      seedFastRandom(seed);
      const dOptsEmpty = HorseLogic.decide(
        buildRiverFacingState({
          hole: 'Js As Th Jh 5c 6c',
          board: 'Ts 2h 2d 3d 2s',
          bet: 50,
          potBefore: 150,
          oppId,
        }).hero,
        buildRiverFacingState({
          hole: 'Js As Th Jh 5c 6c',
          board: 'Ts 2h 2d 3d 2s',
          bet: 50,
          potBefore: 150,
          oppId,
        }).gs,
        'balanced',
        {},
        {}
      );
      expect(dOptsEmpty.action).toBe('fold');
    }

    // PLO4, PLO5, and NLH decisions at prior/empty HUD are 100% untouched and never enter PLO6 river rules
    clearDecisionHud();
    for (const [variant, hole] of [
      ['plo4', 'Js As Th Jh'],
      ['plo5', 'Js As Th Jh 5c'],
      ['nlh', 'Js Jh'],
    ] as const) {
      const { hero, gs } = buildRiverFacingState({
        hole,
        board: 'Ts 2h 2d 3d 2s',
        variant,
        bet: 50,
        potBefore: 150,
        oppId,
      });
      expect(plo6RiverLiveFoldTest(hero, gs, { hudActive: true })).toBe(false);
      for (const seed of SEEDS.slice(0, 8)) {
        seedFastRandom(seed);
        const dOn = HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: false,
          v58Plo6RiverNuts: true,
          v59Plo6RiverUnpaired: true,
        } as HorseDecideOpts);
        seedFastRandom(seed);
        const dOff = HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: false,
          v58Plo6RiverNuts: false,
          v59Plo6RiverUnpaired: false,
        } as HorseDecideOpts);
        expect(dOn.action).toBe(dOff.action);
        expect(dOn.amount).toBe(dOff.amount);
      }
    }
  });
});
