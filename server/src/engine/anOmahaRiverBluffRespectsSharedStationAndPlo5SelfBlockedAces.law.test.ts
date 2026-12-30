/**
 * LAW: PLO5 river bluffs respect the shared fold-to-bet / VPIP station read (HorseOmahaRiverOpeningBet.ts)
 * and PLO5 self-blocked Aces keep their incoming call facing 4-bet+ (HorseOmahaAcesCommittedReraise.ts).
 *
 * Synthetic reconstructions of audited PLO5 cash spots (no real human user_id, no handles, no unshown cards):
 *  - Hand #63776277: Ks Ah 7c Kc Qd on As 8h 7d Kh 6h (two pair Kings & Sevens, eq ~ 0.46)
 *  - Hand #63792429: Tc 2s 9s 3h Ac on 5h 4s 8h Kc 5c (0% air)
 *  - Hand #63730377: As Ts 3d 2d 4s on 3h Ad 4h 7h 7s (Aces & Fours, eq ~ 0.27)
 *  - Hand #63737812: 3s 4s As 5s Ad (quad-spade Aces facing 4-bet)
 *  - Hand #63775080: Kh Ad As 9d 7d (triple-diamond Aces facing 4-bet)
 *  - Hand #63740391: Ad Ac Qc Jc 3s (triple-club Aces facing 4-bet)
 *  - Hand #63732516: Ah Jc Kd Ac 9s (single-suited Aces facing 5-bet+ at 430bb effective)
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaAcesCommittedReraiseRule,
  omahaAcesCommittedSpot,
} from './HorseOmahaAcesCommittedReraise.js';
import { omahaRiverOpeningBetRule } from './HorseOmahaRiverOpeningBet.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));

const HERO_ID = '51000000-0000-4000-8000-000000000001';
const OPP_ID = '51000000-0000-4000-8000-000000000002';
const T0 = Date.UTC(2026, 11, 29, 19, 20, 0);

afterEach(() => {
  clearDecisionHud();
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  HorseMind.reset();
});

function installStationPacket(opts: {
  vpipHits: number;
  vpipOpps: number;
  foldHits: number;
  foldOpps: number;
  riverFoldHits?: number;
  riverFoldOpps?: number;
}) {
  const eff: Record<string, [number, number]> = {
    'pf.vpip': [opts.vpipOpps, opts.vpipHits],
    'f.fb.sm.hu': [Math.round(opts.foldOpps * 0.4), Math.round(opts.foldHits * 0.4)],
    'f.fb.bg.hu': [Math.round(opts.foldOpps * 0.3), Math.round(opts.foldHits * 0.3)],
    't.fb.sm.hu': [Math.round(opts.foldOpps * 0.2), Math.round(opts.foldHits * 0.2)],
    't.fb.bg.hu': [Math.round(opts.foldOpps * 0.1), Math.round(opts.foldHits * 0.1)],
  };
  const lc: Record<string, [number, number]> = {
    'f.fb.sm.hu': eff['f.fb.sm.hu'],
    'f.fb.bg.hu': eff['f.fb.bg.hu'],
    't.fb.sm.hu': eff['t.fb.sm.hu'],
    't.fb.bg.hu': eff['t.fb.bg.hu'],
  };
  if (opts.riverFoldOpps && opts.riverFoldOpps > 0) {
    const rf: [number, number] = [opts.riverFoldOpps, opts.riverFoldHits ?? 0];
    eff['r.fb.sm.hu'] = rf;
    lc['r.fb.sm.hu'] = rf;
  }
  const pkt: OpponentHudPacket = {
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'plo5',
    pri: {},
    opp: {
      [OPP_ID]: {
        hands: opts.vpipOpps,
        eff,
        lc,
        rc: {},
      },
    },
  };
  installDecisionHud(pkt);
}

function riverOpeningState(opts: {
  hole: string;
  board: string;
  pot: number;
  stack: number;
  heroInPosition: boolean;
  turnBet: boolean;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const heroSeat = opts.heroInPosition ? 1 : 2;
  const oppSeat = opts.heroInPosition ? 2 : 1;
  const hero: SeatPlayer = {
    seat: heroSeat,
    user_id: HERO_ID,
    username: 'HorseHero',
    stack: opts.stack,
    bet: 0,
    totalInvested: opts.pot / 2,
    cards: cards(opts.hole),
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
  } as never as SeatPlayer;
  const opp: SeatPlayer = {
    seat: oppSeat,
    user_id: OPP_ID,
    username: 'Opponent',
    stack: opts.stack,
    bet: 0,
    totalInvested: opts.pot / 2,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: false,
  } as never as SeatPlayer;
  const history: unknown[] = [
    {
      seat: 1,
      userId: HERO_ID,
      action: 'raise',
      amount: 6,
      stage: 'preflop',
      timestamp: T0 - 5000,
    },
    { seat: 2, userId: OPP_ID, action: 'call', amount: 6, stage: 'preflop', timestamp: T0 - 4500 },
    { seat: 2, userId: OPP_ID, action: 'check', amount: 0, stage: 'flop', timestamp: T0 - 4000 },
    { seat: 1, userId: HERO_ID, action: 'check', amount: 0, stage: 'flop', timestamp: T0 - 3500 },
  ];
  if (opts.turnBet) {
    history.push(
      { seat: 2, userId: OPP_ID, action: 'check', amount: 0, stage: 'turn', timestamp: T0 - 3000 },
      { seat: 1, userId: HERO_ID, action: 'bet', amount: 24, stage: 'turn', timestamp: T0 - 2500 },
      { seat: 2, userId: OPP_ID, action: 'call', amount: 24, stage: 'turn', timestamp: T0 - 2000 }
    );
  } else {
    history.push(
      { seat: 2, userId: OPP_ID, action: 'check', amount: 0, stage: 'turn', timestamp: T0 - 3000 },
      { seat: 1, userId: HERO_ID, action: 'check', amount: 0, stage: 'turn', timestamp: T0 - 2500 }
    );
  }
  if (opts.heroInPosition) {
    history.push({
      seat: oppSeat,
      userId: OPP_ID,
      action: 'check',
      amount: 0,
      stage: 'river',
      timestamp: T0 - 1000,
    });
  }
  const gs: HorseGameStateV2 = {
    players: opts.heroInPosition ? [opp, hero] : [hero, opp],
    communityCards: cards(opts.board),
    pot: opts.pot,
    currentBet: 0,
    toCall: 0,
    minRaise: 2,
    stage: 'river',
    gameVariant: 'plo5',
    bettingStructure: 'pot_limit',
    bigBlind: 2,
    smallBlind: 1,
    dealerSeat: 1,
    gameMode: 'cash',
    format: 'cash',
    actionHistory: history,
  } as never as HorseGameStateV2;
  return { hero, gs };
}

const checkDecision: HorseDecision = { action: 'check', amount: 0 } as HorseDecision;
const legalize = (d: HorseDecision) => d;
const emptyRiverRecord = () => ({ foldSmall: null, foldBig: null });

describe('LAW: PLO5 river bluffs respect shared foldToBet and VPIP station reads', () => {
  it('Hand #63776277 (Kings & Sevens eq ~0.46) checks against an 80% VPIP / 22% foldToBet sticky caller even with thin river counts', () => {
    const { hero, gs } = riverOpeningState({
      hole: 'KsAh7cKcQd',
      board: 'As8h7dKh6h',
      pot: 207,
      stack: 400,
      heroInPosition: true,
      turnBet: false,
    });
    const noHud = omahaRiverOpeningBetRule(
      checkDecision,
      hero,
      gs,
      { value: true, bluff: true, math: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(noHud.verdict).toBeTruthy();
    expect(noHud.verdict!.eq).toBeGreaterThanOrEqual(0.25);

    installStationPacket({ vpipHits: 400, vpipOpps: 500, foldHits: 44, foldOpps: 200 });
    const withStation = omahaRiverOpeningBetRule(
      checkDecision,
      hero,
      gs,
      { value: true, bluff: true, math: true, elasticity: true, recencyAndRaise: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(withStation.decision.action).toBe('check');
    expect(withStation.changed).toBe(false);

    // Also verified end-to-end through HorseLogic.decide
    seedFastRandom(1);
    const decided = HorseLogic.decide(hero, gs, 'balanced', {}, {
      omahaCardImpact: true,
      omahaRiverValueBetInPositionIsPriced: true,
      omahaRiverBluffIsPricedOnBlockers: true,
      omahaRiverBluffIsPricedOnPeopleFolds: true,
      mind: false,
      telemetry: false,
    } as never);
    expect(decided.action).toBe('check');
  });

  it('Hand #63792429 (0% air) stops turning check into a pot bluff when shared foldToBet/VPIP shows a sticky caller', () => {
    const { hero, gs } = riverOpeningState({
      hole: 'Tc2s9s3hAc',
      board: '5h4s8hKc5c',
      pot: 130,
      stack: 350,
      heroInPosition: false,
      turnBet: true,
    });
    const noHud = omahaRiverOpeningBetRule(
      checkDecision,
      hero,
      gs,
      { value: true, bluff: true, math: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(noHud.changed).toBe(true);
    expect(['bluff', 'bluff_math']).toContain(noHud.kind);

    installStationPacket({ vpipHits: 400, vpipOpps: 500, foldHits: 48, foldOpps: 200 });
    const withStation = omahaRiverOpeningBetRule(
      checkDecision,
      hero,
      gs,
      { value: true, bluff: true, math: true, elasticity: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(withStation.decision.action).toBe('check');
    expect(withStation.changed).toBe(false);
  });

  it('Hand #63730377 (As Ts 3d 2d 4s, Aces & Fours eq ~0.27) does not bluff into a sticky caller', () => {
    const { hero, gs } = riverOpeningState({
      hole: 'AsTs3d2d4s',
      board: '3hAd4h7h7s',
      pot: 157,
      stack: 400,
      heroInPosition: true,
      turnBet: false,
    });
    const noHud = omahaRiverOpeningBetRule(
      checkDecision,
      hero,
      gs,
      { value: true, bluff: true, math: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(noHud.verdict).toBeTruthy();
    expect(noHud.verdict!.eq).toBeGreaterThanOrEqual(0.25);

    installStationPacket({ vpipHits: 400, vpipOpps: 500, foldHits: 50, foldOpps: 200 });
    const withStation = omahaRiverOpeningBetRule(
      checkDecision,
      hero,
      gs,
      { value: true, bluff: true, math: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(withStation.decision.action).toBe('check');
    expect(withStation.changed).toBe(false);
  });

  it('still value-bets strong value hands (eqCall > 0.5) in position and still bluffs known over-folders', () => {
    // Nut flush in position vs sticky caller still bets value
    const valSpot = riverOpeningState({
      hole: 'AhQhKcTd2s',
      board: 'Kh8h3h7d2c',
      pot: 150,
      stack: 400,
      heroInPosition: true,
      turnBet: true,
    });
    installStationPacket({ vpipHits: 400, vpipOpps: 500, foldHits: 40, foldOpps: 200 });
    const valRes = omahaRiverOpeningBetRule(
      checkDecision,
      valSpot.hero,
      valSpot.gs,
      { value: true, bluff: true, math: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(valRes.changed).toBe(true);
    expect(valRes.kind).toBe('value');

    // Over-folder (25% VPIP, 70% foldToBet) on Hand #63792429 air still gets bluffed
    const bluffSpot = riverOpeningState({
      hole: 'Tc2s9s3hAc',
      board: '5h4s8hKc5c',
      pot: 130,
      stack: 350,
      heroInPosition: false,
      turnBet: true,
    });
    installStationPacket({ vpipHits: 125, vpipOpps: 500, foldHits: 140, foldOpps: 200 });
    const nitRes = omahaRiverOpeningBetRule(
      checkDecision,
      bluffSpot.hero,
      bluffSpot.gs,
      { value: true, bluff: true, math: true },
      0.04,
      legalize,
      emptyRiverRecord
    );
    expect(nitRes.changed).toBe(true);
    expect(['bluff', 'bluff_math']).toContain(nitRes.kind);
  });
});

function preflopReraiseState(opts: {
  variant: 'plo4' | 'plo5';
  hole: string;
  raises: number;
  stack: number;
  others: number;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const heroSeat = 5;
  const bet = new Map<number, number>([
    [1, 1],
    [2, 2],
  ]);
  const hist: unknown[] = [];
  let ts = 1;
  const rec = (seat: number, action: string, amount: number) =>
    hist.push({
      stage: 'preflop',
      seat,
      userId: `51000000-0000-4000-8000-00000000001${seat}`,
      action,
      amount,
      timestamp: ts++,
      isFullRaise: true,
    });
  let cur = 7;
  rec(3, 'raise', cur);
  bet.set(3, cur);
  if (opts.raises >= 2) {
    cur = 24;
    rec(4, 'raise', cur);
    bet.set(4, cur);
  }
  if (opts.raises >= 3) {
    cur = 80;
    rec(3, 'raise', cur);
    bet.set(3, cur);
  }
  if (opts.raises >= 4) {
    cur = 260;
    rec(4, 'raise', cur);
    bet.set(4, cur);
  }
  const players = [1, 2, 3, 4, 5].map(
    (n) =>
      ({
        seat: n,
        user_id: n === heroSeat ? HERO_ID : `51000000-0000-4000-8000-00000000001${n}`,
        username: `P${n}`,
        stack: (n === heroSeat ? opts.stack : opts.others) - (bet.get(n) ?? 0),
        bet: bet.get(n) ?? 0,
        totalInvested: bet.get(n) ?? 0,
        cards: n === heroSeat ? cards(opts.hole) : [],
        is_folded: n === 1 || n === 2,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: n === heroSeat,
      }) as SeatPlayer
  );
  const hero = players.find((p) => p.seat === heroSeat)!;
  const pot = [...bet.values()].reduce((a, b) => a + b, 0);
  const toCall = cur - hero.bet;
  const gs = {
    players,
    communityCards: [],
    pot,
    currentBet: cur,
    toCall,
    minRaise: cur,
    minRaiseTo: cur * 2,
    maxRaiseTo: Math.min(hero.stack + hero.bet, cur + pot + toCall),
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    stage: 'preflop',
    gameVariant: opts.variant,
    bettingStructure: 'pot_limit',
    bigBlind: 2,
    dealerSeat: 5,
    blindSeats: { smallBlind: 1, bigBlind: 2 },
    gameMode: 'cash',
    actionHistory: hist,
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}

describe('LAW: PLO5 self-blocked Aces keep incoming call facing 4-bet+', () => {
  const callDecision = { action: 'call', amount: 80, thinkTime: 500 };

  it('excludes 3+/4+ same-suit PLO5 Aces facing a 4-bet (Hands #63737812, #63775080, #63740391)', () => {
    for (const hole of ['3s4sAs5sAd', 'KhAdAs9d7d', 'AdAcQcJc3s']) {
      const { hero, gs } = preflopReraiseState({
        variant: 'plo5',
        hole,
        raises: 3,
        stack: 200,
        others: 400,
      });
      expect(omahaAcesCommittedSpot(hero, gs), hole).not.toBeNull();
      expect(omahaAcesCommittedReraiseRule(callDecision, hero, gs, true), hole).toBe(callDecision);
    }
  });

  it('excludes deep (>220bb) non-double-suited PLO5 Aces facing a 5-bet+ (Hand #63732516)', () => {
    const { hero, gs } = preflopReraiseState({
      variant: 'plo5',
      hole: 'AhJcKdAc9s',
      raises: 4,
      stack: 860,
      others: 900,
    });
    expect(omahaAcesCommittedSpot(hero, gs)).not.toBeNull();
    expect(omahaAcesCommittedReraiseRule({ action: 'call', amount: 260 }, hero, gs, true)).toEqual({
      action: 'call',
      amount: 260,
    });

    // Double-suited PLO5 Aces at the same 430bb depth facing a 5-bet remain committed
    const ds = preflopReraiseState({
      variant: 'plo5',
      hole: 'AhKhAcKc9s',
      raises: 4,
      stack: 860,
      others: 900,
    });
    const dsSpot = omahaAcesCommittedSpot(ds.hero, ds.gs);
    expect(dsSpot).not.toBeNull();
    expect(dsSpot!.commits).toBe(true);
    expect(
      omahaAcesCommittedReraiseRule({ action: 'call', amount: 260 }, ds.hero, ds.gs, true).action
    ).toBe('all_in');
  });

  it('preserves 4-bet commitment for non-self-blocked PLO5 Aces and for PLO4 Aces', () => {
    const plo5Clean = preflopReraiseState({
      variant: 'plo5',
      hole: 'AsAh7d4c2s',
      raises: 3,
      stack: 200,
      others: 400,
    });
    expect(omahaAcesCommittedSpot(plo5Clean.hero, plo5Clean.gs)?.commits).toBe(true);
    expect(
      omahaAcesCommittedReraiseRule(callDecision, plo5Clean.hero, plo5Clean.gs, true).action
    ).toBe('all_in');

    const plo4TripsSuit = preflopReraiseState({
      variant: 'plo4',
      hole: 'AsAh7s2s',
      raises: 3,
      stack: 200,
      others: 400,
    });
    expect(omahaAcesCommittedSpot(plo4TripsSuit.hero, plo4TripsSuit.gs)?.commits).toBe(true);
    expect(
      omahaAcesCommittedReraiseRule(callDecision, plo4TripsSuit.hero, plo4TripsSuit.gs, true).action
    ).toBe('all_in');
  });
});
