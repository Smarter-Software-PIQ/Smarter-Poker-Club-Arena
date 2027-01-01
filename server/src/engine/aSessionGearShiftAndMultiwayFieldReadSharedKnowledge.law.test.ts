/**
 * LAW: Cross-game live intra-session HUD gear-shift (`tiers.now`) and PLO4/PLO5 cash multiway
 * field conditioning (`HorseOmahaMultiwaySharedField` + `HorseOmahaFacingBetEv`) read shared
 * opponent knowledge without double-counting, hand-count cliffs, identity branching, or baseline
 * regression.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  OMAHA_EV_UNKNOWN_READ,
  omahaFacingBetEvSpot,
  omahaFacingBetEvVerdict,
} from './HorseOmahaFacingBetEv.js';
import {
  OMAHA_MW_SHARED_BEHIND_MAX_SCALE,
  OMAHA_MW_SHARED_BEHIND_MIN_SCALE,
  OMAHA_MW_SHARED_CALLER_MAX_SCALE,
  OMAHA_MW_SHARED_CALLER_MIN_SCALE,
  omahaMultiwayFieldScaleOf,
} from './HorseOmahaMultiwaySharedField.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  hudSessionKeysRecord,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import {
  HUD_PROFILE_VERSION,
  HUD_SESSION_GAP_MS,
  type HudFamily,
} from './opponentHud/OpponentHudProfile.js';
import {
  decisionKnowledgeTiers,
  decisionOpponentKnowledge,
} from './opponentKnowledge/decisionOpponentKnowledge.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));

const LIVE = replayProfiles('cash').find((p) => p.live)!;
const AT_MS = 1_800_000_000_000;
const HERO_ID = '50000000-0000-4000-8000-000000000901';
const BETTOR_ID = '50000000-0000-4000-8000-000000000902';
const CALLER_ID = '50000000-0000-4000-8000-000000000903';
const BEHIND_ID = '50000000-0000-4000-8000-000000000904';

const LIVE_OPTS: HorseDecideOpts = {
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaMultiwayRiverBetPriorIsPeopleMeasured: true,
  omahaOpponentLifetimeHud: true,
  omahaBigBetIsPotShare: true,
  omahaCardImpact: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaRiverMediumBetStrongHandCalls: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  telemetry: false,
};

function makeSeat(
  seat: number,
  userId: string,
  stack: number,
  bet: number,
  holeCards: Card[] = [],
  opts?: { isHorse?: boolean; isAllIn?: boolean; isFolded?: boolean }
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `player-${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: holeCards,
    is_folded: opts?.isFolded ?? false,
    is_all_in: opts?.isAllIn ?? false,
    is_sitting_out: false,
    is_horse: opts?.isHorse ?? true,
  } as unknown as SeatPlayer;
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('LAW 1: Cross-game live intra-session HUD gear-shift (`tiers.now`) across NLH, PLO4, and PLO5', () => {
  it('hudSessionKeysRecord sums live session keys within HUD_SESSION_GAP_MS and expires cleanly past the gap', () => {
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'nlh',
      pri: {},
      opp: {
        [CALLER_ID]: {
          hands: 300,
          eff: { 'pf.vpip': [300, 90], 'f.rBet.s': [40, 10], 't.rBet.s': [20, 6] },
          rc: {},
          ss: {
            at: AT_MS - 120_000,
            m: 10,
            sW: 8,
            sSw: 4,
            n: 10,
            f: 4,
            st: {
              'pf.vpip': [28, 24],
              'f.rBet.s': [8, 6],
              't.rBet.s': [4, 3],
            },
          },
        },
      },
    });

    expect(hudSessionKeysRecord(CALLER_ID, 'nlh', ['pf.vpip'], AT_MS)).toEqual({
      session: [28, 24],
      live: true,
    });
    expect(
      hudSessionKeysRecord(CALLER_ID, 'nlh', ['f.rBet.s', 't.rBet.s', 'r.rBet.s'], AT_MS)
    ).toEqual({
      session: [12, 9],
      live: true,
    });
    // Expired session (> 1h gap): live === false, zero session counts
    expect(
      hudSessionKeysRecord(CALLER_ID, 'nlh', ['pf.vpip'], AT_MS + HUD_SESSION_GAP_MS + 1)
    ).toEqual({
      session: [0, 0],
      live: false,
    });
    // Future ss.at (> 60s ahead of atMs): rejected cleanly
    expect(hudSessionKeysRecord(CALLER_ID, 'nlh', ['pf.vpip'], AT_MS - 300_000)).toEqual({
      session: [0, 0],
      live: false,
    });
    // Wrong family or unknown opponent: null
    expect(hudSessionKeysRecord(CALLER_ID, 'plo4', ['pf.vpip'], AT_MS)).toBeNull();
    expect(hudSessionKeysRecord(BEHIND_ID, 'nlh', ['pf.vpip'], AT_MS)).toBeNull();
  });

  it('populates `tiers.now` and subtracts current session out of `lifetime` (zero double-counting) for vpip, preflopRaise, threeBet, raiseVsSmallBet, and betWhenCheckedTo across nlh, plo4, and plo5', () => {
    const cases: Array<{
      family: HudFamily;
      statPrefix: string;
      priorVpip: number;
    }> = [
      { family: 'nlh', statPrefix: 'holdem.cash', priorVpip: 0.24 },
      { family: 'nlh', statPrefix: 'holdem.tournament', priorVpip: 0.26 },
      { family: 'plo4', statPrefix: 'omaha.cash', priorVpip: 0.36 },
      { family: 'plo5', statPrefix: 'omaha.cash', priorVpip: 0.38 },
    ];

    for (const { family, statPrefix, priorVpip } of cases) {
      // Preflop exact `xc` + context `lc` + blended `eff` + live session `ss.st`:
      // Prior history (before today's session): 300 hands at tight 16% VPIP (48/300), 8% PFR (24/300),
      // 3% 3-bet (6/200), 10% raiseVsSmallBet (5/50), 20% betWhenCheckedTo (40/200).
      // Live session (30 hands): 90% VPIP (27/30), 70% PFR (21/30), 55% 3-bet (11/20),
      // 60% raiseVsSmallBet (6/10), 80% betWhenCheckedTo (24/30).
      installDecisionHud({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family,
        pri: {},
        opp: {
          [CALLER_ID]: {
            hands: 330,
            eff: {
              'pf.vpip': [330, 75],
              'pf.pfr': [330, 45],
              'pf.3bet': [220, 17],
              'f.rBet.s': [40, 8],
              't.rBet.s': [20, 3],
              'f.stab.hu': [130, 44],
              'f.lead.hu': [100, 20],
            },
            lc: {
              'f.stab.hu': [130, 44],
              'f.lead.hu': [100, 20],
            },
            xc: {
              'pf.vpip.sh.opps': 330,
              'pf.vpip.sh.hits': 75,
              'pf.pfr.sh.opps': 330,
              'pf.pfr.sh.hits': 45,
              'pf.3bet.sh.opps': 220,
              'pf.3bet.sh.hits': 17,
            },
            rc: {},
            ss: {
              at: AT_MS - 30_000,
              m: 12,
              sW: 10,
              sSw: 5,
              n: 12,
              f: 5,
              st: {
                'pf.vpip': [30, 27],
                'pf.pfr': [30, 21],
                'pf.3bet': [20, 11],
                'f.rBet.s': [7, 4],
                't.rBet.s': [3, 2],
                'f.stab.hu': [20, 16],
                'f.lead.hu': [10, 8],
              },
            },
          },
        },
      });

      const vpipTiers = decisionKnowledgeTiers(CALLER_ID, 'vpip', AT_MS);
      expect(vpipTiers.layer).toBe('raw');
      expect(vpipTiers.tiers.now).toEqual([30, 27]);
      expect(vpipTiers.tiers.lifetime).toEqual([300, 48]);
      // Stationary pre-session history (48/300 == 16% in both life and eff-minus-session): no spurious `recent` double-count
      expect(vpipTiers.tiers.recent).toBeUndefined();

      const pfrTiers = decisionKnowledgeTiers(CALLER_ID, 'preflopRaise', AT_MS);
      expect(pfrTiers.tiers.now).toEqual([30, 21]);
      expect(pfrTiers.tiers.lifetime).toEqual([300, 24]);

      const threeBetTiers = decisionKnowledgeTiers(CALLER_ID, 'threeBet', AT_MS);
      expect(threeBetTiers.tiers.now).toEqual([20, 11]);
      expect(threeBetTiers.tiers.lifetime).toEqual([200, 6]);

      const rvsTiers = decisionKnowledgeTiers(CALLER_ID, 'raiseVsSmallBet', AT_MS);
      expect(rvsTiers.layer).toBe('blended');
      expect(rvsTiers.tiers.now).toEqual([10, 6]);
      expect(rvsTiers.tiers.lifetime).toEqual([50, 5]);

      const betCkTiers = decisionKnowledgeTiers(CALLER_ID, 'betWhenCheckedTo', AT_MS);
      expect(betCkTiers.layer).toBe('raw');
      expect(betCkTiers.tiers.now).toEqual([30, 24]);
      expect(betCkTiers.tiers.lifetime).toEqual([200, 40]);

      // Full `decisionOpponentKnowledge` chain flags live regime switch (`switching: true`) and pulls `p` sharply toward today's session
      const liveVpip = decisionOpponentKnowledge(CALLER_ID, `${statPrefix}.vpip`, {
        prior: priorVpip,
        atMs: AT_MS,
      })!;
      const expiredVpip = decisionOpponentKnowledge(CALLER_ID, `${statPrefix}.vpip`, {
        prior: priorVpip,
        atMs: AT_MS + HUD_SESSION_GAP_MS + 60_000,
      })!;
      expect(liveVpip.held.now).toBe(30);
      expect(liveVpip.held.lifetime).toBe(300);
      expect(liveVpip.held.now + liveVpip.held.lifetime).toBe(330);
      expect(liveVpip.switching).toBe(true);
      expect(liveVpip.p).toBeGreaterThan(expiredVpip.p + 0.15);
      expect(expiredVpip.held.now).toBe(0);
      expect(expiredVpip.held.lifetime).toBe(330);
    }
  });
});

describe('LAW 2: Per-opponent shared-memory multiway field conditioning in PLO4/PLO5 cash', () => {
  function buildMultiwayRiverSpot(opts?: {
    variant?: 'plo4' | 'plo5' | 'plo6';
    gameMode?: 'cash' | 'tournament';
    hasCaller?: boolean;
    hasBehind?: boolean;
  }) {
    const variant = opts?.variant ?? 'plo5';
    const hasCaller = opts?.hasCaller ?? true;
    const hasBehind = opts?.hasBehind ?? false;
    const heroCards =
      variant === 'plo4'
        ? cards('AsJs8d7c')
        : variant === 'plo6'
          ? cards('Kh9s2cJsTd4d')
          : cards('Kh9s2cJsTd');
    const hero = makeSeat(4, HERO_ID, 400, 0, heroCards);
    const bettor = makeSeat(1, BETTOR_ID, 400, 50, [], { isHorse: false });
    const caller = makeSeat(2, CALLER_ID, 400, hasCaller ? 50 : 0, [], {
      isFolded: !hasCaller,
    });
    const behind = makeSeat(5, BEHIND_ID, 400, 0, [], {
      isFolded: !hasBehind,
    });
    const pot = 100 + 50 + (hasCaller ? 50 : 0);
    const gs = {
      stateSchemaVersion: 1,
      gameVariant: variant,
      gameMode: opts?.gameMode ?? 'cash',
      format: opts?.gameMode ?? 'cash',
      stage: 'river',
      bigBlind: opts?.gameMode === 'tournament' ? 100 : 2,
      smallBlind: opts?.gameMode === 'tournament' ? 50 : 1,
      dealerSeat: 5,
      pot,
      toCall: 50,
      currentBet: 50,
      minRaiseTo: 100,
      maxRaiseTo: 300,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: cards('8sQc2s3s7h'),
      players: [bettor, caller, hero, behind],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 30_000 },
        { seat: 2, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 29_000 },
        { seat: 4, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 28_000 },
        { seat: 5, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 27_000 },
        { seat: 1, stage: 'river', action: 'bet', amount: 50, timestamp: AT_MS - 2_000 },
        ...(hasCaller
          ? [{ seat: 2, stage: 'river', action: 'call', amount: 50, timestamp: AT_MS - 1_000 }]
          : [{ seat: 2, stage: 'river', action: 'fold', amount: 0, timestamp: AT_MS - 1_000 }]),
      ],
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  }

  it('returns null (omitting multiwayFieldScale) with no HUD packet, at population baseline, in tournaments, and in PLO6', () => {
    clearDecisionHud();
    const cashMw = buildMultiwayRiverSpot({ hasCaller: true, hasBehind: true });
    const baseSpot = omahaFacingBetEvSpot(cashMw.hero, cashMw.gs)!;
    expect(baseSpot.multiwayFieldScale).toBeUndefined();

    // Baseline 38% VPIP / 45% foldToBet packet -> neutral, omitted
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [CALLER_ID]: {
          hands: 400,
          eff: { 'pf.vpip': [400, 152], 'f.fb.sm.mw': [200, 90] },
          lc: { 'f.fb.sm.mw': [200, 90] },
          rc: {},
        },
        [BEHIND_ID]: {
          hands: 400,
          eff: { 'pf.vpip': [400, 152], 'f.fb.sm.mw': [200, 90] },
          lc: { 'f.fb.sm.mw': [200, 90] },
          rc: {},
        },
      },
    });
    const neutralSpot = omahaFacingBetEvSpot(cashMw.hero, cashMw.gs)!;
    expect(neutralSpot).toEqual(baseSpot);

    // Extreme loose packet in tournament or PLO6 -> strictly omitted
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [CALLER_ID]: {
          hands: 400,
          eff: { 'pf.vpip': [400, 340], 'f.fb.sm.mw': [200, 30] },
          lc: { 'f.fb.sm.mw': [200, 30] },
          rc: {},
        },
      },
    });
    const tourneyMw = buildMultiwayRiverSpot({
      gameMode: 'tournament',
      hasCaller: true,
      hasBehind: false,
    });
    // Even if tournament scope isn't enabled (null) or if checked via helper, no tournament spot carries multiwayFieldScale
    expect(omahaFacingBetEvSpot(tourneyMw.hero, tourneyMw.gs)?.multiwayFieldScale).toBeUndefined();

    const plo6Mw = buildMultiwayRiverSpot({ variant: 'plo6', hasCaller: true, hasBehind: false });
    const plo6Spot = omahaFacingBetEvSpot(plo6Mw.hero, plo6Mw.gs, { plo6Priced: true })!;
    expect(plo6Spot.multiwayFieldScale).toBeUndefined();
  });

  it('widens overcaller range up to <= 1.45x for a loose/sticky overcaller and narrows down to >= 0.72x for a tight/selective overcaller, moving verdict.field and EV bidirectionally', () => {
    const { hero, gs } = buildMultiwayRiverSpot({ hasCaller: true, hasBehind: false });

    clearDecisionHud();
    const unmeasuredSpot = omahaFacingBetEvSpot(hero, gs)!;
    const unmeasuredVerdict = omahaFacingBetEvVerdict(
      unmeasuredSpot,
      hero.cards,
      gs.communityCards,
      [],
      OMAHA_EV_UNKNOWN_READ
    )!;

    // Loose/sticky overcaller (82% VPIP, 18% foldToBet)
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [CALLER_ID]: {
          hands: 300,
          eff: { 'pf.vpip': [300, 246], 'f.fb.sm.mw': [200, 36] },
          lc: { 'f.fb.sm.mw': [200, 36] },
          rc: {},
        },
      },
    });
    const looseSpot = omahaFacingBetEvSpot(hero, gs)!;
    expect(looseSpot.multiwayFieldScale).toBeDefined();
    expect(looseSpot.multiwayFieldScale!.callerScale).toBeGreaterThan(1.25);
    expect(looseSpot.multiwayFieldScale!.callerScale).toBeLessThanOrEqual(
      OMAHA_MW_SHARED_CALLER_MAX_SCALE
    );
    const looseVerdict = omahaFacingBetEvVerdict(
      looseSpot,
      hero.cards,
      gs.communityCards,
      [],
      OMAHA_EV_UNKNOWN_READ
    )!;

    // Tight/selective overcaller (16% VPIP, 72% foldToBet)
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [CALLER_ID]: {
          hands: 300,
          eff: { 'pf.vpip': [300, 48], 'f.fb.sm.mw': [200, 144] },
          lc: { 'f.fb.sm.mw': [200, 144] },
          rc: {},
        },
      },
    });
    const tightSpot = omahaFacingBetEvSpot(hero, gs)!;
    expect(tightSpot.multiwayFieldScale).toBeDefined();
    expect(tightSpot.multiwayFieldScale!.callerScale).toBeLessThan(0.82);
    expect(tightSpot.multiwayFieldScale!.callerScale).toBeGreaterThanOrEqual(
      OMAHA_MW_SHARED_CALLER_MIN_SCALE
    );
    const tightVerdict = omahaFacingBetEvVerdict(
      tightSpot,
      hero.cards,
      gs.communityCards,
      [],
      OMAHA_EV_UNKNOWN_READ
    )!;

    expect(looseVerdict.field).toBeGreaterThan(unmeasuredVerdict.field);
    expect(unmeasuredVerdict.field).toBeGreaterThan(tightVerdict.field);
    expect(looseVerdict.ev).toBeGreaterThan(unmeasuredVerdict.ev);
    expect(unmeasuredVerdict.ev).toBeGreaterThan(tightVerdict.ev);
  });

  it('scales behindContinue up (<= 1.40x) for loose overcallers behind and down (>= 0.70x) for tight folders behind', () => {
    const { hero, gs } = buildMultiwayRiverSpot({ hasCaller: false, hasBehind: true });

    clearDecisionHud();
    const baseSpot = omahaFacingBetEvSpot(hero, gs)!;
    const baseVerdict = omahaFacingBetEvVerdict(
      baseSpot,
      hero.cards,
      gs.communityCards,
      [],
      OMAHA_EV_UNKNOWN_READ
    )!;

    // Loose/sticky player still to act behind -> continues more often -> lower multiway field survival
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [BEHIND_ID]: {
          hands: 300,
          eff: { 'pf.vpip': [300, 250], 'f.fb.sm.mw': [200, 32] },
          lc: { 'f.fb.sm.mw': [200, 32] },
          rc: {},
        },
      },
    });
    const looseBehindSpot = omahaFacingBetEvSpot(hero, gs)!;
    expect(looseBehindSpot.multiwayFieldScale!.behindScale).toBeGreaterThan(1.2);
    expect(looseBehindSpot.multiwayFieldScale!.behindScale).toBeLessThanOrEqual(
      OMAHA_MW_SHARED_BEHIND_MAX_SCALE
    );
    const looseBehindVerdict = omahaFacingBetEvVerdict(
      looseBehindSpot,
      hero.cards,
      gs.communityCards,
      [],
      OMAHA_EV_UNKNOWN_READ
    )!;

    // Tight folder behind -> folds out of the way more often -> higher multiway field survival
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [BEHIND_ID]: {
          hands: 300,
          eff: { 'pf.vpip': [300, 42], 'f.fb.sm.mw': [200, 152] },
          lc: { 'f.fb.sm.mw': [200, 152] },
          rc: {},
        },
      },
    });
    const tightBehindSpot = omahaFacingBetEvSpot(hero, gs)!;
    expect(tightBehindSpot.multiwayFieldScale!.behindScale).toBeLessThan(0.8);
    expect(tightBehindSpot.multiwayFieldScale!.behindScale).toBeGreaterThanOrEqual(
      OMAHA_MW_SHARED_BEHIND_MIN_SCALE
    );
    const tightBehindVerdict = omahaFacingBetEvVerdict(
      tightBehindSpot,
      hero.cards,
      gs.communityCards,
      [],
      OMAHA_EV_UNKNOWN_READ
    )!;

    expect(tightBehindVerdict.field).toBeGreaterThan(baseVerdict.field);
    expect(baseVerdict.field).toBeGreaterThan(looseBehindVerdict.field);
  });

  it('composes real-time session gear-shift (`tiers.now`) into multiway field conditioning and passes full HorseLogic.decide receipt validation', () => {
    // Lifetime tight player (18% VPIP over 300 prior hands) who tilted in the current session to 90% VPIP (45/50)
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [CALLER_ID]: {
          hands: 350,
          eff: { 'pf.vpip': [350, 99] },
          rc: {},
          ss: {
            at: AT_MS - 15_000,
            m: 15,
            sW: 12,
            sSw: 2,
            n: 15,
            f: 2,
            st: {
              'pf.vpip': [50, 45],
              'f.fb.sm.mw': [15, 2],
            },
          },
          lc: {
            'f.fb.sm.mw': [115, 67],
          },
        },
      },
    });

    const liveScale = omahaMultiwayFieldScaleOf({
      callerUserIds: [CALLER_ID],
      totalCallers: 1,
      behindUserIds: [],
      totalBehind: 0,
      atMs: AT_MS,
    })!;
    const expiredScale = omahaMultiwayFieldScaleOf({
      callerUserIds: [CALLER_ID],
      totalCallers: 1,
      behindUserIds: [],
      totalBehind: 0,
      atMs: AT_MS + HUD_SESSION_GAP_MS + 60_000,
    })!;
    expect(liveScale.callerScale).toBeGreaterThan(1.08);
    expect(expiredScale.callerScale).toBeLessThan(0.95);

    const { hero, gs } = buildMultiwayRiverSpot({ hasCaller: true, hasBehind: false });
    for (const seed of [1, 7, 42]) {
      HorseMind.reset();
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, LIVE_OPTS);
      expect(
        horseDecisionReceiptRefusal(structuredClone(d), 'plo5', {
          player: hero,
          gameState: gs,
        })
      ).toBeNull();
    }
  });

  it('is strictly identity-blind and imports neither opponentHud/* nor HorseMind.*', () => {
    const src = readFileSync(join(__dirname, 'HorseOmahaMultiwaySharedField.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"][^'"]*opponentHud\//);
    expect(src).not.toMatch(/\bHorseMind\b/);
    expect(src).not.toMatch(/fastRandom|Math\.random|Date\.now/);
    expect(src).not.toMatch(/is_?horse|isHuman|human|person|username|\bbot\b/i);

    const idA = '50000000-0000-4000-8000-000000000911';
    const idB = '50000000-0000-4000-8000-000000000912';
    const installFor = (id: string) =>
      installDecisionHud({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: 'plo4',
        pri: {},
        opp: {
          [id]: {
            hands: 250,
            eff: { 'pf.vpip': [250, 195] },
            rc: {},
          },
        },
      });
    installFor(idA);
    const scaleA = omahaMultiwayFieldScaleOf({
      callerUserIds: [idA],
      totalCallers: 1,
      behindUserIds: [],
      totalBehind: 0,
      atMs: AT_MS,
    });
    installFor(idB);
    const scaleB = omahaMultiwayFieldScaleOf({
      callerUserIds: [idB],
      totalCallers: 1,
      behindUserIds: [],
      totalBehind: 0,
      atMs: AT_MS,
    });
    expect(scaleA).toEqual(scaleB);
  });
});
