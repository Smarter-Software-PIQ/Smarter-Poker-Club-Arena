/**
 * LAW: PLO5 PREFLOP SHARED WIDE 3-BETTOR SCALES DOMINATION AND KEEPS OOP DEFENCE
 * (2026-12-30, PLO-OWNER lead-29).
 *
 * Proves:
 *  1. Hand #63777638 (`6d Qs 9h 8h Td`, cold-facing 4-bet pot, `$568` pot, `toCall=$392`, stack `$988.4`):
 *     against a shared wide 3-bettor (`32.8%` 3-bet `66/201`, `58.3%` PFR `242/415`), scaling
 *     `dominationMargin38` (`0.06 -> 0.015`) and `realization38` (`0.5x`) + shared range widening
 *     makes Hero CALL instead of folding `p.price_fold`, while uncoordinated ragged trash still folds.
 *  2. Hand #63775061 (`or = 1` Hand-1 shared HUD 3-bet defence): when local `HorseMind` has <15 hands
 *     on the 3-bettor (`or = 1`), `decisionOpponentKnowledge` admits `maniacPrice38` from Hand #1 via
 *     the shared HUD packet, widens the sampled band, and defends connected rundowns/pairs (`call`),
 *     while `tier === 'prior'` (no packet) and a regular `7%` 3-bettor (`z3b < 2.0`) change 0 bytes.
 *  3. Hand #63740547 (`8c Ks 8d Kd 2c` `KK88` OOP `p.price_call` facing 4-bet, `$126` pot, `$63` to call):
 *     with `omahaOopReraisedPotStrongRange: true` and no HUD packet, Hero folds OOP; with the shared
 *     wide 3-bettor HUD packet (`z3b >= 2.0`, `p >= 0.16`), `omahaOopReraisedPotStrongRange` stands
 *     aside and keeps the call.
 *  4. Hand #63792904 H5 (`3c Ks 6c As Kd` OOP facing 3-bet, `omahaOopReraisedPotStrongRange: true`):
 *     folds OOP without shared wide 3-bettor knowledge, keeps/calls with it; tournaments stay
 *     strictly untouched even with the same HUD packet installed.
 */
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import { freshExploitCounters, type ExploitCounters } from './HorseOpponentExploit.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile, type OpponentHudProfile } from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] =>
  text
    .trim()
    .split(/\s+/)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!] }));

const HERO_ID = '70000000-0000-4000-8000-000000000001';
const WIDEMAN_ID = '70000000-0000-4000-8000-000000000002';
const OPENER_ID = '70000000-0000-4000-8000-000000000003';
const AT = 1_800_000_000_000;

let PROD_OPTS: Record<string, unknown> = {};

