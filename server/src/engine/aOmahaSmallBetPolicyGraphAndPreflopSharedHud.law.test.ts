/**
 * LAW: OMAHA SMALL-BET FILTER POLICY-GRAPH ADMISSION & HAND-1 PREFLOP SHARED-MEMORY ADAPTATION (2026-12-31)
 *
 * Root-cause record:
 *   docs/horse-root-causes.d/omaha-small-bet-policy-graph-and-hand1-preflop-shared-hud.md
 * Registry:
 *   docs/laws.d/server-src-engine-aOmahaSmallBetPolicyGraphAndPreflopSharedHud.md
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaSharedLimperIsoWidenOf,
  omahaSharedPreflopOpenerProfile,
} from './HorseOmahaSharedAggressorWidth.js';
import { omahaSmallBetFilterAdmitsCheck } from './HorseOmahaSmallBetRaiseCounter.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION, type HudFamily } from './opponentHud/OpponentHudProfile.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  RECORD_STAT_NAMES,
  type OpponentRecordPacket,
  type OpponentRecordRead,
  type RecordStatRead,
} from './opponentRecord/OpponentRecordRead.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function cards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const AT_MS = 1_800_000_000_000;
const HERO_ID = '61000000-0000-4000-8000-000000000101';
const OPP_PASSIVE = '61000000-0000-4000-8000-000000000202';
const OPP_MANIAC = '61000000-0000-4000-8000-000000000303';
const OPP_ALT_ID = '61000000-0000-4000-8000-000000000404';

function installCashHud(
  userId: string,
  family: HudFamily,
  hands: number,
  life: Record<string, [number, number]>
): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    family,
    pv: HUD_PROFILE_VERSION,
    pri: {},
    opp: {
      [userId]: {
        hands,
        eff: Object.fromEntries(Object.entries(life).map(([k, [n, hit]]) => [k, [n, hit]])),
        rc: {},
      },
    },
  });
}

function installSharedRecord(
  userId: string,
  family: HudFamily,
  mode: 'cash' | 'tournament',
  hands: number,
  counts: { vpipHits: number; pfrHits: number }
): void {
  const mkStat = (hits: number, opps: number): RecordStatRead => {
    const mean = opps > 0 ? hits / opps : 0.3;
    const sd = Math.sqrt((mean * (1 - mean)) / Math.max(1, opps + 6));
    return {
      mean,
      sd,
      post: [hits, opps],
      fast: [0, 0],
      n: [opps, 0, 0],
    };
  };
  const read = Object.fromEntries(
    RECORD_STAT_NAMES.map((s) => {
      if (s === 'vpip') return [s, mkStat(counts.vpipHits, hands)];
      if (s === 'pfr' || s === 'rfi') return [s, mkStat(counts.pfrHits, hands)];
      return [s, mkStat(0, 0)];
    })
  ) as OpponentRecordRead;
  const pkt: OpponentRecordPacket = {
    v: 1,
    ctx: { family, mode, size: 'short', speed: 'table' },
    constants: 'test-v1',
    opponents: { [userId]: read },
  };
  installDecisionRecord(pkt);
}

function installCashSharedRead(
  userId: string,
  family: HudFamily,
  hands: number,
  life: Record<string, [number, number]>
): void {
  if (family === 'plo6') {
    const vpip = life['pf.vpip'] ?? [hands, 0];
    const pfr = life['pf.pfr'] ?? [hands, 0];
    installSharedRecord(userId, 'plo6', 'cash', vpip[0], {
      vpipHits: vpip[1],
      pfrHits: pfr[1],
    });
    return;
  }
  installCashHud(userId, family, hands, life);
}

afterEach(() => {
  clearDecisionHud();
  clearDecisionRecord();
});

describe('LAW 1: omahaSmallBetPostflopFilter bet -> check is admitted by responseValidation policyGraph across PLO4/5/6 and refuses invalid spots', () => {
  function buildFlopCheckState(variant: 'plo4' | 'plo5' | 'plo6', holeSpec: string) {
    const hero: SeatPlayer = {
      seat: 6,
      user_id: HERO_ID,
      username: 'HeroHorse',
      stack: 27.5,
      bet: 0,
      totalInvested: 2.25,
      cards: cards(holeSpec),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const villain: SeatPlayer = {
      seat: 1,
      user_id: OPP_MANIAC,
      username: 'SmallBetRaiser',
      stack: 31.0,
      bet: 0,
      totalInvested: 2.25,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const gs: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      gameMode: 'cash',
      gameVariant: variant,
      bettingStructure: 'pot_limit',
      stage: 'flop',
      pot: 4.5,
      currentBet: 0,
      toCall: 0,
      minRaise: 0.25,
      minRaiseTo: 0.25,
      maxRaiseTo: 4.5,
      smallBlind: 0.1,
      bigBlind: 0.25,
      dealerSeat: 6,
      communityCards: cards('Js 7d 2c'),
      players: [villain, hero],
      dealtSeatIds: [1, 6],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          userId: HERO_ID,
          seat: 6,
          action: 'raise',
          amount: 0.75,
          stage: 'preflop',
          timestamp: AT_MS - 4000,
        },
        {
          userId: OPP_MANIAC,
          seat: 1,
          action: 'raise',
          amount: 2.25,
          stage: 'preflop',
          timestamp: AT_MS - 3000,
        },
        {
          userId: HERO_ID,
          seat: 6,
          action: 'call',
          amount: 1.5,
          stage: 'preflop',
          timestamp: AT_MS - 2000,
        },
        {
          userId: OPP_MANIAC,
          seat: 1,
          action: 'check',
          amount: 0,
          stage: 'flop',
          timestamp: AT_MS - 1000,
        },
      ],
    };
    return { hero, villain, gs };
  }

  function makeBetToCheckReceipt(beforeAmount: number): HorseDecision {
    const order = [
      'reference',
      'reference_legality',
      'variant_policy',
      'tournament_utility',
      'tournament_continuation',
      'variant_utility_guard',
      'joint_policy',
      'corrective_policy',
      'wager_rules',
      'timing',
    ] as const;
    const transitions = order.map((node, idx) => {
      if (idx === 0) {
        return {
          node,
          before: null,
          after: { action: 'bet' as const, amount: beforeAmount },
          changed: false,
          elapsedMs: 1,
        };
      }
      if (node === 'wager_rules') {
        return {
          node,
          before: { action: 'bet' as const, amount: beforeAmount },
          after: { action: 'check' as const, amount: null },
          changed: true,
          elapsedMs: 0.5,
        };
      }
      if (node === 'timing') {
        return {
          node,
          before: { action: 'check' as const, amount: null },
          after: { action: 'check' as const, amount: null },
          changed: false,
          elapsedMs: 0.02,
        };
      }
      return {
        node,
        before: { action: 'bet' as const, amount: beforeAmount },
        after: { action: 'bet' as const, amount: beforeAmount },
        changed: false,
        elapsedMs: 0.1,
      };
    });
    return {
      action: 'check',
      thinkTime: 250,
      policyGraph: {
        version: 'horse-policy-order-v3',
        transitions,
        finalAction: { action: 'check', amount: null },
      },
    };
  }

  it('admits wager_rules bet -> check across PLO4, PLO5, and PLO6 (cash and tournament) on vulnerable small-bet hands (#64004747, #64005800, #64006223, #64006845)', () => {
    const specs: ReadonlyArray<readonly ['plo4' | 'plo5' | 'plo6', string]> = [
      ['plo4', 'Ah Kd 7c 4s'],
      ['plo5', 'Ah Kd 7c 4s 3h'],
      ['plo6', 'Ah Kd 7c 4s 3h 9d'],
    ];
    for (const [variant, hole] of specs) {
      const { hero, gs } = buildFlopCheckState(variant, hole);
      // 1.41 into 4.50 pot = 0.313 <= 0.45 small bet, pair of 7s without nut draw
      expect(omahaSmallBetFilterAdmitsCheck(hero, gs, 1.41)).toBe(true);
      const receipt = makeBetToCheckReceipt(1.41);
      expect(
        horseDecisionReceiptRefusal(receipt, variant, { player: hero, gameState: gs })
      ).toBeNull();

      // Tournament mode parity (PLO4, PLO5, PLO6 tournaments)
      const tourneyGs: HorseGameStateV2 = {
        ...gs,
        gameMode: 'tournament',
        tournament: { stage: 'early', playersRemaining: 24, paidPlaces: 5 } as never,
      };
      expect(omahaSmallBetFilterAdmitsCheck(hero, tourneyGs, 1.41)).toBe(true);
      expect(
        horseDecisionReceiptRefusal(receipt, variant, { player: hero, gameState: tourneyGs })
      ).toBeNull();
    }
  });

  it('continues to refuse illegal or out-of-scope wager_rules bet -> check transitions (large bet > 0.45 pot, top set, Bomb Pot, double-board, Hi-Lo)', () => {
    // 1. Large bet (3.60 / 4.50 = 0.80 > 0.45) cannot be checked by small-bet filter
    const { hero, gs } = buildFlopCheckState('plo4', 'Ah Kd 7c 4s');
    expect(omahaSmallBetFilterAdmitsCheck(hero, gs, 3.6)).toBe(false);
    expect(
      horseDecisionReceiptRefusal(makeBetToCheckReceipt(3.6), 'plo4', {
        player: hero,
        gameState: gs,
      })
    ).toBe('policy_graph');

    // 2. Strong top set (cat === 4: Js Jd 9c 4h on Js 7d 2c) upsizes rather than checking; bet -> check refused
    const setSpot = buildFlopCheckState('plo4', 'Jh Jc 9d 4s');
    expect(omahaSmallBetFilterAdmitsCheck(setSpot.hero, setSpot.gs, 1.41)).toBe(false);
    expect(
      horseDecisionReceiptRefusal(makeBetToCheckReceipt(1.41), 'plo4', {
        player: setSpot.hero,
        gameState: setSpot.gs,
      })
    ).toBe('policy_graph');

    // 3. Bomb Pot, multi-board, and Hi-Lo are strictly out of scope
    expect(omahaSmallBetFilterAdmitsCheck(hero, { ...gs, bombPot: true }, 1.41)).toBe(false);
    expect(
      omahaSmallBetFilterAdmitsCheck(
        hero,
        { ...gs, boardCount: 2, communityCards2: cards('Qh Td 4c') },
        1.41
      )
    ).toBe(false);
    expect(
      omahaSmallBetFilterAdmitsCheck(
        hero,
        { ...gs, variantRules: { splitLow8OrBetter: true } as never },
        1.41
      )
    ).toBe(false);
  });
});

describe('LAW 2: Hand-1 shared-memory preflop open-defense & limp-isolation differentiate a 66/6 passive limper from an 82/62 maniac across PLO4, PLO5, and PLO6 (cash & tournament)', () => {
  function buildPreflopFacingOpen(
    variant: 'plo4' | 'plo5' | 'plo6',
    holeSpec: string,
    raiserId: string,
    mode: 'cash' | 'tournament' = 'cash'
  ) {
    const hero: SeatPlayer = {
      seat: 6,
      user_id: HERO_ID,
      username: 'HeroHorse',
      stack: 99,
      bet: 1,
      totalInvested: 1,
      cards: cards(holeSpec),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const opener: SeatPlayer = {
      seat: 2,
      user_id: raiserId,
      username: 'Opener',
      stack: 96.5,
      bet: 3.5,
      totalInvested: 3.5,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const sb: SeatPlayer = {
      seat: 5,
      user_id: '61000000-0000-4000-8000-000000000505',
      username: 'FoldedSb',
      stack: 99.5,
      bet: 0.5,
      totalInvested: 0.5,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    };
    const players: SeatPlayer[] = [
      opener,
      {
        seat: 3,
        user_id: '61000000-0000-4000-8000-000000000503',
        username: 'FoldedMp',
        stack: 100,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
      },
      {
        seat: 4,
        user_id: '61000000-0000-4000-8000-000000000504',
        username: 'FoldedBtn',
        stack: 100,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
      },
      sb,
      hero,
    ];
    const gs: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      gameMode: mode,
      ...(mode === 'tournament'
        ? { tournament: { stage: 'early', playersRemaining: 36, paidPlaces: 6 } as never }
        : {}),
      gameVariant: variant,
      bettingStructure: 'pot_limit',
      stage: 'preflop',
      pot: 5,
      currentBet: 3.5,
      toCall: 2.5,
      minRaise: 2.5,
      minRaiseTo: 6,
      maxRaiseTo: 11,
      smallBlind: 0.5,
      bigBlind: 1,
      dealerSeat: 4,
      communityCards: [],
      players,
      dealtSeatIds: [2, 3, 4, 5, 6],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        {
          userId: raiserId,
          seat: 2,
          action: 'raise',
          amount: 3.5,
          stage: 'preflop',
          timestamp: AT_MS - 2000,
        },
        {
          userId: '61000000-0000-4000-8000-000000000503',
          seat: 3,
          action: 'fold',
          amount: 0,
          stage: 'preflop',
          timestamp: AT_MS - 1700,
        },
        {
          userId: '61000000-0000-4000-8000-000000000504',
          seat: 4,
          action: 'fold',
          amount: 0,
          stage: 'preflop',
          timestamp: AT_MS - 1400,
        },
        {
          userId: sb.user_id,
          seat: 5,
          action: 'fold',
          amount: 0,
          stage: 'preflop',
          timestamp: AT_MS - 1000,
        },
      ],
    };
    return { hero, opener, gs };
  }

  it('classifies DTown-like 65.7% VPIP / 6.0% PFR as a selective tight opener + loose-passive limper, and woowoo-like 82.2% VPIP / 61.8% PFR as a wide maniac across PLO4, PLO5, and PLO6 (cash & tournament)', () => {
    for (const [family, holeCount] of [
      ['plo4', 4],
      ['plo5', 5],
      ['plo6', 6],
    ] as const) {
      clearDecisionHud();
      clearDecisionRecord();
      installCashSharedRead(OPP_PASSIVE, family, 172, {
        'pf.vpip': [166, 109], // 65.7% VPIP
        'pf.pfr': [166, 10], // 6.0% PFR
      });
      const passiveProfile = omahaSharedPreflopOpenerProfile(OPP_PASSIVE, AT_MS, {
        mode: 'cash',
        holeCount,
        effectiveStackBB: 100,
        bountyActive: false,
      });
      expect(passiveProfile).not.toBeNull();
      expect(passiveProfile?.kind).toBe('tight');
      if (passiveProfile?.kind === 'tight') {
        expect(passiveProfile.callBump).toBeGreaterThanOrEqual(0.03);
        expect(passiveProfile.noBluffThreeBet).toBe(true);
      }
      const passiveIsoWiden = omahaSharedLimperIsoWidenOf(OPP_PASSIVE, AT_MS, {
        mode: 'cash',
        holeCount,
      });
      expect(passiveIsoWiden).toBeGreaterThan(0.02);

      clearDecisionHud();
      clearDecisionRecord();
      installCashSharedRead(OPP_MANIAC, family, 600, {
        'pf.vpip': [600, 493], // 82.2% VPIP
        'pf.pfr': [600, 371], // 61.8% PFR
      });
      const maniacProfile = omahaSharedPreflopOpenerProfile(OPP_MANIAC, AT_MS, {
        mode: 'cash',
        holeCount,
        effectiveStackBB: 100,
        bountyActive: false,
      });
      expect(maniacProfile).not.toBeNull();
      expect(maniacProfile?.kind).toBe('wide');
      expect(omahaSharedLimperIsoWidenOf(OPP_MANIAC, AT_MS, { mode: 'cash', holeCount })).toBe(0);

      // Tournament mode parity across PLO4, PLO5 (explicit PLO5 tournament coverage), and PLO6
      clearDecisionHud();
      clearDecisionRecord();
      installSharedRecord(OPP_PASSIVE, family, 'tournament', 180, {
        vpipHits: 118,
        pfrHits: 10,
      });
      const tourneyTight = omahaSharedPreflopOpenerProfile(OPP_PASSIVE, AT_MS, {
        mode: 'tournament',
        holeCount,
        effectiveStackBB: 40,
        bountyActive: false,
      });
      expect(tourneyTight?.kind).toBe('tight');
      expect(
        omahaSharedLimperIsoWidenOf(OPP_PASSIVE, AT_MS, { mode: 'tournament', holeCount })
      ).toBeGreaterThan(0.02);

      clearDecisionRecord();
      installSharedRecord(OPP_MANIAC, family, 'tournament', 240, {
        vpipHits: 196,
        pfrHits: 148,
      });
      const tourneyWide = omahaSharedPreflopOpenerProfile(OPP_MANIAC, AT_MS, {
        mode: 'tournament',
        holeCount,
        effectiveStackBB: 40,
        bountyActive: false,
      });
      expect(tourneyWide?.kind).toBe('wide');
    }
  });

  it('produces strictly tighter hand-1 HorseLogic.decide open-defense against a 66/6 passive raiser than against an 82/62 maniac, while preserving 100% flag-off parity, identity blindness, and zero RNG drift', () => {
    const candidateHands: readonly string[] = [
      'Kh Qh Tc 9c',
      'Kh Qh 9c 8d',
      'Qh Jh 9c 8d',
      'Jh Th 9c 7d',
      'Kh Jh 9c 7d',
      'Qh Th 8c 7d',
      'Th 9h 8c 6d',
      'Ah 8h 7c 6d',
      'Ah 7h 6c 5d',
      '9h 9d 8h 6c',
      '8h 8d 7h 6c',
      '7h 7d 6h 5c',
      'Kh Th 8c 6d',
      'Qh 9h 8c 6d',
      'Jh 9h 7c 5d',
      'Th 8h 7c 5d',
      'Ah 9d 8c 7s',
      'Kh Qd Jc 8s',
      'Qh Jd Tc 7s',
      'Jh Td 9c 6s',
    ];
    const liveOpts: HorseDecideOpts = {
      omahaOpponentLifetimeHud: true,
      decisionTimeMs: AT_MS,
    };

    let passiveContinues = 0;
    let maniacContinues = 0;

    for (const handSpec of candidateHands) {
      // 1. Flag-off / no-HUD parity check + zero RNG drift
      clearDecisionHud();
      const spotUnread = buildPreflopFacingOpen('plo4', handSpec, OPP_PASSIVE);
      seedFastRandom(424242);
      const baseOff = HorseLogic.decide(
        spotUnread.hero,
        spotUnread.gs,
        'balanced',
        {},
        {
          decisionTimeMs: AT_MS,
        }
      );
      const rngAfterOff = saveFastRandom();

      seedFastRandom(424242);
      const unreadWithFlagOn = HorseLogic.decide(
        spotUnread.hero,
        spotUnread.gs,
        'balanced',
        {},
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS }
      );
      const rngAfterUnreadOn = saveFastRandom();
      expect(unreadWithFlagOn.action).toBe(baseOff.action);
      expect(unreadWithFlagOn.amount).toBe(baseOff.amount);
      expect(rngAfterUnreadOn).toBe(rngAfterOff);
      restoreFastRandom(rngAfterOff);

      // 2. Against 66/6 passive raiser on hand 1 (HorseMind empty!)
      installCashHud(OPP_PASSIVE, 'plo4', 172, {
        'pf.vpip': [166, 109],
        'pf.pfr': [166, 10],
      });
      const spotPassive = buildPreflopFacingOpen('plo4', handSpec, OPP_PASSIVE);
      seedFastRandom(424242);
      const decPassive = HorseLogic.decide(
        spotPassive.hero,
        spotPassive.gs,
        'balanced',
        {},
        liveOpts
      );
      expect(
        horseDecisionReceiptRefusal(decPassive, 'plo4', {
          player: spotPassive.hero,
          gameState: spotPassive.gs,
        })
      ).toBeNull();
      if (decPassive.action !== 'fold') passiveContinues++;

      // Identity blindness: swapping opponent UUID with identical HUD produces identical action & amount
      clearDecisionHud();
      installCashHud(OPP_ALT_ID, 'plo4', 172, {
        'pf.vpip': [166, 109],
        'pf.pfr': [166, 10],
      });
      const spotPassiveAlt = buildPreflopFacingOpen('plo4', handSpec, OPP_ALT_ID);
      seedFastRandom(424242);
      const decPassiveAlt = HorseLogic.decide(
        spotPassiveAlt.hero,
        spotPassiveAlt.gs,
        'balanced',
        {},
        liveOpts
      );
      expect(decPassiveAlt.action).toBe(decPassive.action);
      expect(decPassiveAlt.amount).toBe(decPassive.amount);

      // 3. Against 82/62 maniac opener on hand 1 (HorseMind empty!)
      clearDecisionHud();
      installCashHud(OPP_MANIAC, 'plo4', 600, {
        'pf.vpip': [600, 493],
        'pf.pfr': [600, 371],
      });
      const spotManiac = buildPreflopFacingOpen('plo4', handSpec, OPP_MANIAC);
      seedFastRandom(424242);
      const decManiac = HorseLogic.decide(spotManiac.hero, spotManiac.gs, 'balanced', {}, liveOpts);
      expect(
        horseDecisionReceiptRefusal(decManiac, 'plo4', {
          player: spotManiac.hero,
          gameState: spotManiac.gs,
        })
      ).toBeNull();
      if (decManiac.action !== 'fold') maniacContinues++;
    }

    expect(maniacContinues).toBeGreaterThan(passiveContinues);
  });
});
