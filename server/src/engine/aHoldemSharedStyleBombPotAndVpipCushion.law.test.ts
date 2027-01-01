/**
 * LAW: 2-CARD NLH SHARED-MEMORY BIDIRECTIONAL STYLE ADAPTATION, SINGLE- & DOUBLE-BOARD BOMB POT
 * 100%-RANGE POSTFLOP DISCIPLINE, AND VOLUNTARY EARLY-POSITION DEAD-OMAHA VPIP CUSHION
 * (Wave-3 Builder C, 2026-12-30;
 *  docs/horse-root-causes.d/nlh-shared-style-bombpot-and-vpip-position-discipline.md).
 *
 * Registry: docs/laws.d/server-src-engine-aHoldemSharedStyleBombPotAndVpipCushion.md
 *
 * Pins:
 *  1. NLH Shared-Memory Bidirectional Style Adaptation (`HorseHoldemSharedAggressorWidth.ts`):
 *     - `holdemSharedAggressorExpansionOf` returns `1.0` at `'prior'` / unmeasured baseline,
 *       contracts `< 1.0` (floor `0.68`) against verified tight/selective NLH bettors, and expands
 *       `> 1.0` (cap `1.85`, strictly bounded below 5-card PLO5's `2.20`) against verified wide NLH
 *       aggressors across cash and tournament formats.
 *     - `holdemSharedDefenderFoldMultiplier` returns `1.0` at `'prior'`, scales down `[0.55, 1.0)`
 *       against verified sticky NLH calling stations, scales modestly up `(1.0, 1.32]` against NLH
 *       over-folders, and caps `<= 1.12` once `priorStreetsCalledCount >= 2`.
 *     - `HorseHoldemFacingBetPeoplePrior.ts`, `HorseHoldemBluffRollOnPeople.ts`, and `HorseLogic.ts`
 *       remain 100% byte-identical when shared memory is empty (`tier === 'prior'`), adapt cleanly
 *       when an NLH HUD packet is installed, are 100% identity-blind, and draw zero `fastRandom()`.
 *  2. Single- & Double-Board Bomb Pot 100%-Range Postflop Discipline (`HorseBombPotDiscipline.ts`):
 *     - Zero effect (`null`, byte-identical `HorseLogic.decide` and RNG stream) whenever
 *       `!gs.bombPot` or `gs.stage === 'preflop'`.
 *     - In Double-Board Bomb Pots (`communityCards2.length >= 3`), folds weak/dominated bottom-tier
 *       holdings on both boards against large bets (`price > 0.26`), while continuing with token
 *       bets (`price <= 0.14`), freeroll locks / near-locks (`price <= 0.28`), or two-board strength
 *       in both 2-card NLH and 4/5-card PLO.
 *     - When checked to (`toCall === 0`) in multiway (`activeOpponents >= 2`, 3+ way) Bomb Pots,
 *       checks pure unsupported air instead of donating stabs into 3+ uncapped 100%-range opponents.
 *  3. Position- & Structure-Aware Voluntary VPIP-Floor Early Cushion (`HorseLogic.ts`):
 *     - Withholds voluntary cushion limps (`handsUntilMustPlay >= 3`) in early position (`UTG` /
 *       `HJ`, `playersBehind >= 3`) on structurally self-dead Omaha trash (`maxRankCount >= 4` or
 *       `maxSuitCount >= 4`), while always limping in late position, with playable hands, in 2-card
 *       NLH, and whenever near or at the floor cliff (`handsUntilMustPlay < 3`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import {
  fastRandom,
  restoreFastRandom,
  saveFastRandom,
  seedFastRandom,
  variantInfo,
} from './HorseEval.js';
import {
  HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION,
  HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION,
  HOLDEM_SHARED_DEFENDER_MAX_FOLD_MULT,
  HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT,
  HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP,
  holdemDecisionTimestampOf,
  holdemPriorStreetsCalledBy,
  holdemSharedAggressorExpansionOf,
  holdemSharedDefenderFoldMultiplier,
  readHoldemSharedOpponentKnowledge,
} from './HorseHoldemSharedAggressorWidth.js';
import {
  holdemBluffRollOnPeopleVerdict,
  holdemBluffRollPeopleFold,
} from './HorseHoldemBluffRollOnPeople.js';
import {
  holdemFacingBetOwnShares,
  holdemFacingBetPrice,
  holdemFacingBetRegionWins,
  holdemFacingBetTopShare,
} from './HorseHoldemFacingBetPeoplePrior.js';
import {
  BOMB_POT_DOUBLE_BOARD_LARGE_PRICE,
  BOMB_POT_TOKEN_BET_MAX_PRICE,
  applyBombPotPostflopDiscipline,
  evaluateBombPotPostflopSpot,
} from './HorseBombPotDiscipline.js';
import {
  HorseLogic,
  isStructurallyDeadOmahaHand,
  vpipFloorLimpOnlySelects,
  vpipFloorLimpOnlyStep,
  vpipVoluntaryEarlyPositionOmahaTrashWait,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION } from './HorseOmahaSharedAggressorWidth.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile, type HudFamily } from './opponentHud/OpponentHudProfile.js';
import { decideAt, PRODUCTION_28372C9A, SPOTS } from './HorseVpipFloorLimpOnly.test-support.js';
import { decideLightning, type PoolFloor } from './HorseLightningParity.test-support.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function parseCards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const AT_MS = Date.UTC(2026, 11, 30, 6, 0, 0);

function installNlhProfile(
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
  family: HudFamily = 'nlh'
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
    stack: 200,
    bet: 0,
    totalInvested: 4,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...over,
  };
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('1. NLH-specific bidirectional shared-memory adaptation', () => {
  const OPP_A = '00000000-0000-4000-8000-00000000a101';
  const OPP_B = '00000000-0000-4000-8000-00000000b202';

  it('returns exact 1.0 on null or prior tier and bounds 2-card NLH expansion strictly below PLO5', () => {
    clearDecisionHud();
    expect(HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION).toBe(0.68);
    expect(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION).toBe(1.85);
    expect(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION).toBeLessThan(
      OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION
    );

    expect(holdemSharedAggressorExpansionOf(null)).toBe(1.0);
    expect(holdemSharedDefenderFoldMultiplier(null, 0)).toBe(1.0);
    expect(holdemSharedDefenderFoldMultiplier(null, 2)).toBe(1.0);

    const priorKn = readHoldemSharedOpponentKnowledge(OPP_A, AT_MS, false);
    expect(priorKn).not.toBeNull();
    expect(priorKn!.tier).toBe('prior');
    expect(holdemSharedAggressorExpansionOf(priorKn)).toBe(1.0);
    expect(holdemSharedDefenderFoldMultiplier(priorKn, 0)).toBe(1.0);
    expect(holdemSharedDefenderFoldMultiplier(priorKn, 2)).toBe(1.0);
  });

  it('contracts < 1.0 (floor 0.68) vs tight/selective NLH players and expands > 1.0 (cap 1.85) vs wide NLH aggressors', () => {
    // Tight/selective NLH player: low PFR (3%), low 3-bet (1%), low postflop stab (10%)
    installNlhProfile(OPP_A, {
      hands: 400,
      vpip: [400, 72],
      pfr: [400, 12],
      threeBet: [180, 2],
      stabFlopHu: [120, 12],
    });
    const tightKn = readHoldemSharedOpponentKnowledge(OPP_A, AT_MS, false)!;
    expect(tightKn.tier).not.toBe('prior');
    expect(tightKn.preflopRaise.rate).toBeLessThan(tightKn.preflopRaise.prior * 0.65);
    const tightExp = holdemSharedAggressorExpansionOf(tightKn);
    expect(tightExp).toBeGreaterThanOrEqual(HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION);
    expect(tightExp).toBeLessThan(0.86);

    // Wide NLH aggressor: high PFR (46%), high 3-bet (24%), high postflop stab (68%)
    installNlhProfile(OPP_B, {
      hands: 400,
      vpip: [400, 260],
      pfr: [400, 184],
      threeBet: [180, 44],
      stabFlopHu: [140, 96],
    });
    const wideKn = readHoldemSharedOpponentKnowledge(OPP_B, AT_MS, false)!;
    expect(wideKn.preflopRaise.rate).toBeGreaterThan(wideKn.preflopRaise.prior * 1.45);
    const wideExp = holdemSharedAggressorExpansionOf(wideKn);
    expect(wideExp).toBeGreaterThan(1.3);
    expect(wideExp).toBeLessThanOrEqual(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION);

    // Extreme 100%-raising NLH profile still respects the 1.85 2-card NLH ceiling, cash & tournament
    installNlhProfile(OPP_B, {
      hands: 600,
      vpip: [600, 590],
      pfr: [600, 560],
      threeBet: [300, 260],
      stabFlopHu: [250, 240],
    });
    expect(holdemSharedAggressorExpansionOf(OPP_B, AT_MS, false)).toBeLessThanOrEqual(1.85);
    expect(holdemSharedAggressorExpansionOf(OPP_B, AT_MS, true)).toBeLessThanOrEqual(1.85);
    expect(holdemSharedAggressorExpansionOf(OPP_B, AT_MS, true)).toBeGreaterThan(1.25);
  });

  it('scales defender fold multiplier for sticky stations, over-folders, and two-street condensed callers', () => {
    // Sticky NLH calling station: VPIP 68%, foldToBet 14%
    installNlhProfile(OPP_A, {
      hands: 350,
      vpip: [350, 238],
      pfr: [350, 40],
      foldSmHu: [120, 16],
      foldBgHu: [80, 12],
    });
    const stationKn = readHoldemSharedOpponentKnowledge(OPP_A, AT_MS, false)!;
    expect(stationKn.foldToBet.rate).toBeLessThan(stationKn.foldToBet.prior * 0.78);
    const stationMult = holdemSharedDefenderFoldMultiplier(stationKn, 0);
    expect(stationMult).toBeGreaterThanOrEqual(HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT);
    expect(stationMult).toBeLessThan(0.85);

    // Verified NLH over-folder: foldToBet 78%
    installNlhProfile(OPP_B, {
      hands: 350,
      vpip: [350, 95],
      pfr: [350, 55],
      foldSmHu: [120, 94],
      foldBgHu: [80, 62],
    });
    const folderKn = readHoldemSharedOpponentKnowledge(OPP_B, AT_MS, false)!;
    expect(folderKn.foldToBet.rate).toBeGreaterThan(folderKn.foldToBet.prior * 1.22);
    const folderMult0 = holdemSharedDefenderFoldMultiplier(folderKn, 0);
    expect(folderMult0).toBeGreaterThan(1.14);
    expect(folderMult0).toBeLessThanOrEqual(HOLDEM_SHARED_DEFENDER_MAX_FOLD_MULT);

    // Condensed two-street caller cap (<= 1.12)
    const folderMult2 = holdemSharedDefenderFoldMultiplier(folderKn, 2);
    expect(folderMult2).toBeLessThanOrEqual(HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP);
    expect(folderMult2).toBeLessThan(folderMult0);
  });

  it('preserves byte-identical outputs on prior tier and adapts facing-bet & bluff-roll pricing with zero RNG', () => {
    const rngBefore = saveFastRandom();
    seedFastRandom(424242);
    const streamSnap = saveFastRandom();
    try {
      clearDecisionHud();
      const board = parseCards('Ah Kd 9c 8s 3d');
      const bluffCatcher = parseCards('Kh Qh');
      const wins = holdemFacingBetRegionWins(bluffCatcher, board)!;

      // Prior tier: 100% byte-identical to unparameterized baseline
      const baseShares = holdemFacingBetOwnShares(0.75, 'b', 'single', null);
      const priorShares = holdemFacingBetOwnShares(0.75, 'b', 'single', null, {
        opponentUserId: OPP_A,
        atMs: AT_MS,
      });
      expect(priorShares).toEqual(baseShares);

      const history: ActionRecord[] = [
        {
          seat: 1,
          userId: 'hero',
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: AT_MS - 9000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS - 8000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 7000,
        },
        {
          seat: 1,
          userId: 'hero',
          stage: 'flop',
          action: 'bet',
          amount: 8,
          timestamp: AT_MS - 6000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'flop',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 5000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 4000,
        },
        {
          seat: 1,
          userId: 'hero',
          stage: 'turn',
          action: 'bet',
          amount: 18,
          timestamp: AT_MS - 3000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'turn',
          action: 'call',
          amount: 18,
          timestamp: AT_MS - 2000,
        },
      ];
      expect(holdemDecisionTimestampOf(history)).toBe(AT_MS - 2000);
      expect(holdemPriorStreetsCalledBy(history, 2, 'river', 1)).toBe(2);

      const emptyRecs = { recent: null, lifetime: null, riverRecent: null };
      const baseFold = holdemBluffRollPeopleFold('river', history, 1, 0.5, emptyRecs);
      const priorFold = holdemBluffRollPeopleFold('river', history, 1, 0.5, {
        ...emptyRecs,
        opponentUserId: OPP_A,
        opponentSeat: 2,
        atMs: holdemDecisionTimestampOf(history),
      });
      expect(priorFold).toEqual(baseFold);

      // Selective NLH bettor increases top-fifth value concentration & lowers bluff-catcher EV;
      // Wide NLH aggressor increases bluff/thin-value share & raises bluff-catcher EV.
      installNlhProfile(OPP_A, {
        hands: 400,
        vpip: [400, 68],
        pfr: [400, 10],
        threeBet: [180, 2],
        stabFlopHu: [120, 10],
      });
      const tightShares = holdemFacingBetOwnShares(0.75, 'b', 'single', null, {
        opponentUserId: OPP_A,
        atMs: AT_MS,
      });
      installNlhProfile(OPP_B, {
        hands: 400,
        vpip: [400, 265],
        pfr: [400, 190],
        threeBet: [180, 48],
        stabFlopHu: [140, 98],
      });
      const wideShares = holdemFacingBetOwnShares(0.75, 'b', 'single', null, {
        opponentUserId: OPP_B,
        atMs: AT_MS,
      });

      expect(holdemFacingBetTopShare(tightShares.share)).toBeGreaterThan(
        holdemFacingBetTopShare(baseShares.share)
      );
      expect(holdemFacingBetTopShare(wideShares.share)).toBeLessThan(
        holdemFacingBetTopShare(baseShares.share)
      );

      const tightPrice = holdemFacingBetPrice(wins.wins, tightShares, 100, 50, 0)!;
      const basePrice = holdemFacingBetPrice(wins.wins, baseShares, 100, 50, 0)!;
      const widePrice = holdemFacingBetPrice(wins.wins, wideShares, 100, 50, 0)!;
      expect(tightPrice.value).toBeLessThan(basePrice.value);
      expect(widePrice.value).toBeGreaterThan(basePrice.value);

      // Sticky station suppresses bluff-roll verdict on checked-through flop/turn line
      const chkHistory: ActionRecord[] = [
        {
          seat: 1,
          userId: 'hero',
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: AT_MS - 5000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS - 4000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 3000,
        },
        {
          seat: 1,
          userId: 'hero',
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 2000,
        },
        {
          seat: 2,
          userId: OPP_A,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 1000,
        },
        {
          seat: 1,
          userId: 'hero',
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 500,
        },
      ];
      installNlhProfile(OPP_A, {
        hands: 350,
        vpip: [350, 240],
        pfr: [350, 35],
        foldSmHu: [120, 10],
        foldBgHu: [80, 6],
      });
      const stationVerdict = holdemBluffRollOnPeopleVerdict(
        'river',
        chkHistory,
        1,
        0.04,
        {
          ...emptyRecs,
          opponentUserId: OPP_A,
          opponentSeat: 2,
          atMs: holdemDecisionTimestampOf(chkHistory),
        },
        1.5,
        0.1
      );
      installNlhProfile(OPP_B, {
        hands: 350,
        vpip: [350, 90],
        pfr: [350, 50],
        foldSmHu: [120, 98],
        foldBgHu: [80, 66],
      });
      const folderVerdict = holdemBluffRollOnPeopleVerdict(
        'river',
        chkHistory,
        1,
        0.04,
        {
          ...emptyRecs,
          opponentUserId: OPP_B,
          opponentSeat: 2,
          atMs: holdemDecisionTimestampOf(chkHistory),
        },
        1.5,
        0.1
      );
      expect(stationVerdict.ratio).toBeNull();
      expect(folderVerdict.ratio).not.toBeNull();

      // Identity-blindness: identical counts on two distinct UUIDs give identical numbers
      const expB = holdemSharedAggressorExpansionOf(OPP_B, AT_MS, false);
      const defB = holdemSharedDefenderFoldMultiplier(OPP_B, 1, AT_MS, false);
      installNlhProfile(OPP_A, {
        hands: 350,
        vpip: [350, 90],
        pfr: [350, 50],
        foldSmHu: [120, 98],
        foldBgHu: [80, 66],
      });
      expect(holdemSharedAggressorExpansionOf(OPP_A, AT_MS, false)).toBe(expB);
      expect(holdemSharedDefenderFoldMultiplier(OPP_A, 1, AT_MS, false)).toBe(defB);

      // Zero fastRandom() draws consumed across all evaluations
      expect(saveFastRandom()).toBe(streamSnap);
    } finally {
      restoreFastRandom(rngBefore);
    }
  });
});

describe('2. Single- and Double-Board Bomb Pot 100%-range postflop discipline', () => {
  function makeBombPotState(cfg: {
    variant: 'nlh' | 'plo4' | 'plo5';
    bombPot: boolean;
    stage?: 'preflop' | 'flop' | 'turn' | 'river';
    heroCards: string;
    board1: string;
    board2?: string;
    numOpponents: number;
    potBeforeBet: number;
    facingBetAmount: number;
  }): { hero: SeatPlayer; gs: HorseGameStateV2 } {
    const hero = makeSeat(1, '00000000-0000-4000-8000-000000000001', {
      cards: parseCards(cfg.heroCards),
      stack: 400,
      bet: 0,
    });
    const opponents: SeatPlayer[] = [];
    for (let i = 0; i < cfg.numOpponents; i++) {
      const seatNum = i + 2;
      const isBettor = cfg.facingBetAmount > 0 && i === 0;
      opponents.push(
        makeSeat(seatNum, `00000000-0000-4000-8000-00000000000${seatNum}`, {
          stack: 400 - (isBettor ? cfg.facingBetAmount : 0),
          bet: isBettor ? cfg.facingBetAmount : 0,
        })
      );
    }
    const stage = cfg.stage ?? 'flop';
    const history: ActionRecord[] =
      cfg.facingBetAmount > 0
        ? [
            {
              seat: 2,
              userId: opponents[0]!.user_id,
              stage,
              action: 'bet',
              amount: cfg.facingBetAmount,
              timestamp: AT_MS,
            },
          ]
        : [];
    const gs = {
      players: [hero, ...opponents],
      communityCards: parseCards(cfg.board1),
      communityCards2: cfg.board2 ? parseCards(cfg.board2) : [],
      communityCards3: [],
      boardCount: cfg.board2 ? 2 : 1,
      bombPot: cfg.bombPot,
      gameVariant: cfg.variant,
      gameMode: 'cash',
      format: 'cash',
      stage,
      pot: cfg.potBeforeBet + cfg.facingBetAmount,
      currentBet: cfg.facingBetAmount,
      bigBlind: 2,
      smallBlind: 1,
      minRaise: Math.max(2, cfg.facingBetAmount),
      minRaiseTo: cfg.facingBetAmount > 0 ? cfg.facingBetAmount * 2 : 2,
      maxRaiseTo: 400,
      dealerSeat: cfg.numOpponents + 1,
      actionHistory: history,
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  }

  it('has zero effect whenever !gs.bombPot or gs.stage === preflop and draws zero fastRandom()', () => {
    const nonBomb = makeBombPotState({
      variant: 'plo5',
      bombPot: false,
      heroCards: '7c 4d 2h 9s Jc',
      board1: 'As Ks Qs',
      board2: 'Td 9d 8d',
      numOpponents: 4,
      potBeforeBet: 24,
      facingBetAmount: 24,
    });
    const rng = saveFastRandom();
    seedFastRandom(777);
    const snap = saveFastRandom();
    try {
      const vi = variantInfo('plo5');
      expect(evaluateBombPotPostflopSpot(nonBomb.hero, nonBomb.gs, vi)).toBeNull();
      expect(
        applyBombPotPostflopDiscipline(
          { action: 'call', amount: 24, thinkTime: 0 },
          nonBomb.hero,
          nonBomb.gs,
          vi
        )
      ).toBeNull();

      const preflopBomb = makeBombPotState({
        variant: 'plo5',
        bombPot: true,
        stage: 'preflop',
        heroCards: '7c 4d 2h 9s Jc',
        board1: 'As Ks Qs',
        numOpponents: 4,
        potBeforeBet: 24,
        facingBetAmount: 12,
      });
      expect(
        applyBombPotPostflopDiscipline(
          { action: 'call', amount: 12, thinkTime: 0 },
          preflopBomb.hero,
          preflopBomb.gs,
          vi
        )
      ).toBeNull();
      expect(saveFastRandom()).toBe(snap);
    } finally {
      restoreFastRandom(rng);
    }
  });

  it('Double-Board Bomb Pot: folds weak/dominated bottom-tier holdings on both boards vs large bets (price > 0.26) in NLH & PLO5', () => {
    expect(BOMB_POT_DOUBLE_BOARD_LARGE_PRICE).toBe(0.26);
    expect(BOMB_POT_TOKEN_BET_MAX_PRICE).toBe(0.14);

    // 1. PLO5 Double-Board facing pot bet (price = 24/72 = 0.333 > 0.26) with weak bottom pairs
    //    and zero nut draws on BOTH boards -> folds
    const bothBoardsWeakPlo5 = makeBombPotState({
      variant: 'plo5',
      bombPot: true,
      heroCards: '3c 5d 7h 9s Qc',
      board1: 'Ah Kd 3s',
      board2: 'Ac Td 7s',
      numOpponents: 4,
      potBeforeBet: 24,
      facingBetAmount: 24,
    });
    const viPlo5 = variantInfo('plo5');
    const spotBothWeak = evaluateBombPotPostflopSpot(
      bothBoardsWeakPlo5.hero,
      bothBoardsWeakPlo5.gs,
      viPlo5
    )!;
    expect(spotBothWeak.price).toBeGreaterThan(0.26);
    expect(spotBothWeak.boards.every((b) => b.isBottomTierWeak)).toBe(true);
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', amount: 24, thinkTime: 0 },
        bothBoardsWeakPlo5.hero,
        bothBoardsWeakPlo5.gs,
        viPlo5
      )
    ).toEqual({ action: 'fold', thinkTime: 0 });

    // 2. PLO5 Double-Board facing pot bet (price = 0.333) with bottom pair on board 1 and only an
    //    unmade straight draw on board 2 (combined split-pot ceiling < 0.26 < 0.333) -> also folds
    const oneSideDrawDeadOtherPlo5 = makeBombPotState({
      variant: 'plo5',
      bombPot: true,
      heroCards: '3c 6d 8h Js Qc',
      board1: 'Ah Kd 3s',
      board2: 'Ac Td 8s',
      numOpponents: 4,
      potBeforeBet: 24,
      facingBetAmount: 24,
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', amount: 24, thinkTime: 0 },
        oneSideDrawDeadOtherPlo5.hero,
        oneSideDrawDeadOtherPlo5.gs,
        viPlo5
      )
    ).toEqual({ action: 'fold', thinkTime: 0 });

    // End-to-end HorseLogic.decide on the weak double-board pot bet also folds
    seedFastRandom(2026);
    expect(
      HorseLogic.decide(
        bothBoardsWeakPlo5.hero,
        bothBoardsWeakPlo5.gs,
        'balanced',
        {},
        { mind: false }
      ).action
    ).toBe('fold');

    // NLH 2-card Double-Board facing pot bet with bottom pair on board 1 and air on board 2 -> folds
    const weakNlh = makeBombPotState({
      variant: 'nlh',
      bombPot: true,
      heroCards: '4c 5d',
      board1: 'Ah Ks 4h',
      board2: 'Qd Jc 9s',
      numOpponents: 3,
      potBeforeBet: 20,
      facingBetAmount: 20,
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', amount: 20, thinkTime: 0 },
        weakNlh.hero,
        weakNlh.gs,
        variantInfo('nlh')
      )
    ).toEqual({ action: 'fold', thinkTime: 0 });
  });

  it('Double-Board & Single-Board Bomb Pot: preserves token bets (price <= 0.14), freeroll locks, and two-board strength', () => {
    const viPlo5 = variantInfo('plo5');

    // Token bet: bet = 3 into potBeforeBet = 24 -> pot = 27, toCall = 3 -> price = 3/30 = 0.10 <= 0.14 -> untouched
    const tokenSpot = makeBombPotState({
      variant: 'plo5',
      bombPot: true,
      heroCards: '3c 6d 8h Js Qc',
      board1: 'Ah Kd 3s',
      board2: 'Ac Td 8s',
      numOpponents: 4,
      potBeforeBet: 24,
      facingBetAmount: 3,
    });
    const callToken: HorseDecision = { action: 'call', amount: 3, thinkTime: 0 };
    expect(
      applyBombPotPostflopDiscipline(callToken, tokenSpot.hero, tokenSpot.gs, viPlo5)
    ).toBeNull();

    // True freeroll lock on board 1 (nut flush AhKh on Qh7h2h) + air on board 2 facing pot bet -> never folded!
    const freerollLock = makeBombPotState({
      variant: 'nlh',
      bombPot: true,
      heroCards: 'Ah Kh',
      board1: 'Qh 7h 2h',
      board2: '9c 8d 3s',
      numOpponents: 3,
      potBeforeBet: 20,
      facingBetAmount: 20,
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', amount: 20, thinkTime: 0 },
        freerollLock.hero,
        freerollLock.gs,
        variantInfo('nlh')
      )
    ).toBeNull();

    // Strong equity / nut draw on BOTH boards in PLO5 facing pot bet -> untouched!
    const bothStrong = makeBombPotState({
      variant: 'plo5',
      bombPot: true,
      heroCards: 'As Ks Qd Jd Tc',
      board1: '9s 4s 2c', // nut spade flush draw
      board2: 'Ad Kd 3h', // top two pair + nut diamond backup
      numOpponents: 3,
      potBeforeBet: 24,
      facingBetAmount: 24,
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', amount: 24, thinkTime: 0 },
        bothStrong.hero,
        bothStrong.gs,
        viPlo5
      )
    ).toBeNull();

    // Heads-up single-board spot -> untouched!
    const huSingle = makeBombPotState({
      variant: 'nlh',
      bombPot: true,
      heroCards: 'Kh Jc',
      board1: 'Kd 8s 3c',
      numOpponents: 1,
      potBeforeBet: 12,
      facingBetAmount: 8,
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', amount: 8, thinkTime: 0 },
        huSingle.hero,
        huSingle.gs,
        variantInfo('nlh')
      )
    ).toBeNull();
  });

  it('checked to (toCall === 0) in 3+ way Bomb Pot: checks pure unsupported air instead of spewing into uncapped field', () => {
    const airMultiway = makeBombPotState({
      variant: 'plo5',
      bombPot: true,
      heroCards: '2c 4d 7h 9s Jc',
      board1: 'As Ks Qs',
      board2: 'Ad Kd Th',
      numOpponents: 4,
      potBeforeBet: 24,
      facingBetAmount: 0,
    });
    const viPlo5 = variantInfo('plo5');
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'bet', amount: 16, thinkTime: 0 },
        airMultiway.hero,
        airMultiway.gs,
        viPlo5
      )
    ).toEqual({ action: 'check', thinkTime: 0 });

    // Board-leading value (top set) checked to in 5-way Bomb Pot is NEVER forced to check
    const setMultiway = makeBombPotState({
      variant: 'plo4',
      bombPot: true,
      heroCards: 'Ah Ad Kc 5s',
      board1: 'As 9d 4c',
      numOpponents: 4,
      potBeforeBet: 24,
      facingBetAmount: 0,
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'bet', amount: 16, thinkTime: 0 },
        setMultiway.hero,
        setMultiway.gs,
        variantInfo('plo4')
      )
    ).toBeNull();
  });
});

describe('3. Position- and structure-aware voluntary VPIP-floor early cushion', () => {
  const TABLE_ON: HorseDecideOpts = { ...PRODUCTION_28372C9A, vpipFloorLimpOnly: true };
  const POOL_ON: HorseDecideOpts = { ...PRODUCTION_28372C9A, lightningVpipFloorLimpOnly: true };
  const FOLD: HorseDecision = { action: 'fold', thinkTime: 0 };

  it('detects structurally self-dead Omaha trash (quads-in-hand or 4-of-one-suit) and never flags 2-card NLH or normal PLO hands', () => {
    expect(isStructurallyDeadOmahaHand(parseCards('7c 7d 7h 7s 2c'))).toBe(true); // quads in hand
    expect(isStructurallyDeadOmahaHand(parseCards('2c 5c 8c Tc 3d'))).toBe(true); // 4 of one suit
    expect(isStructurallyDeadOmahaHand(parseCards('9h 9d 9s 9c'))).toBe(true); // PLO4 quads in hand
    expect(isStructurallyDeadOmahaHand(parseCards('2s 6s 9s Qs'))).toBe(true); // PLO4 monotone 4-suit
    expect(isStructurallyDeadOmahaHand(parseCards('Kc 9d 7h 5s 3c'))).toBe(false); // normal weak PLO5
    expect(isStructurallyDeadOmahaHand(parseCards('Ah As Kh Qs Jc'))).toBe(false); // double-suited PLO5
    expect(isStructurallyDeadOmahaHand(parseCards('7c 2d'))).toBe(false); // 2-card NLH
  });

  it('waits on voluntary cushion (handsUntilMustPlay >= 3) in UTG/HJ (>= 3 behind) with dead Omaha trash, and ALWAYS limps near cliff or in late position', () => {
    const deadSuitHand = parseCards('2c 5c 8c Tc 3d');
    const deadQuadHand = parseCards('4c 4d 4h 4s 9c');
    const normalHand = parseCards('Kc 9d 7h 5s 3c');

    // Direct unit checks on vpipVoluntaryEarlyPositionOmahaTrashWait & vpipFloorLimpOnlySelects
    expect(
      vpipVoluntaryEarlyPositionOmahaTrashWait(1, {
        isOmaha: true,
        cards: deadSuitHand,
        playersBehind: 5, // UTG in 6-max
        handsUntilMustPlay: 3,
      })
    ).toBe(true);
    expect(
      vpipFloorLimpOnlySelects(1, 0.25, 2, {
        isOmaha: true,
        cards: deadQuadHand,
        playersBehind: 4, // HJ in 6-max
        handsUntilMustPlay: 3,
      })
    ).toBe(false);

    // Late position (BTN = 2 behind, SB = 1 behind): limps normally even on voluntary cushion
    expect(
      vpipFloorLimpOnlySelects(1, -0.4, 2, {
        isOmaha: true,
        cards: deadSuitHand,
        playersBehind: 2,
        handsUntilMustPlay: 3,
      })
    ).toBe(true);

    // Tight cushion / cliff (handsUntilMustPlay = 2 or 1): ALWAYS limps so 0% eviction holds!
    expect(
      vpipFloorLimpOnlySelects(2, -1.2, 2, {
        isOmaha: true,
        cards: deadSuitHand,
        playersBehind: 5,
        handsUntilMustPlay: 2,
      })
    ).toBe(true);
    expect(
      vpipFloorLimpOnlyStep(
        FOLD,
        { bet: 0, stack: 200 },
        { stage: 'preflop', currentBet: 2, bigBlind: 2, actionHistory: [] },
        () => -1.8,
        'every',
        3,
        {
          isOmaha: true,
          cards: deadQuadHand,
          playersBehind: 5,
          handsUntilMustPlay: 1,
        }
      ).decision.action
    ).toBe('call');

    // End-to-end Classic 30-hand 40%-floor PLO5 table:
    // At 14/30 entered (46.7%, shortfallHands = 1, 2 full entered hands above 12/30 floor -> handsUntilMustPlay = 3):
    //  - UTG with dead 4-suit hand '2c5c8cTc3d' folds and waits!
    //  - BTN with the same dead hand limps!
    //  - UTG with normal weak hand 'Kc9d7h5s3c' limps!
    //  - UTG at cliff 40.0% (12/30 entered, shortfallHands = 3 -> handsUntilMustPlay = 1) with dead 4-suit hand ALWAYS limps!
    const cushionTable = {
      variant: 'plo5' as const,
      floor: 40,
      ownVpip: { hands: 30, vpip: 46.7 },
    };
    const cliffTable = { variant: 'plo5' as const, floor: 40, ownVpip: { hands: 30, vpip: 40 } };

    expect(
      decideAt(SPOTS.utgFirstIn, cushionTable, '2c5c8cTc3d', TABLE_ON, 11).decision.action
    ).toBe('fold');
    expect(
      decideAt(SPOTS.hjFirstIn, cushionTable, '4c4d4h4s9c', TABLE_ON, 11).decision.action
    ).toBe('fold');
    expect(
      decideAt(SPOTS.btnFirstIn, cushionTable, '2c5c8cTc3d', TABLE_ON, 11).decision.action
    ).toBe('call');
    expect(decideAt(SPOTS.utgFirstIn, cushionTable, normalHand, TABLE_ON, 11).decision.action).toBe(
      'call'
    );
    expect(decideAt(SPOTS.utgFirstIn, cliffTable, '2c5c8cTc3d', TABLE_ON, 11).decision.action).toBe(
      'call'
    );

    // End-to-end Lightning 30-hand 25%-floor PLO5 pool:
    // Preempt voluntary cushion (11/30 entered, leavingEntered = true -> handsUntilMustPlay = 3) skips UTG dead quads;
    // Forced shortfall (10/30 entered -> shortfallHands = 1, forced) ALWAYS limps!
    const preemptPool: PoolFloor = {
      floor: 25,
      windowHands: 30,
      own: { hands: 29, vpipHands: 11, leavingEntered: true },
    };
    const forcedPool: PoolFloor = {
      floor: 25,
      windowHands: 30,
      own: { hands: 29, vpipHands: 10 },
    };
    expect(
      decideLightning(SPOTS.utgFirstIn, '4c4d4h4s9c', POOL_ON, 11, preemptPool).decision.action
    ).toBe('fold');
    expect(
      decideLightning(SPOTS.utgFirstIn, '4c4d4h4s9c', POOL_ON, 11, forcedPool).decision.action
    ).toBe('call');
  });
});
