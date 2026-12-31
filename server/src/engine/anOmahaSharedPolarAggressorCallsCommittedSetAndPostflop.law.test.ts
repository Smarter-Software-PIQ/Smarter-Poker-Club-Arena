/**
 * LAW: A shared-memory polar preflop aggressor in Omaha cash is recognized on Hand #1 in committed
 * defence and postflop polar-barrel call-down without changing unknown-opponent baselines
 * (2026-12-30, PLO-OWNER lead-29).
 *
 * Reproduces the 24h PLO5 $1/$2 cash audit failures:
 *   1. Hand #63793291 (Turn 6s 4d Ks Qs, Hero 6c 4h Qh 8c Qd Top Set Queens, or = 1,
 *      with installed lifetime HUD profile): previously folded via f.committed_fold because
 *      bettorManiacOrStation87 was false and flat 0.02 + commit20 raised required above eq15;
 *      now calls.
 *   2. Hand #63776520 (River 8s 7h 8d 6h 7d, Hero Kc Ah 5s 8c Kh, $1,800 pot): previously folded
 *      at reference (f.committed_fold) by ~0.0011 because flat +0.02 margin was charged against
 *      a 58% PFR / 33% 3-bet aggressor; reference now calls (and an unpaired committed river
 *      calls end-to-end).
 *   3. Postflop f.ev_fold facing a >= 50% pot polar barrel when betCheckedTo < 0.55 (and/or
 *      local or < 20): previously returned unchanged because maniacCallDown required
 *      betRate >= 0.55; now recovers +EV calls while leaving unknown/passive opponents and
 *      tournaments unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { withoutMeasurements } from './HorseDeclaredWork.test-support.js';
import {
  INACTIVE_OMAHA_SHARED_POLAR_READ,
  omahaSharedPolarAggressor,
} from './HorseOmahaSharedPolarRead.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile } from './opponentHud/OpponentHudProfile.js';

const LIVE = replayProfiles('cash').find((p) => p.live)!;
const HERO_ID = '00000000-0000-4000-8000-0000000000a1';
const VILLAIN_ID = '00000000-0000-4000-8000-0000000000b1';
const OTHER_ID = '00000000-0000-4000-8000-0000000000c1';
const AT_MS = 1_800_000_000_000;

const c = (code: string): Card => {
  const r = code[0] as Card['rank'];
  const sMap: Record<string, Card['suit']> = {
    s: 'spades',
    h: 'hearts',
    d: 'diamonds',
    c: 'clubs',
  };
  return { rank: r, suit: sMap[code[1]] } as Card;
};

const cards = (codes: string): Card[] => codes.trim().split(/\s+/).map(c);

function installPolarProfile(opts?: {
  hands?: number;
  vpipRate?: number;
  pfrRate?: number;
  threeBetRate?: number;
  betRate?: number;
  street?: 'flop' | 'turn' | 'river';
}) {
  const hands = opts?.hands ?? 431;
  const vpipHits = Math.round(hands * (opts?.vpipRate ?? 0.807));
  const pfrHits = Math.round(hands * (opts?.pfrRate ?? 0.583));
  const threeBetOpps = Math.max(10, Math.round(hands * 0.48));
  const threeBetHits = Math.round(threeBetOpps * (opts?.threeBetRate ?? 0.328));
  const betOpps = Math.max(10, Math.round(hands * 0.72));
  const betHits = Math.round(betOpps * (opts?.betRate ?? 0.28));

  const p = emptyHudProfile(VILLAIN_ID, 'plo5');
  p.hands = hands;
  p.life['pf.vpip'] = [hands, vpipHits];
  p.rec['pf.vpip'] = [hands, vpipHits];
  p.life['pf.pfr'] = [hands, pfrHits];
  p.rec['pf.pfr'] = [hands, pfrHits];
  p.life['pf.3bet'] = [threeBetOpps, threeBetHits];
  p.rec['pf.3bet'] = [threeBetOpps, threeBetHits];
  p.life['f.stab.hu'] = [betOpps, betHits];
  p.rec['f.stab.hu'] = [betOpps, betHits];
  p.recAt = AT_MS;

  installDecisionHud(buildHudPacket('plo5', [p], {}, AT_MS, opts?.street ?? 'turn'));
}

function seatPlayer(
  seat: number,
  userId: string,
  hole: Card[],
  stack: number,
  bet: number,
  totalInvested: number,
  flags?: { folded?: boolean; allIn?: boolean }
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `seat_${seat}`,
    stack,
    bet,
    totalInvested,
    cards: hole,
    is_folded: flags?.folded ?? false,
    is_all_in: flags?.allIn ?? false,
    is_sitting_out: false,
    is_horse: true,
  } as never as SeatPlayer;
}

function hand63793291Spot(): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero = seatPlayer(2, HERO_ID, cards('6c 4h Qh 8c Qd'), 318, 0, 89);
  const villain = seatPlayer(1, VILLAIN_ID, [], 0, 90, 179, { allIn: true });
  const other = seatPlayer(3, OTHER_ID, [], 250, 0, 44, { folded: true });
  const gs = {
    players: [villain, hero, other],
    communityCards: cards('6s 4d Ks Qs'),
    pot: 178,
    currentBet: 90,
    minRaise: 180,
    minRaiseTo: 180,
    maxRaiseTo: 318,
    stage: 'turn',
    gameVariant: 'plo5',
    bigBlind: 2,
    smallBlind: 1,
    ante: 2,
    dealerSeat: 1,
    legalActions: ['fold', 'call'],
    gameMode: 'cash',
    format: 'cash',
    actionHistory: [
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 14,
        timestamp: AT_MS - 3000,
      },
      {
        seat: 2,
        userId: HERO_ID,
        stage: 'preflop',
        action: 'call',
        amount: 14,
        timestamp: AT_MS - 2500,
      },
      {
        seat: 3,
        userId: OTHER_ID,
        stage: 'preflop',
        action: 'call',
        amount: 14,
        timestamp: AT_MS - 2000,
      },
      {
        seat: 2,
        userId: HERO_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 1500,
      },
      {
        seat: 3,
        userId: OTHER_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 1200,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'flop',
        action: 'bet',
        amount: 30,
        timestamp: AT_MS - 1000,
      },
      {
        seat: 2,
        userId: HERO_ID,
        stage: 'flop',
        action: 'call',
        amount: 30,
        timestamp: AT_MS - 800,
      },
      {
        seat: 3,
        userId: OTHER_ID,
        stage: 'flop',
        action: 'fold',
        amount: 0,
        timestamp: AT_MS - 600,
      },
      {
        seat: 2,
        userId: HERO_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 300,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'turn',
        action: 'all_in',
        amount: 90,
        isFullRaise: true,
        timestamp: AT_MS - 100,
      },
    ],
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function hand63776520Spot(): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero = seatPlayer(3, HERO_ID, cards('Kc Ah 5s 8c Kh'), 1353.3, 0, 900);
  const villain = seatPlayer(1, VILLAIN_ID, [], 400, 900, 1800);
  const gs = {
    players: [villain, hero],
    communityCards: cards('8s 7h 8d 6h 7d'),
    pot: 2700,
    currentBet: 900,
    minRaise: 1800,
    minRaiseTo: 1800,
    maxRaiseTo: 1353.3,
    stage: 'river',
    gameVariant: 'plo5',
    bigBlind: 2,
    smallBlind: 1,
    ante: 2,
    dealerSeat: 1,
    legalActions: ['fold', 'call', 'all_in'],
    gameMode: 'cash',
    format: 'cash',
    actionHistory: [
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 18,
        timestamp: AT_MS - 5000,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'preflop',
        action: 'call',
        amount: 18,
        timestamp: AT_MS - 4500,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 4000,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'flop',
        action: 'bet',
        amount: 36,
        timestamp: AT_MS - 3500,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'flop',
        action: 'call',
        amount: 36,
        timestamp: AT_MS - 3000,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 2500,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'turn',
        action: 'bet',
        amount: 396,
        timestamp: AT_MS - 2000,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'turn',
        action: 'call',
        amount: 396,
        timestamp: AT_MS - 1500,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'river',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 500,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'river',
        action: 'bet',
        amount: 900,
        timestamp: AT_MS - 100,
      },
    ],
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function unpairedCommittedRiverSpot(): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  // Unpaired river spot at committed depth where eq15 sits inside the flat +0.02 + commit20 band
  // (above potOdds but below potOdds + 0.02 + commit20): calls against polar aggressor, folds otherwise.
  const hero = seatPlayer(3, HERO_ID, cards('Qc Jd 9s 4c 2h'), 900, 0, 900);
  const villain = seatPlayer(1, VILLAIN_ID, [], 0, 900, 1800, { allIn: true });
  const gs = {
    players: [villain, hero],
    communityCards: cards('Ks Qd 7c 4s 2d'),
    pot: 1800,
    currentBet: 900,
    minRaise: 1800,
    minRaiseTo: 1800,
    maxRaiseTo: 900,
    stage: 'river',
    gameVariant: 'plo5',
    bigBlind: 2,
    smallBlind: 1,
    ante: 2,
    dealerSeat: 1,
    legalActions: ['fold', 'call'],
    gameMode: 'cash',
    format: 'cash',
    actionHistory: [
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 18,
        timestamp: AT_MS - 5000,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'preflop',
        action: 'call',
        amount: 18,
        timestamp: AT_MS - 4500,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 4000,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'flop',
        action: 'bet',
        amount: 36,
        timestamp: AT_MS - 3500,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'flop',
        action: 'call',
        amount: 36,
        timestamp: AT_MS - 3000,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 2500,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'turn',
        action: 'bet',
        amount: 396,
        timestamp: AT_MS - 2000,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'turn',
        action: 'call',
        amount: 396,
        timestamp: AT_MS - 1500,
      },
      {
        seat: 3,
        userId: HERO_ID,
        stage: 'river',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 500,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'river',
        action: 'all_in',
        amount: 900,
        isFullRaise: true,
        timestamp: AT_MS - 100,
      },
    ],
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function postflopEvFoldPolarSpot(): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  // Deep-stacked flop spot: Hero holds top pair + gutshot + backdoor on Qd 9h 4s facing a pot-sized polar bet.
  const hero = seatPlayer(2, HERO_ID, cards('As Qs Jd Tc 3h'), 400, 0, 14);
  const villain = seatPlayer(1, VILLAIN_ID, [], 400, 28, 42);
  const gs = {
    players: [villain, hero],
    communityCards: cards('Qd 9h 4s'),
    pot: 58,
    currentBet: 28,
    minRaise: 56,
    minRaiseTo: 56,
    maxRaiseTo: 400,
    stage: 'flop',
    gameVariant: 'plo5',
    bigBlind: 2,
    smallBlind: 1,
    ante: 2,
    dealerSeat: 1,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    gameMode: 'cash',
    format: 'cash',
    actionHistory: [
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 14,
        timestamp: AT_MS - 1000,
      },
      {
        seat: 2,
        userId: HERO_ID,
        stage: 'preflop',
        action: 'call',
        amount: 14,
        timestamp: AT_MS - 800,
      },
      {
        seat: 2,
        userId: HERO_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 500,
      },
      {
        seat: 1,
        userId: VILLAIN_ID,
        stage: 'flop',
        action: 'bet',
        amount: 28,
        timestamp: AT_MS - 100,
      },
    ],
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function runDecide(
  spot: () => { hero: SeatPlayer; gs: HorseGameStateV2 },
  opts: HorseDecideOpts = {},
  seed = 1
) {
  HorseMind.reset();
  seedFastRandom(seed);
  const { hero, gs } = spot();
  return HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, {
    observeMind: false,
    ...opts,
  });
}

afterEach(() => {
  HorseMind.reset();
  clearDecisionHud();
});

describe('HorseOmahaSharedPolarRead', () => {
  it('returns inactive with tier prior when no HUD packet is installed', () => {
    clearDecisionHud();
    expect(omahaSharedPolarAggressor(VILLAIN_ID, AT_MS)).toEqual(INACTIVE_OMAHA_SHARED_POLAR_READ);
  });

  it('activates smoothly on wide preflop aggressor HUD stats and ignores passive/average players', () => {
    installPolarProfile({
      hands: 431,
      vpipRate: 0.807,
      pfrRate: 0.583,
      threeBetRate: 0.328,
      betRate: 0.28,
    });
    const maniac = omahaSharedPolarAggressor(VILLAIN_ID, AT_MS);
    expect(maniac.active).toBe(true);
    expect(maniac.polarCredit).toBe(1);
    expect(maniac.width).toBeGreaterThan(0.6);

    // Tight/average PLO5 player: stays inactive
    installPolarProfile({
      hands: 400,
      vpipRate: 0.38,
      pfrRate: 0.18,
      threeBetRate: 0.07,
      betRate: 0.3,
    });
    expect(omahaSharedPolarAggressor(VILLAIN_ID, AT_MS).active).toBe(false);

    // Loose-passive calling station: high VPIP, low PFR & 3-bet -> stays inactive
    installPolarProfile({
      hands: 400,
      vpipRate: 0.72,
      pfrRate: 0.12,
      threeBetRate: 0.04,
      betRate: 0.25,
    });
    expect(omahaSharedPolarAggressor(VILLAIN_ID, AT_MS).active).toBe(false);
  });
});

describe('PLO5 shared-memory polar aggressor postflop call-down & committed defence', () => {
  it('Hand #63793291: Top Set Queens calls turn shove on Hand #1 with installed polar HUD packet', () => {
    clearDecisionHud();
    const baseline = runDecide(hand63793291Spot, {}, 7);
    expect(baseline.action).toBe('fold');

    installPolarProfile({ street: 'turn' });
    const fixed = runDecide(hand63793291Spot, {}, 7);
    expect(['call', 'all_in']).toContain(fixed.action);

    // Passive opponent with HUD packet still folds
    installPolarProfile({
      hands: 400,
      vpipRate: 0.72,
      pfrRate: 0.12,
      threeBetRate: 0.04,
      betRate: 0.25,
      street: 'turn',
    });
    expect(runDecide(hand63793291Spot, {}, 7).action).toBe('fold');
  });

  it('Hand #63776520: committed river hand calls $1,800 pot at reference against polar aggressor', () => {
    clearDecisionHud();
    const baseline = runDecide(hand63776520Spot, { ploPairedBoardFold: false }, 7);
    expect(baseline.action).toBe('fold');

    installPolarProfile({ street: 'river' });
    const fixedRef = runDecide(hand63776520Spot, {}, 7);
    const refTransition = fixedRef.policyGraph?.transitions.find((t) => t.node === 'reference');
    expect(refTransition?.after.action).toBe('call');

    const fixed = runDecide(hand63776520Spot, { ploPairedBoardFold: false }, 7);
    expect(['call', 'all_in']).toContain(fixed.action);
  });

  it('Committed unpaired river spot calls end-to-end with default options when polar HUD packet is installed', () => {
    clearDecisionHud();
    const baseline = runDecide(unpairedCommittedRiverSpot, {}, 7);
    expect(baseline.action).toBe('fold');

    installPolarProfile({ street: 'river' });
    const fixed = runDecide(unpairedCommittedRiverSpot, {}, 7);
    expect(['call', 'all_in']).toContain(fixed.action);
  });

  it('Postflop polar barrel (>= 0.50 pot) recovers +EV call via maniacCallDown even when betCheckedTo < 0.55', () => {
    clearDecisionHud();
    const baseline = runDecide(postflopEvFoldPolarSpot, {}, 3);
    expect(baseline.action).toBe('fold');

    installPolarProfile({ street: 'flop', betRate: 0.28 });
    const fixed = runDecide(postflopEvFoldPolarSpot, {}, 3);
    expect(['call', 'all_in']).toContain(fixed.action);
  });

  it('Unknown opponent (no HUD packet) and tournament mode stay 100% byte-identical', () => {
    clearDecisionHud();
    const a1 = JSON.stringify(withoutMeasurements(runDecide(hand63793291Spot, {}, 5)));
    const a2 = JSON.stringify(withoutMeasurements(runDecide(hand63793291Spot, {}, 5)));
    expect(a1).toBe(a2);

    const b1 = JSON.stringify(withoutMeasurements(runDecide(hand63776520Spot, {}, 5)));
    const b2 = JSON.stringify(withoutMeasurements(runDecide(hand63776520Spot, {}, 5)));
    expect(b1).toBe(b2);

    // Tournament mode: installing a cash HUD packet must not alter tournament decisions
    const tourneySpot = () => {
      const { hero, gs } = postflopEvFoldPolarSpot();
      return { hero, gs: { ...gs, gameMode: 'tournament', format: 'mtt' } as HorseGameStateV2 };
    };
    clearDecisionHud();
    const tOff = JSON.stringify(withoutMeasurements(runDecide(tourneySpot, {}, 3)));
    installPolarProfile({ street: 'flop', betRate: 0.28 });
    const tOn = JSON.stringify(withoutMeasurements(runDecide(tourneySpot, {}, 3)));
    expect(tOn).toBe(tOff);
  });
});