beforeAll(async () => {
  enableBrainTelemetry();
  PROD_OPTS = await productionDecideOpts();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

function installThreeBettorHud(
  userId: string,
  stats: {
    hands: number;
    threeBet: [number, number];
    pfr: [number, number];
    vpip: [number, number];
  }
): void {
  const profile: OpponentHudProfile = emptyHudProfile(userId, 'plo5');
  profile.hands = stats.hands;
  profile.recAt = AT;
  profile.life['pf.3bet'] = stats.threeBet;
  profile.rec['pf.3bet'] = stats.threeBet;
  profile.life['pf.pfr'] = stats.pfr;
  profile.rec['pf.pfr'] = stats.pfr;
  profile.life['pf.vpip'] = stats.vpip;
  profile.rec['pf.vpip'] = stats.vpip;
  installDecisionHud(buildHudPacket('plo5', [profile], {}, AT, 'preflop'));
}

function seedLocalRead(
  userId: string,
  hands: number,
  pfr: number,
  threeBet: number,
  threeBetOpp: number
): void {
  const c: ExploitCounters = freshExploitCounters();
  c.hands = hands;
  c.vpip = hands * Math.min(0.9, pfr + 0.15);
  c.pfr = hands * pfr;
  c.rfiOpp = Math.max(1, Math.round(hands * 0.5));
  c.rfi = c.rfiOpp * pfr;
  c.threeBetOpp = threeBetOpp;
  c.threeBet = threeBetOpp * threeBet;
  c.foldTo3BetOpp = Math.max(1, Math.round(hands * 0.2));
  c.foldTo3Bet = 0;
  const map = (HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> })
    .exploitCounters;
  for (const size of [2, 4, 6]) {
    map.set(`${readScopeOf('plo5', size)}|${userId}`, c);
  }
}

function seatPlayer(opts: {
  seat: number;
  userId: string;
  stack: number;
  bet: number;
  totalInvested?: number;
  cards?: Card[];
  isAllIn?: boolean;
  isHorse?: boolean;
}): SeatPlayer {
  return {
    seat: opts.seat,
    user_id: opts.userId,
    username: `seat_${opts.seat}`,
    stack: opts.stack,
    bet: opts.bet,
    totalInvested: opts.totalInvested ?? opts.bet,
    cards: opts.cards ?? [],
    is_folded: false,
    is_all_in: opts.isAllIn ?? false,
    is_sitting_out: false,
    is_horse: opts.isHorse ?? true,
  } as SeatPlayer;
}

function decideCash(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  extraOpts: Partial<HorseDecideOpts> = {},
  seed = 1
) {
  seedFastRandom(seed);
  return HorseLogic.decide(hero, gs, 'balanced', {}, {
    ...PROD_OPTS,
    telemetry: true,
    observeMind: false,
    mind: true,
    decisionTimeMs: AT,
    ...extraOpts,
  } as HorseDecideOpts);
}

describe('LAW: PLO5 preflop shared wide 3-bettor scales domination and keeps OOP defence', () => {
  it('Hand #63777638: cold-facing 4-bet with 6d Qs 9h 8h Td calls against wide 3-bettor while ragged trash folds', () => {
    const buildState = (heroHole: string): { hero: SeatPlayer; gs: HorseGameStateV2 } => {
      // Seat 4 (OPENER_ID) opened and folded to 4-bet, leaving dead money in the $568 pot.
      // Seat 2 (hero) cold-called $8, now faces Seat 6 (WIDEMAN_ID) 4-bet to $400 ($392 to call).
      const hero = seatPlayer({
        seat: 2,
        userId: HERO_ID,
        stack: 988.4,
        bet: 8,
        totalInvested: 8,
        cards: cards(heroHole),
      });
      const wide = seatPlayer({
        seat: 6,
        userId: WIDEMAN_ID,
        stack: 600,
        bet: 400,
        totalInvested: 400,
      });
      const foldedOpener = {
        ...seatPlayer({
          seat: 4,
          userId: OPENER_ID,
          stack: 840,
          bet: 160,
          totalInvested: 160,
        }),
        is_folded: true,
      } as SeatPlayer;
      const cleanHistory: ActionRecord[] = [
        {
          seat: 4,
          userId: OPENER_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          isFullRaise: true,
          timestamp: AT - 5000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 7,
          timestamp: AT - 4000,
        },
        {
          seat: 6,
          userId: WIDEMAN_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 28,
          isFullRaise: true,
          timestamp: AT - 3000,
        },
        {
          seat: 4,
          userId: OPENER_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 160,
          isFullRaise: true,
          timestamp: AT - 2000,
        },
        {
          seat: 6,
          userId: WIDEMAN_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 400,
          isFullRaise: true,
          timestamp: AT - 1000,
        },
        {
          seat: 4,
          userId: OPENER_ID,
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: AT - 500,
        },
      ];
      const gs = {
        players: [hero, foldedOpener, wide],
        communityCards: [],
        pot: 568,
        currentBet: 400,
        toCall: 392,
        minRaise: 792,
        minRaiseTo: 792,
        maxRaiseTo: 996.4,
        legalActions: ['fold', 'call', 'raise'],
        stage: 'preflop',
        gameVariant: 'plo5',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 1,
        actionHistory: cleanHistory,
        gameMode: 'cash',
        format: 'cash',
        rakeConfig: { percent: 5, cap: 5 },
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    clearDecisionHud();
    HorseMind.reset();
    seedLocalRead(WIDEMAN_ID, 42, 0.583, 0.328, 20);
    const baseline63777638 = buildState('6d Qs 9h 8h Td');
    expect(
      decideCash(baseline63777638.hero, baseline63777638.gs, {
        omahaOopReraisedPotStrongRange: true,
      }).action
    ).toBe('fold');

    installThreeBettorHud(WIDEMAN_ID, {
      hands: 415,
      threeBet: [201, 66],
      pfr: [415, 242],
      vpip: [415, 335],
    });
    seedLocalRead(WIDEMAN_ID, 42, 0.583, 0.328, 20);

    const rundown = buildState('6d Qs 9h 8h Td');
    const rundownDecision = decideCash(rundown.hero, rundown.gs, {
      omahaOopReraisedPotStrongRange: true,
    });
    expect(['call', 'raise', 'all_in']).toContain(rundownDecision.action);

    const trash = buildState('2c 7d 9h 4s 3d');
    const trashDecision = decideCash(trash.hero, trash.gs, {
      omahaOopReraisedPotStrongRange: true,
    });
    expect(trashDecision.action).toBe('fold');
  });

  it('Hand #63775061: or = 1 Hand-1 shared HUD admits maniacPrice38 while tier === prior and regular 7% 3-bettor are unchanged', () => {
    const buildSpot = (): { hero: SeatPlayer; gs: HorseGameStateV2 } => {
      // Hero opened to 7 from CO (seat 4), WIDEMAN on BTN (seat 5) 3-bets to 24 (effCall = 17, < 40% of 200 stack)
      const hero = seatPlayer({
        seat: 4,
        userId: HERO_ID,
        stack: 193,
        bet: 7,
        totalInvested: 7,
        cards: cards('6d Qs 9h 8h Td'),
      });
      const threeBettor = seatPlayer({
        seat: 5,
        userId: WIDEMAN_ID,
        stack: 176,
        bet: 24,
        totalInvested: 24,
      });
      const gs = {
        players: [hero, threeBettor],
        communityCards: [],
        pot: 34,
        currentBet: 24,
        toCall: 17,
        minRaise: 41,
        minRaiseTo: 41,
        maxRaiseTo: 82,
        legalActions: ['fold', 'call', 'raise'],
        stage: 'preflop',
        gameVariant: 'plo5',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 5,
        actionHistory: [
          {
            seat: 4,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 7,
            isFullRaise: true,
            timestamp: AT - 2000,
          },
          {
            seat: 5,
            userId: WIDEMAN_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 24,
            isFullRaise: true,
            timestamp: AT - 1000,
          },
        ],
        gameMode: 'cash',
        format: 'cash',
        rakeConfig: { percent: 5, cap: 5 },
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    // Baseline: no HUD packet (tier === 'prior'), local or = 1
    clearDecisionHud();
    HorseMind.reset();
    seedLocalRead(WIDEMAN_ID, 1, 0, 0, 0);
    const noHud = buildSpot();
    const priorDecision = decideCash(noHud.hero, noHud.gs);

    // Regular 7% 3-bettor HUD packet (z3b < 2.0): must match prior baseline
    HorseMind.reset();
    seedLocalRead(WIDEMAN_ID, 1, 0, 0, 0);
    installThreeBettorHud(WIDEMAN_ID, {
      hands: 400,
      threeBet: [200, 14],
      pfr: [400, 72],
      vpip: [400, 140],
    });
    const regHud = buildSpot();
    const regularDecision = decideCash(regHud.hero, regHud.gs);
    expect(regularDecision.action).toBe(priorDecision.action);
    expect(regularDecision.amount).toBe(priorDecision.amount);

    // Wide 32.8% 3-bettor HUD packet with local or = 1: admitted from Hand #1 and defends (call/raise)!
    HorseMind.reset();
    seedLocalRead(WIDEMAN_ID, 1, 0, 0, 0);
    installThreeBettorHud(WIDEMAN_ID, {
      hands: 415,
      threeBet: [201, 66],
      pfr: [415, 242],
      vpip: [415, 335],
    });
    const wideHud = buildSpot();
    const wideDecision = decideCash(wideHud.hero, wideHud.gs);
    expect(['call', 'raise', 'all_in']).toContain(wideDecision.action);

    // Also verify a shallower 42-stack spot where variantPrice38 fires and prior folds (domination+realization = 0.16),
    // while wide 3-bettor HUD scales domination & realization down and calls/defends:
    const buildShallowSpot = (hole: string) => {
      const hero = seatPlayer({
        seat: 4,
        userId: HERO_ID,
        stack: 42,
        bet: 7,
        totalInvested: 7,
        cards: cards(hole),
      });
      const threeBettor = seatPlayer({
        seat: 5,
        userId: WIDEMAN_ID,
        stack: 176,
        bet: 24,
        totalInvested: 24,
      });
      const gs = {
        players: [hero, threeBettor],
        communityCards: [],
        pot: 34,
        currentBet: 24,
        toCall: 17,
        minRaise: 41,
        minRaiseTo: 41,
        maxRaiseTo: 49,
        legalActions: ['fold', 'call', 'raise'],
        stage: 'preflop',
        gameVariant: 'plo5',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 5,
        actionHistory: [
          {
            seat: 4,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 7,
            isFullRaise: true,
            timestamp: AT - 2000,
          },
          {
            seat: 5,
            userId: WIDEMAN_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 24,
            isFullRaise: true,
            timestamp: AT - 1000,
          },
        ],
        gameMode: 'cash',
        format: 'cash',
        rakeConfig: { percent: 5, cap: 5 },
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };
    clearDecisionHud();
    HorseMind.reset();
    seedLocalRead(WIDEMAN_ID, 1, 0, 0, 0);
    const shallowPrior = buildShallowSpot('8c 7d 6s 5h Kc');
    expect(decideCash(shallowPrior.hero, shallowPrior.gs).action).toBe('fold');

    HorseMind.reset();
    seedLocalRead(WIDEMAN_ID, 1, 0, 0, 0);
    installThreeBettorHud(WIDEMAN_ID, {
      hands: 415,
      threeBet: [201, 66],
      pfr: [415, 242],
      vpip: [415, 335],
    });
    const shallowWide = buildShallowSpot('8c 7d 6s 5h Kc');
    expect(['call', 'raise', 'all_in']).toContain(
      decideCash(shallowWide.hero, shallowWide.gs).action
    );
  });

  it('Hand #63740547 & #63792904 H5: omahaOopReraisedPotStrongRange keeps OOP calls vs shared wide 3-bettor, never in tournaments', () => {
    const buildOopSpot = (
      heroHole: string,
      opts: {
        preflopRaises: 2 | 3;
        pot: number;
        toCall: number;
        heroBet: number;
        stack: number;
        mode: 'cash' | 'tournament';
      }
    ): { hero: SeatPlayer; gs: HorseGameStateV2 } => {
      const bb = 2;
      const currentBet = opts.heroBet + opts.toCall;
      const hero = seatPlayer({
        seat: 1,
        userId: HERO_ID,
        stack: opts.stack,
        bet: opts.heroBet,
        totalInvested: opts.heroBet,
        cards: cards(heroHole),
      });
      const raiser = seatPlayer({
        seat: 4,
        userId: WIDEMAN_ID,
        stack: 1200,
        bet: currentBet,
        totalInvested: currentBet,
      });
      const history: ActionRecord[] =
        opts.preflopRaises === 3
          ? [
              {
                seat: 4,
                userId: WIDEMAN_ID,
                stage: 'preflop',
                action: 'raise',
                amount: 7,
                isFullRaise: true,
                timestamp: AT - 4000,
              },
              {
                seat: 1,
                userId: HERO_ID,
                stage: 'preflop',
                action: 'raise',
                amount: 22,
                isFullRaise: true,
                timestamp: AT - 3000,
              },
              {
                seat: 4,
                userId: WIDEMAN_ID,
                stage: 'preflop',
                action: 'raise',
                amount: currentBet,
                isFullRaise: true,
                timestamp: AT - 1000,
              },
            ]
          : [
              {
                seat: 1,
                userId: HERO_ID,
                stage: 'preflop',
                action: 'raise',
                amount: opts.heroBet,
                isFullRaise: true,
                timestamp: AT - 2000,
              },
              {
                seat: 4,
                userId: WIDEMAN_ID,
                stage: 'preflop',
                action: 'raise',
                amount: currentBet,
                isFullRaise: true,
                timestamp: AT - 1000,
              },
            ];
      const gs = {
        players: [hero, raiser],
        communityCards: [],
        pot: opts.pot,
        currentBet,
        toCall: opts.toCall,
        minRaise: currentBet + opts.toCall,
        minRaiseTo: currentBet + opts.toCall,
        maxRaiseTo: opts.heroBet + opts.stack,
        legalActions: ['fold', 'call', 'raise'],
        stage: 'preflop',
        gameVariant: 'plo5',
        bigBlind: bb,
        smallBlind: 1,
        dealerSeat: 4, // seat 1 (SB) is OOP vs seat 4 (BTN)
        actionHistory: history,
        gameMode: opts.mode,
        format: opts.mode === 'tournament' ? 'mtt' : 'cash',
        rakeConfig: opts.mode === 'cash' ? { percent: 5, cap: 5 } : undefined,
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    const oopOpts: Partial<HorseDecideOpts> = {
      omahaOopReraisedPotStrongRange: true,
      omahaReraiseRangeOutOfPosition: true,
      omahaReraiseRangeEarlyPosition: true,
    };

    // 1. Hand #63740547: 8c Ks 8d Kd 2c facing 4-bet OOP ($126 pot, $63 to call, $1619 stack)
    clearDecisionHud();
    HorseMind.reset();
    const kk88Off = buildOopSpot('8c Ks 8d Kd 2c', {
      preflopRaises: 3,
      pot: 126,
      toCall: 63,
      heroBet: 22,
      stack: 1619,
      mode: 'cash',
    });
    expect(decideCash(kk88Off.hero, kk88Off.gs, oopOpts).action).toBe('fold');

    installThreeBettorHud(WIDEMAN_ID, {
      hands: 415,
      threeBet: [201, 66],
      pfr: [415, 242],
      vpip: [415, 335],
    });
    const kk88On = buildOopSpot('8c Ks 8d Kd 2c', {
      preflopRaises: 3,
      pot: 126,
      toCall: 63,
      heroBet: 22,
      stack: 1619,
      mode: 'cash',
    });
    expect(decideCash(kk88On.hero, kk88On.gs, oopOpts).action).toBe('call');

    // 2. Hand #63792904 H5: 3c Ks 6c As Kd OOP facing 3-bet ($30 pot, $15 to call, 400bb deep)
    clearDecisionHud();
    HorseMind.reset();
    const akkOff = buildOopSpot('3c Ks 6c As Kd', {
      preflopRaises: 2,
      pot: 30,
      toCall: 15,
      heroBet: 7,
      stack: 800,
      mode: 'cash',
    });
    expect(decideCash(akkOff.hero, akkOff.gs, oopOpts).action).toBe('fold');

    installThreeBettorHud(WIDEMAN_ID, {
      hands: 415,
      threeBet: [201, 66],
      pfr: [415, 242],
      vpip: [415, 335],
    });
    const akkOn = buildOopSpot('3c Ks 6c As Kd', {
      preflopRaises: 2,
      pot: 30,
      toCall: 15,
      heroBet: 7,
      stack: 800,
      mode: 'cash',
    });
    expect(['call', 'raise', 'all_in']).toContain(decideCash(akkOn.hero, akkOn.gs, oopOpts).action);

    // 3. Tournament mode stays 100% untouched even with wide HUD packet installed
    clearDecisionHud();
    HorseMind.reset();
    const tourneyNoHud = buildOopSpot('8c Ks 8d Kd 2c', {
      preflopRaises: 3,
      pot: 126,
      toCall: 63,
      heroBet: 22,
      stack: 1619,
      mode: 'tournament',
    });
    const tourneyBaseline = decideCash(tourneyNoHud.hero, tourneyNoHud.gs, oopOpts);

    installThreeBettorHud(WIDEMAN_ID, {
      hands: 415,
      threeBet: [201, 66],
      pfr: [415, 242],
      vpip: [415, 335],
    });
    const tourneyWithHud = buildOopSpot('8c Ks 8d Kd 2c', {
      preflopRaises: 3,
      pot: 126,
      toCall: 63,
      heroBet: 22,
      stack: 1619,
      mode: 'tournament',
    });
    const tourneyResult = decideCash(tourneyWithHud.hero, tourneyWithHud.gs, oopOpts);
    expect(tourneyResult.action).toBe(tourneyBaseline.action);
    expect(tourneyResult.amount).toBe(tourneyBaseline.amount);
  });
});
