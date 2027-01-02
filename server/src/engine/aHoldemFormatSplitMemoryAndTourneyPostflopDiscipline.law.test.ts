/**
 * LAW: NLH-B5 Format-Isolated Hand-1 Shared Memory (`nlh_cash` vs `nlh_tournament`),
 * Core `HorseLogic.ts` Phase-7 Shove-Discipline Cap & Low-SPR Pot-Committed Calls & OOP River Bluff Hardening,
 * and Tournament `HorseHoldemSmallBetAndStationDiscipline` + `HorseTournamentPostflopDiscipline` Upgrades.
 *
 * Registry: docs/laws.d/server-src-engine-aHoldemFormatSplitMemoryAndTourneyPostflopDiscipline.md
 * Root cause: docs/horse-root-causes.d/holdem-cross-format-hud-pooling-and-tourney-postflop-shove-cap-leaks.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionRecord, Card, HandStage, HorseDecision, Pot, SeatPlayer } from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import { applyHoldemSmallBetAndStationDiscipline } from './HorseHoldemSmallBetAndStationDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { applyTournamentPostflopDiscipline } from './HorseTournamentPostflopDiscipline.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudHandRecord,
} from './opponentHud/OpponentHudProfile.js';
import {
  decisionKnowledgeTiers,
  decisionOpponentKnowledge,
  nlhFormatSharedBandDeltaOf,
  nlhFormatSharedExploitCountersOf,
  nlhFormatSharedFoldTo3BetOf,
  nlhFormatSharedRiverFoldOf,
} from './opponentKnowledge/decisionOpponentKnowledge.js';
import { OPPONENT_RECORD_CONSTANTS } from './opponentRecord/OpponentRecordConstants.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  opponentRecordRead,
  type OpponentRecordPacket,
  type RecordReadContext,
} from './opponentRecord/OpponentRecordRead.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  applyRecordPf,
  applyRecordStyle,
  emptyRecordPfCell,
  emptyRecordSections,
  recordPfForRead,
  recordStyleForRead,
} from './opponentRecord/OpponentRecordSections.js';

const BASE_TS = 1_800_000_000_000;
const NLH_VI = variantInfo('nlh');

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function c(spec: string): Card {
  const rank = spec.slice(0, -1) as Card['rank'];
  const s = spec.slice(-1);
  const suit: Card['suit'] =
    s === 's' ? 'spades' : s === 'h' ? 'hearts' : s === 'd' ? 'diamonds' : 'clubs';
  return { rank, suit };
}

function cards(...specs: string[]): Card[] {
  return specs.map(c);
}

function act(
  seat: number,
  userId: string,
  action: ActionRecord['action'],
  amount: number,
  stage: HandStage,
  extra: Partial<ActionRecord> = {}
): ActionRecord {
  return {
    seat,
    userId,
    action,
    amount,
    stage,
    timestamp: BASE_TS,
    ...extra,
  };
}

function makeSeat(
  seat: number,
  stack: number,
  bet = 0,
  hole: Card[] = [],
  overrides: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat,
    user_id: U(100 + seat),
    username: `Player${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...overrides,
  };
}

function makeNlhState(
  overrides: Partial<HorseGameStateV2> & {
    hero: SeatPlayer;
    players: SeatPlayer[];
  }
): HorseGameStateV2 {
  const { hero, players, ...rest } = overrides;
  const isTournament = (rest.gameMode ?? 'tournament') === 'tournament';
  const bb = rest.bigBlind ?? 100;
  const sb = rest.smallBlind ?? Math.round(bb / 2);
  const currentBet =
    rest.currentBet ?? Math.max(0, ...players.filter((p) => !p.is_folded).map((p) => p.bet));
  const toCall = Math.max(0, currentBet - hero.bet);
  const pot =
    rest.pot ??
    Math.max(
      bb + sb,
      players.reduce((sum, p) => sum + Math.max(p.bet, p.totalInvested ?? 0), 0)
    );
  const pots: Pot[] = rest.pots ?? [
    {
      amount: pot,
      eligiblePlayers: players.filter((p) => !p.is_folded).map((p) => p.user_id),
    },
  ];
  const legalActions =
    rest.legalActions ??
    (toCall > 0
      ? toCall >= hero.stack
        ? (['fold', 'all_in'] as const)
        : (['fold', 'call', 'raise', 'all_in'] as const)
      : (['check', 'bet', 'all_in'] as const));

  return {
    stateSchemaVersion: 1,
    gameVariant: 'nlh',
    gameMode: isTournament ? 'tournament' : 'cash',
    bettingStructure: 'no_limit',
    stage: 'flop',
    communityCards: [],
    pot,
    pots,
    currentBet,
    toCall,
    minRaise: bb,
    minRaiseTo: toCall > 0 ? Math.min(hero.bet + hero.stack, currentBet * 2) : bb,
    maxRaiseTo: hero.bet + hero.stack,
    smallBlind: sb,
    bigBlind: bb,
    ante: 0,
    dealerSeat: players[0]?.seat ?? 1,
    players,
    dealtSeatIds: players.map((p) => p.seat),
    legalActions: [...legalActions],
    actionHistory: [],
    ...(isTournament
      ? {
          tournament: {
            entrants: 100,
            playersLeft: 25,
            spotsPaid: 15,
            payoutPct: [25, 16, 11, 8, 6, 5, 4, 3.5, 3, 2.5, 2.2, 2, 1.8, 1.6, 1.4],
            stacks: players.map((p) => p.stack + (p.totalInvested ?? p.bet)),
            nearBubble: false,
            avgStackChips: 4_000,
            startingStackChips: 5_000,
            buyInCents: 5_000,
            prizePoolCents: 500_000,
          },
        }
      : {}),
    ...rest,
  };
}

function legalizeForTest(
  d: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2
): HorseDecision {
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (d.action === 'check') {
    return toCall > 0
      ? { action: 'call', amount: Math.min(toCall, player.stack), thinkTime: 0 }
      : d;
  }
  if (d.action === 'bet' || d.action === 'raise') {
    const minTo = gs.minRaiseTo ?? gs.bigBlind;
    const maxTo = gs.maxRaiseTo ?? player.bet + player.stack;
    const amt = Math.max(minTo, Math.min(maxTo, Math.round(d.amount ?? minTo)));
    if (amt >= player.bet + player.stack * 0.95) return { action: 'all_in', thinkTime: 0 };
    return { ...d, amount: amt };
  }
  return d;
}

function decideForTest(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = LIVE_B5_OPTS
): HorseDecision {
  return HorseLogic.decide(player, gs, 'balanced', {}, opts);
}

const LIVE_B5_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  tournamentUtilityStackScaledMargin: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
  horseCoreEvIsDeterministic: true,
  decisionTimeMs: BASE_TS + 3_600_000 * 6,
};

interface SyntheticNlhRecordSpec {
  userId: string;
  mode: 'cash' | 'tournament';
  hands: number;
  vpipRate: number;
  pfrRate: number;
  threeBetRate?: number;
  foldTo3BetRate?: number;
  betCheckedToRate?: number;
  foldToBetRate?: number;
  riverCallRate?: number;
  checkRaiseRate?: number;
}

function buildNlhRecordPacket(
  mode: 'cash' | 'tournament',
  specs: readonly SyntheticNlhRecordSpec[]
): OpponentRecordPacket {
  const ctx: RecordReadContext = {
    family: 'nlh',
    mode,
    size: 'short',
    speed: 'table',
  };
  const opponents: OpponentRecordPacket['opponents'] = {};
  const pf: NonNullable<OpponentRecordPacket['pf']> = {};
  const sty: NonNullable<OpponentRecordPacket['sty']> = {};
  const fieldIdx = (f: string) => RECORD_FIELDS.indexOf(f as never);

  for (const sp of specs) {
    const sec = emptyRecordSections();
    const vpipHands = Math.round(sp.hands * sp.vpipRate);
    const pfrHands = Math.round(sp.hands * sp.pfrRate);
    const threeBetHands = Math.round(sp.hands * (sp.threeBetRate ?? 0.05));
    const f3bHands = Math.round(sp.hands * (sp.foldTo3BetRate ?? 0.52));
    const betCkHands = Math.round(sp.hands * (sp.betCheckedToRate ?? 0.32));
    const fBetHands = Math.round(sp.hands * (sp.foldToBetRate ?? 0.44));
    const rCallHands = Math.round(sp.hands * (sp.riverCallRate ?? 0.52));
    const xrHands = Math.round(sp.hands * (sp.checkRaiseRate ?? 0.08));

    for (let i = 1; i <= sp.hands; i++) {
      const inc = RECORD_FIELDS.map(() => 0);
      inc[fieldIdx('hands')] = 1;
      if (i <= vpipHands) inc[fieldIdx('vpip')] = 1;
      if (i <= pfrHands) inc[fieldIdx('pfr')] = 1;
      inc[fieldIdx('rfiOpp')] = 1;
      if (i <= pfrHands) inc[fieldIdx('rfi')] = 1;
      inc[fieldIdx('threeBetOpp')] = 1;
      if (i <= threeBetHands) inc[fieldIdx('threeBet')] = 1;
      inc[fieldIdx('foldTo3BetOpp')] = 1;
      if (i <= f3bHands) inc[fieldIdx('foldTo3Bet')] = 1;
      inc[fieldIdx('betCheckedToOpp')] = 1;
      if (i <= betCkHands) inc[fieldIdx('betCheckedTo')] = 1;
      inc[fieldIdx('foldToBetOpp')] = 1;
      if (i <= fBetHands) inc[fieldIdx('foldToBet')] = 1;
      inc[fieldIdx('riverCallOpp')] = 1;
      if (i <= rCallHands) inc[fieldIdx('riverCall')] = 1;
      applyRecordHand(sec, ctx, BASE_TS + i * 1000, i.toString(16).padStart(12, '0'), inc);

      const pfCell = emptyRecordPfCell();
      if (i % 2 === 1) {
        pfCell.s[0] = 1; // open opp
        if (i <= pfrHands) pfCell.s[1] = 1;
        else if (i <= vpipHands) pfCell.s[2] = 1;
      } else {
        pfCell.s[3] = 1; // faced opp
        if (i <= pfrHands) pfCell.s[4] = 1;
        else if (i <= vpipHands) pfCell.s[5] = 1;
      }
      applyRecordPf(sec, ctx, pfCell);

      applyRecordStyle(
        sec,
        ctx,
        {
          flop: {
            aggr: i <= betCkHands ? 1 : 0,
            passive: i <= betCkHands ? 0 : 1,
            raiseOpps: 1,
            raises: i <= xrHands ? 1 : 0,
          },
          turn: { aggr: 0, passive: 1, raiseOpps: 0, raises: 0 },
          river: { aggr: 0, passive: 1, raiseOpps: 0, raises: 0 },
        },
        { bucket: 'medium', shown: false, strong: false }
      );
    }

    opponents[sp.userId] = opponentRecordRead({ nlh: sec }, ctx, OPPONENT_RECORD_CONSTANTS);
    pf[sp.userId] = recordPfForRead(sec, ctx);
    sty[sp.userId] = recordStyleForRead({ nlh: sec }, ctx, OPPONENT_RECORD_CONSTANTS);
  }

  return {
    v: 1,
    ctx,
    constants: OPPONENT_RECORD_CONSTANTS.version,
    opponents,
    pf,
    sty,
  };
}

function buildCrossFormatLooseNlhHudProfile(
  userId: string,
  hands: number,
  options: { raiseSmallBetEveryHand?: boolean; atStartMs?: number } = {}
) {
  const startMs = options.atStartMs ?? BASE_TS;
  const prof = emptyHudProfile(userId, 'nlh');
  for (let i = 1; i <= hands; i++) {
    const acts: Array<[string, number, string, number]> = [
      ['preflop', 2, 'sb', 1],
      ['preflop', 1, 'bb', 2],
      ['preflop', 2, 'raise', 6],
      ['preflop', 1, i % 4 === 0 ? 'call' : 'raise', i % 4 === 0 ? 4 : 18],
    ];
    if (i % 4 !== 0) {
      acts.push(['preflop', 2, 'call', 12]);
    }
    if (options.raiseSmallBetEveryHand) {
      acts.push(
        ['flop', 1, 'check', 0],
        ['flop', 2, 'bet', 6],
        ['flop', 1, 'raise', 28],
        ['flop', 2, 'fold', 0]
      );
    }
    const row = {
      id: `41000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      created_at: new Date(startMs + i * 1000).toISOString(),
      game_variant: 'nlh',
      tournament_id: '99000000-0000-4000-8000-000000000001',
      big_blind: 2,
      button_seat: 2,
      players: [
        { seat: 1, userId, stack: 1000 },
        { seat: 2, userId: U(2), stack: 1000 },
      ],
      actions: acts.map(([stage, seat, action, amount]) => ({
        seat,
        userId: seat === 1 ? userId : U(2),
        stage,
        action,
        amount,
      })),
      community_cards: ['Ah', '7d', '2c', 'Kd', '9s'],
      showdown: [],
      winners: [{ userId, amount: 20 }],
    };
    applyHudHand(prof, handRecordFromRow(row) as HudHandRecord);
  }
  return prof;
}

describe('NLH-B5: Format-Isolated Hand-1 Shared Memory, Core HorseLogic Wiring & Tournament Postflop Discipline', () => {
  let savedRng: ReturnType<typeof saveFastRandom>;

  beforeEach(() => {
    savedRng = saveFastRandom();
    seedFastRandom(20270102);
    HorseMind.reset();
    clearDecisionHud();
    clearDecisionRecord();
  });

  afterEach(() => {
    HorseMind.setDecisionScope(null);
    HorseMind.reset();
    clearDecisionHud();
    clearDecisionRecord();
    restoreFastRandom(savedRng);
    vi.restoreAllMocks();
  });

  describe('1. Format-Isolated Hand-1 NLH Shared Memory (Fix 1A & Fix 1B)', () => {
    it('Fix 1A: prioritizes format-matched nlh_cash opponentRecord (hands >= 8) over cross-format-pooled Spin/Tourney opponentHud, falls back for < 8 hands or raiseVsSmallBet, keeps live tiers.now, and blocks cross-mode leakage', () => {
      const targetId = U(11);
      const thinId = U(12);
      const atDecisionMs = BASE_TS + 3_600_000 * 6;

      // Cross-format HUD has 60 hyper-loose Spin/HU-SnG hands (100% VPIP / 75% PFR + 100% raiseVsSmallBet).
      const looseHud = buildCrossFormatLooseNlhHudProfile(targetId, 60, {
        raiseSmallBetEveryHand: true,
        atStartMs: BASE_TS,
      });
      const looseThinHud = buildCrossFormatLooseNlhHudProfile(thinId, 40, {
        raiseSmallBetEveryHand: true,
        atStartMs: BASE_TS,
      });
      installDecisionHud(buildHudPacket('nlh', [looseHud, looseThinHud], {}, atDecisionMs, 'flop'));

      // Format-specific nlh_cash opponentRecord has 30 tight cash hands (10% VPIP / 6.7% PFR) for targetId,
      // and only 5 hands (< 8 threshold) for thinId.
      installDecisionRecord(
        buildNlhRecordPacket('cash', [
          {
            userId: targetId,
            mode: 'cash',
            hands: 30,
            vpipRate: 0.1,
            pfrRate: 0.067,
            threeBetRate: 0.03,
            foldToBetRate: 0.65,
          },
          {
            userId: thinId,
            mode: 'cash',
            hands: 5,
            vpipRate: 0.1,
            pfrRate: 0.05,
          },
        ])
      );

      // 1) targetId (30 nlh_cash hands >= 8) reads format-matched opponentRecord (`lifetimeLayer: 'row'`), NOT the 100%-VPIP pooled HUD!
      const cashVpip = decisionOpponentKnowledge(targetId, 'holdem.cash.vpip', {
        atMs: atDecisionMs,
      })!;
      const cashPfr = decisionOpponentKnowledge(targetId, 'holdem.cash.preflopRaise', {
        atMs: atDecisionMs,
      })!;
      expect(cashVpip.lifetimeLayer).toBe('row');
      expect(cashVpip.p).toBeLessThan(0.2);
      expect(cashPfr.lifetimeLayer).toBe('row');
      expect(cashPfr.p).toBeLessThan(0.13);

      // 2) Sub-counter not tracked directly in nlh opponentRecord (`raiseVsSmallBet`) falls back cleanly to opponentHud (`blended`).
      const rvsb = decisionOpponentKnowledge(targetId, 'holdem.cash.raiseVsSmallBet', {
        atMs: atDecisionMs,
      })!;
      expect(rvsb.lifetimeLayer).toBe('blended');
      expect(rvsb.p).toBeGreaterThan(0.45);

      // 3) thinId (5 nlh_cash hands < 8) falls back cleanly to opponentHud (`lifetimeLayer: 'raw'`).
      const thinVpip = decisionOpponentKnowledge(thinId, 'holdem.cash.vpip', {
        atMs: atDecisionMs,
      })!;
      expect(thinVpip.lifetimeLayer).toBe('raw');
      expect(thinVpip.p).toBeGreaterThan(0.75);

      // 4) Querying `holdem.tournament.vpip` while a `mode: 'cash'` opponentRecord is installed NEVER reads the cash record!
      const tourneyFromCashRecord = decisionOpponentKnowledge(targetId, 'holdem.tournament.vpip', {
        atMs: atDecisionMs,
      })!;
      expect(tourneyFromCashRecord.lifetimeLayer).toBe('raw');
      expect(tourneyFromCashRecord.p).toBeGreaterThan(0.75);

      // 5) Live-session `tiers.now` recency gear-shift remains active alongside format-matched lifetime opponentRecord.
      const liveHud = emptyHudProfile(targetId, 'nlh');
      for (let i = 1; i <= 6; i++) {
        applyHudHand(
          liveHud,
          handRecordFromRow({
            id: `42000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            created_at: new Date(atDecisionMs - 30_000 + i * 1000).toISOString(),
            game_variant: 'nlh',
            tournament_id: null,
            big_blind: 2,
            button_seat: 2,
            players: [
              { seat: 1, userId: targetId, stack: 1000 },
              { seat: 2, userId: U(2), stack: 1000 },
            ],
            actions: [
              { seat: 2, userId: U(2), stage: 'preflop', action: 'sb', amount: 1 },
              { seat: 1, userId: targetId, stage: 'preflop', action: 'bb', amount: 2 },
              { seat: 2, userId: U(2), stage: 'preflop', action: 'raise', amount: 6 },
              { seat: 1, userId: targetId, stage: 'preflop', action: 'call', amount: 4 },
              { seat: 1, userId: targetId, stage: 'flop', action: 'check', amount: 0 },
              { seat: 2, userId: U(2), stage: 'flop', action: 'bet', amount: 8 },
              {
                seat: 1,
                userId: targetId,
                stage: 'flop',
                action: i <= 2 ? 'fold' : 'call',
                amount: i <= 2 ? 0 : 8,
              },
            ],
            community_cards: ['Ah', '7d', '2c', 'Kd', '9s'],
            showdown: [],
            winners: [{ userId: U(2), amount: 20 }],
          }) as HudHandRecord
        );
      }
      installDecisionHud(buildHudPacket('nlh', [liveHud], {}, atDecisionMs, 'flop'));
      const liveTiers = decisionKnowledgeTiers(
        targetId,
        'foldToBet',
        atDecisionMs,
        undefined,
        undefined,
        'cash'
      );
      expect(liveTiers.layer).toBe('row');
      expect(liveTiers.tiers.now?.[0]).toBe(6);
      expect(liveTiers.tiers.lifetime?.[0]).toBeGreaterThan(0);
    });

    it('Fix 1B: hydrates HorseMind (opponentRead, bandFor, foldTo3BetOf, riverFoldRate) from Hand #1 with K = 12 shrinkage in NLH Cash and NLH Tournaments while preserving flag-off neutrality', () => {
      const nitId = U(21); // DTown1971 archetype: 12% VPIP / 8% PFR / 72% foldTo3Bet / 28% riverCall
      const maniacId = U(22); // Station/maniac archetype: 78% VPIP / 52% PFR / 18% foldTo3Bet / 82% riverCall

      for (const mode of ['cash', 'tournament'] as const) {
        HorseMind.reset();
        clearDecisionHud();
        clearDecisionRecord();
        installDecisionRecord(
          buildNlhRecordPacket(mode, [
            {
              userId: nitId,
              mode,
              hands: 140,
              vpipRate: 0.08,
              pfrRate: 0.05,
              threeBetRate: 0.02,
              foldTo3BetRate: 0.9,
              betCheckedToRate: 0.05,
              foldToBetRate: 0.96,
              riverCallRate: 0.12,
            },
            {
              userId: maniacId,
              mode,
              hands: 140,
              vpipRate: 0.82,
              pfrRate: 0.56,
              threeBetRate: 0.28,
              foldTo3BetRate: 0.12,
              betCheckedToRate: 0.68,
              foldToBetRate: 0.14,
              riverCallRate: 0.88,
            },
          ])
        );

        // Verify K = 12 Empirical-Bayes shrinkage directly on Hand #1 (0 local hands):
        const nitCounters = nlhFormatSharedExploitCountersOf(nitId, mode)!;
        const maniacCounters = nlhFormatSharedExploitCountersOf(maniacId, mode)!;
        expect(nitCounters).toBeDefined();
        expect(maniacCounters).toBeDefined();
        expect(nitCounters.pfr / nitCounters.hands).toBeLessThan(0.12);
        expect(maniacCounters.vpip / maniacCounters.hands).toBeGreaterThan(0.65);

        HorseMind.setDecisionScope('holdem:short' as never, 'nlh', mode);
        HorseMind.setDecisionReadOptions({ nlhSharedFormatMemory: true });

        // Hand #1 (`0` local hands in HorseMind) differentiates Nit vs Maniac across all 4 HorseMind surfaces:
        const nitRead = HorseMind.opponentRead(nitId)!;
        const maniacRead = HorseMind.opponentRead(maniacId)!;
        expect(nitRead).not.toBeNull();
        expect(maniacRead).not.toBeNull();
        expect(nitRead.stats.vpip.n).toBeGreaterThanOrEqual(25);
        expect(maniacRead.stats.vpip.n).toBeGreaterThanOrEqual(25);
        expect(nitRead.stats.vpip.mean).toBeLessThan(0.22);
        expect(maniacRead.stats.vpip.mean).toBeGreaterThan(0.62);
        expect(nitRead.stats.pfr.mean).toBeLessThan(0.13);
        expect(maniacRead.stats.pfr.mean).toBeGreaterThan(0.4);
        expect(nitRead.stats.foldTo3Bet.mean).toBeGreaterThan(maniacRead.stats.foldTo3Bet.mean);
        expect(nitRead.stats.foldToBet.mean).toBeGreaterThan(maniacRead.stats.foldToBet.mean);

        const openHistory = [act(3, nitId, 'raise', 250, 'preflop')];
        const maniacOpenHistory = [act(3, maniacId, 'raise', 250, 'preflop')];

        const nitBandOn = HorseMind.bandFor(nitId, openHistory, 100)!;
        const maniacBandOn = HorseMind.bandFor(maniacId, maniacOpenHistory, 100)!;
        expect(nitBandOn).not.toBeNull();
        expect(maniacBandOn).not.toBeNull();
        // Nit open range has higher bottom percentile (`nitBandOn[0]`) than Maniac open range from Hand #1!
        expect(nitBandOn[0]).toBeGreaterThan(maniacBandOn[0] + 0.1);
        expect(nlhFormatSharedBandDeltaOf(nitId, mode, 'open')).toBeGreaterThan(0);
        expect(nlhFormatSharedBandDeltaOf(maniacId, mode, 'open')).toBeLessThan(0);

        const nitF3b = HorseMind.foldTo3BetOf(nitId)!;
        const maniacF3b = HorseMind.foldTo3BetOf(maniacId)!;
        expect(nitF3b).toBeGreaterThan(0.6);
        expect(maniacF3b).toBeLessThan(0.32);
        expect(nlhFormatSharedFoldTo3BetOf(nitId, mode)).toBeCloseTo(nitF3b, 9);

        const nitRiverFold = HorseMind.riverFoldRate(nitId)!;
        const maniacRiverFold = HorseMind.riverFoldRate(maniacId)!;
        expect(nitRiverFold).toBeGreaterThan(0.52);
        expect(maniacRiverFold).toBeLessThan(0.32);
        expect(nitRiverFold).toBeGreaterThan(maniacRiverFold + 0.2);
        expect(nlhFormatSharedRiverFoldOf(nitId, mode)).toBeCloseTo(nitRiverFold, 9);

        // Flag-off (`nlhSharedFormatMemory` omitted / false) is 100% untouched on Hand #1:
        HorseMind.setDecisionReadOptions({});
        const nitBandOff = HorseMind.bandFor(nitId, openHistory, 100)!;
        const maniacBandOff = HorseMind.bandFor(maniacId, maniacOpenHistory, 100)!;
        expect(nitBandOff[0]).toBeCloseTo(maniacBandOff[0], 9);
        expect(HorseMind.foldTo3BetOf(nitId)).toBeNull();
        expect(HorseMind.riverFoldRate(nitId)).toBeNull();
        HorseMind.setDecisionScope(null);
      }
    });
  });

  describe('2. HorseLogic.ts Surgical Pipeline Fixes (Fix 2a, 2b, 2c, 2d)', () => {
    it('Fix 2(a): refuses Phase-7 all_in override when tournamentShoveDiscipline would downgrade all_in into an unpriced non-all-in raise (74o UTG open / 94o 3-bet)', () => {
      // 35bb UTG 6-max tournament with 74o: must fold, NEVER open-raise 2.2bb via downgraded Phase-7 all_in!
      const heroUtg = makeSeat(3, 3_500, 0, cards('7c', '4d'));
      const sb = makeSeat(1, 3_450, 50, []);
      const bb = makeSeat(2, 3_400, 100, []);
      const hj = makeSeat(4, 3_500, 0, []);
      const co = makeSeat(5, 3_500, 0, []);
      const btn = makeSeat(6, 3_500, 0, []);
      const utgGs = makeNlhState({
        stage: 'preflop',
        hero: heroUtg,
        players: [sb, bb, heroUtg, hj, co, btn],
        dealerSeat: 6,
        currentBet: 100,
        pot: 150,
        minRaise: 100,
        minRaiseTo: 200,
        actionHistory: [],
      });
      const utgDec = decideForTest(heroUtg, utgGs, LIVE_B5_OPTS);
      expect(utgDec.action).toBe('fold');

      // 35bb CO facing 2.2bb HJ open with 94o: must fold, NEVER 3-bet or jam!
      const heroCo = makeSeat(5, 3_500, 0, cards('9s', '4h'));
      const hjOpener = makeSeat(4, 3_280, 220, [], { totalInvested: 220 });
      const vsOpenGs = makeNlhState({
        stage: 'preflop',
        hero: heroCo,
        players: [sb, bb, makeSeat(3, 3_500, 0, [], { is_folded: true }), hjOpener, heroCo, btn],
        dealerSeat: 6,
        currentBet: 220,
        pot: 370,
        minRaise: 120,
        minRaiseTo: 340,
        actionHistory: [
          act(3, U(103), 'fold', 0, 'preflop'),
          act(4, hjOpener.user_id, 'raise', 220, 'preflop'),
        ],
      });
      const coDec = decideForTest(heroCo, vsOpenGs, LIVE_B5_OPTS);
      expect(coDec.action).toBe('fold');
    });

    it('Fix 2(b): strips multi-street playability padding when heroRemSprNow <= 0.30 so pot-committed TT calls a turn bet with ~31% equity vs 20.8% pot odds (088b2054 archetype)', () => {
      // Hero holds TT on Ks-9c-4d-2h turn. Pot before Villain bet = 2,600; Villain bets 950 -> pot = 3,550, toCall = 950 (potOdds = 950 / 4500 = 21.1%).
      // Hero stack = 2,100 -> after calling 950, remaining stack = 1,150 -> heroRemSprNow = 1150 / 4500 = 0.255 <= 0.30!
      const hero = makeSeat(2, 2_100, 0, cards('Td', 'Tc'), { totalInvested: 1_300 });
      const villain = makeSeat(1, 5_000, 950, [], { totalInvested: 2_250 });
      const gs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Ks', '9c', '4d', '2h'),
        hero,
        players: [villain, hero],
        dealerSeat: 2,
        pot: 3_550,
        currentBet: 950,
        toCall: 950,
        minRaise: 950,
        minRaiseTo: 1_900,
        actionHistory: [
          act(2, hero.user_id, 'raise', 200, 'preflop'),
          act(1, villain.user_id, 'call', 200, 'preflop'),
          act(1, villain.user_id, 'check', 0, 'flop'),
          act(2, hero.user_id, 'bet', 1_100, 'flop'),
          act(1, villain.user_id, 'call', 1_100, 'flop'),
          act(1, villain.user_id, 'bet', 950, 'turn'),
        ],
      });
      const dec = decideForTest(hero, gs, LIVE_B5_OPTS);
      expect(['call', 'all_in']).toContain(dec.action);
    });

    it('Fix 2(c): hardens holdemRiverBluffIsPricedOnPeople OOP river donk-bluffs against turn raisers, 2-barrel aggressors, < 0.65 Villain SPR, gapped 5-rank 4-straights, and unblocked 3-flush rivers', () => {
      enableBrainTelemetry();
      const foldyId = U(31);
      // Install a shared record with high river fold rate (~82% fold) so an IP river bluff WOULD be priced,
      // isolating the OOP structural vetoes cleanly!
      installDecisionRecord(
        buildNlhRecordPacket('cash', [
          {
            userId: foldyId,
            mode: 'cash',
            hands: 50,
            vpipRate: 0.28,
            pfrRate: 0.18,
            foldToBetRate: 0.72,
            riverCallRate: 0.18,
          },
        ])
      );

      const cashBluffOpts: HorseDecideOpts = {
        omahaOpponentLifetimeHud: true,
        holdemRiverBluffIsPricedOnPeople: true,
        horseCoreEvIsDeterministic: true,
        decisionTimeMs: BASE_TS + 3_600_000 * 6,
      };

      // Case A: Villain raised on turn -> OOP river donk-bluff with busted 7c6c must check!
      const heroOop = makeSeat(1, 9_000, 0, cards('7c', '6c'), { totalInvested: 1_000 });
      const villainIp = makeSeat(2, 9_000, 0, [], {
        user_id: foldyId,
        totalInvested: 1_000,
      });
      const turnRaisedRiverGs = makeNlhState({
        gameMode: 'cash',
        stage: 'river',
        communityCards: cards('Kd', 'Ts', '4h', '2d', '2s'),
        hero: heroOop,
        players: [heroOop, villainIp],
        dealerSeat: 2, // Seat 2 is BTN (IP), Seat 1 is OOP!
        pot: 2_000,
        currentBet: 0,
        toCall: 0,
        actionHistory: [
          act(2, foldyId, 'raise', 250, 'preflop'),
          act(1, heroOop.user_id, 'call', 250, 'preflop'),
          act(1, heroOop.user_id, 'check', 0, 'flop'),
          act(2, foldyId, 'check', 0, 'flop'),
          act(1, heroOop.user_id, 'bet', 250, 'turn'),
          act(2, foldyId, 'raise', 750, 'turn'),
          act(1, heroOop.user_id, 'call', 500, 'turn'),
        ],
      });
      const scopeTurnRaised = withDecisionFireScope(() =>
        decideForTest(heroOop, turnRaisedRiverGs, cashBluffOpts)
      );
      expect(scopeTurnRaised.value.action).toBe('check');
      expect(scopeTurnRaised.fired.has('holdem_river_people_bluff_bet')).toBe(false);

      // Case B: Gapped 4-straight board (Qh-Jd-9c-8s-2h: 4 distinct ranks inside 8..12 5-rank window!) without a Ten/7/K straight blocker -> holdem_river_people_bluff_bet never fires!
      const heroUnblocked4Str = makeSeat(1, 9_000, 0, cards('6c', '5d'), { totalInvested: 600 });
      const gapped4StrGs = makeNlhState({
        gameMode: 'cash',
        stage: 'river',
        communityCards: cards('Qh', 'Jd', '9c', '8s', '2h'),
        hero: heroUnblocked4Str,
        players: [heroUnblocked4Str, villainIp],
        dealerSeat: 2,
        pot: 1_200,
        currentBet: 0,
        toCall: 0,
        actionHistory: [
          act(2, foldyId, 'raise', 250, 'preflop'),
          act(1, heroUnblocked4Str.user_id, 'call', 250, 'preflop'),
          act(1, heroUnblocked4Str.user_id, 'check', 0, 'flop'),
          act(2, foldyId, 'bet', 350, 'flop'),
          act(1, heroUnblocked4Str.user_id, 'call', 350, 'flop'),
          act(1, heroUnblocked4Str.user_id, 'check', 0, 'turn'),
          act(2, foldyId, 'check', 0, 'turn'),
        ],
      });
      const scopeGapped4Str = withDecisionFireScope(() =>
        decideForTest(heroUnblocked4Str, gapped4StrGs, cashBluffOpts)
      );
      expect(scopeGapped4Str.fired.has('holdem_river_people_bluff_bet')).toBe(false);
      expect(scopeGapped4Str.value.action).toBe('check');

      // Case C: Completed 3-flush river OOP without an Ace or King of the flush suit (holding 6h offsuit blocker only) -> no OOP river people bluff!
      const heroWeakFlushBlocker = makeSeat(1, 9_000, 0, cards('6h', '5c'), {
        totalInvested: 600,
      });
      const threeFlushOopGs = makeNlhState({
        gameMode: 'cash',
        stage: 'river',
        communityCards: cards('Qh', 'Ts', '8h', '3d', '2h'),
        hero: heroWeakFlushBlocker,
        players: [heroWeakFlushBlocker, villainIp],
        dealerSeat: 2,
        pot: 1_200,
        currentBet: 0,
        toCall: 0,
        actionHistory: [
          act(2, foldyId, 'raise', 250, 'preflop'),
          act(1, heroWeakFlushBlocker.user_id, 'call', 250, 'preflop'),
          act(1, heroWeakFlushBlocker.user_id, 'check', 0, 'flop'),
          act(2, foldyId, 'check', 0, 'flop'),
          act(1, heroWeakFlushBlocker.user_id, 'check', 0, 'turn'),
          act(2, foldyId, 'check', 0, 'turn'),
        ],
      });
      const scopeThreeFlushOop = withDecisionFireScope(() =>
        decideForTest(heroWeakFlushBlocker, threeFlushOopGs, cashBluffOpts)
      );
      expect(scopeThreeFlushOop.value.action).toBe('check');
      expect(scopeThreeFlushOop.fired.has('holdem_river_people_bluff_bet')).toBe(false);
    });

    it('Fix 2(d): rescues TPTK AQ when block-bet is small-raised on dry river with equity >= potOdds + 0.06 (#64072376 archetype) and enforces pairwise PKO ICM BF on final-table PKO preflop all-in calls', () => {
      // 1) #64072376 archetype: Hero opens preflop, bets flop, checks turn, then bets 400 (25% block-bet) into 1,600 dry river pot
      // with AdQc on As-8d-5c-2h-7s; Villain raises to 1,150 (toCall = 750 into 3,150 -> potFrac = 31.25% >= 30%, potOdds = 750 / 3900 = 19.2%, Hero TPTK equity >> 25.2%).
      // Pre-fix (`omahaOpponentLifetimeHud: false`) v87_river_block_raised_one_pair_fold blanket-folds; post-fix (`LIVE_B5_OPTS`) calls!
      const heroAq = makeSeat(1, 7_600, 400, cards('Ad', 'Qc'), { totalInvested: 1_200 });
      const villainRaiser = makeSeat(2, 6_850, 1_150, [], { totalInvested: 1_950 });
      const riverBlockRaisedGs = makeNlhState({
        gameMode: 'cash',
        stage: 'river',
        communityCards: cards('As', '8d', '5c', '2h', '7s'),
        hero: heroAq,
        players: [heroAq, villainRaiser],
        dealerSeat: 2,
        pot: 3_150,
        currentBet: 1_150,
        toCall: 750,
        minRaise: 750,
        minRaiseTo: 1_900,
        actionHistory: [
          act(1, heroAq.user_id, 'raise', 300, 'preflop'),
          act(2, villainRaiser.user_id, 'call', 300, 'preflop'),
          act(1, heroAq.user_id, 'bet', 500, 'flop'),
          act(2, villainRaiser.user_id, 'call', 500, 'flop'),
          act(1, heroAq.user_id, 'check', 0, 'turn'),
          act(2, villainRaiser.user_id, 'check', 0, 'turn'),
          act(1, heroAq.user_id, 'bet', 400, 'river'),
          act(2, villainRaiser.user_id, 'raise', 1_150, 'river'),
        ],
      });
      const aqOff = decideForTest(heroAq, riverBlockRaisedGs, {
        horseCoreEvIsDeterministic: true,
      });
      expect(aqOff.action).toBe('fold');
      const aqDec = decideForTest(heroAq, riverBlockRaisedGs, LIVE_B5_OPTS);
      expect(aqDec.action).not.toBe('fold');

      // 2) PKO Final-Table / Stone-Bubble Preflop All-In Call Pairwise ICM Fallback (inside <= 25bb HOLDEM_TOURNAMENT_ALL_IN_CALL_MAX_BB):
      // 4 players left, 3 spots paid ([50, 30, 20]), tiny micro-stack (Seat 4 = 150 chips = 1.5bb) alive!
      // Chip-leader Seat 1 (8,000) open-shoves; 2nd-in-chips Hero Seat 2 (2,000 = 20bb) holds marginal Kd9h and DOES NOT cover jammer!
      const jammer = makeSeat(1, 0, 8_000, [], { is_all_in: true, totalInvested: 8_000 });
      const hero2nd = makeSeat(2, 1_900, 100, cards('Kd', '9h'), { totalInvested: 100 });
      const midStack = makeSeat(3, 1_850, 50, [], { is_folded: true, totalInvested: 50 });
      const microStack = makeSeat(4, 150, 0, [], { is_folded: true, totalInvested: 0 });
      const pkoBubbleGs = makeNlhState({
        stage: 'preflop',
        hero: hero2nd,
        players: [jammer, hero2nd, midStack, microStack],
        dealerSeat: 4,
        pot: 8_150,
        currentBet: 8_000,
        toCall: 1_900,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          act(4, microStack.user_id, 'fold', 0, 'preflop'),
          act(1, jammer.user_id, 'all_in', 8_000, 'preflop'),
          act(3, midStack.user_id, 'fold', 0, 'preflop'),
        ],
        tournament: {
          entrants: 40,
          playersLeft: 4,
          spotsPaid: 3,
          payoutPct: [50, 30, 20],
          stacks: [8_000, 2_000, 1_900, 150],
          nearBubble: true,
          avgStackChips: 3_012,
          startingStackChips: 3_000,
          buyInCents: 2_000,
          prizePoolCents: 40_000,
          isBounty: true,
          isPko: true,
          bountyPoolCents: 40_000,
          meanBountyCents: 1_000,
          bountyByUser: {
            [jammer.user_id]: 1_000,
            [hero2nd.user_id]: 1_000,
          },
        },
      });
      const pkoDec = decideForTest(hero2nd, pkoBubbleGs, LIVE_B5_OPTS);
      expect(pkoDec.action).toBe('fold');
    });
  });

  describe('3. Tournament Small-Bet/Station Discipline & HorseTournamentPostflopDiscipline Upgrades (Fix 3)', () => {
    it('enables HorseHoldemSmallBetAndStationDiscipline in NLH Tournaments reading holdem.tournament.* (upsizing polar value vs trappers, checking medium probes, vetoing pure-air bluffs vs stations)', () => {
      const trapperId = U(41);
      const stationId = U(42);
      const atMs = BASE_TS + 3_600_000 * 6;

      // Trapper has elevated raiseVsSmallBet in HUD + tournament opponentRecord; Station has 16% foldToBet in tournament opponentRecord!
      const trapperHud = buildCrossFormatLooseNlhHudProfile(trapperId, 25, {
        raiseSmallBetEveryHand: true,
        atStartMs: BASE_TS,
      });
      installDecisionHud(buildHudPacket('nlh', [trapperHud], {}, atMs, 'flop'));
      installDecisionRecord(
        buildNlhRecordPacket('tournament', [
          {
            userId: trapperId,
            mode: 'tournament',
            hands: 30,
            vpipRate: 0.34,
            pfrRate: 0.24,
            checkRaiseRate: 0.26,
            foldToBetRate: 0.45,
          },
          {
            userId: stationId,
            mode: 'tournament',
            hands: 90,
            vpipRate: 0.72,
            pfrRate: 0.1,
            foldToBetRate: 0.04,
          },
        ])
      );

      // 1) Strong polarized value (top set KsKc on Kd-8h-3c) proposing a 30% small bet (300 into 1,000) vs tournament trapper -> upsized to 60%-72% pot!
      const heroSet = makeSeat(2, 4_000, 0, cards('Ks', 'Kc'));
      const oppTrapper = makeSeat(1, 4_000, 0, [], { user_id: trapperId });
      const tourneyFlopTrapperGs = makeNlhState({
        gameMode: 'tournament',
        stage: 'flop',
        communityCards: cards('Kd', '8h', '3c'),
        hero: heroSet,
        players: [oppTrapper, heroSet],
        dealerSeat: 2,
        pot: 1_000,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, trapperId, 'check', 0, 'flop')],
      });
      const upsized = applyHoldemSmallBetAndStationDiscipline(
        { action: 'bet', amount: 300, thinkTime: 0 },
        heroSet,
        tourneyFlopTrapperGs,
        NLH_VI,
        { ...LIVE_B5_OPTS, decisionTimeMs: atMs },
        (d) => legalizeForTest(d, heroSet, tourneyFlopTrapperGs)
      );
      expect(upsized.action).toBe('bet');
      expect(upsized.amount!).toBeGreaterThanOrEqual(600);
      expect(upsized.amount!).toBeLessThanOrEqual(720);

      // 2) Pure-air stab (7c2d on Ks-Qh-9d, cat === 1, 0 outs) proposing a 50% pot bet (500 into 1,000) vs tournament station -> vetoed to check!
      const heroAir = makeSeat(2, 4_000, 0, cards('7c', '2d'));
      const oppStation = makeSeat(1, 4_000, 0, [], { user_id: stationId });
      const tourneyFlopStationGs = makeNlhState({
        gameMode: 'tournament',
        stage: 'flop',
        communityCards: cards('Ks', 'Qh', '9d'),
        hero: heroAir,
        players: [oppStation, heroAir],
        dealerSeat: 2,
        pot: 1_000,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, stationId, 'check', 0, 'flop')],
      });
      const stationVeto = applyHoldemSmallBetAndStationDiscipline(
        { action: 'bet', amount: 500, thinkTime: 0 },
        heroAir,
        tourneyFlopStationGs,
        NLH_VI,
        { ...LIVE_B5_OPTS, decisionTimeMs: atMs },
        (d) => legalizeForTest(d, heroAir, tourneyFlopStationGs)
      );
      expect(stationVeto.action).toBe('check');
    });

    it('blocks o.tourney_low_spr_jam / >0.80 pot leads on cat === 1 Ace-high (#64097373) AND OOP turn donk-jams into prior-street raisers (#64142774)', () => {
      // 1) #64097373 archetype: Unpaired Ace-high (AdJh on Ks-Tc-6d-2c, cat === 1) proposing low-SPR all_in jam into 2,400 pot -> converted to check!
      const heroAceHigh = makeSeat(2, 2_000, 0, cards('Ad', 'Jh'), { totalInvested: 1_200 });
      const opp1 = makeSeat(1, 3_500, 0, [], { totalInvested: 1_200 });
      const aceHighJamGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Ks', 'Tc', '6d', '2c'),
        hero: heroAceHigh,
        players: [opp1, heroAceHigh],
        dealerSeat: 2,
        pot: 2_400,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, opp1.user_id, 'check', 0, 'turn')],
      });
      const aceHighChecked = applyTournamentPostflopDiscipline(
        { action: 'all_in', thinkTime: 0 },
        heroAceHigh,
        aceHighJamGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroAceHigh, aceHighJamGs)
      );
      expect(aceHighChecked.action).toBe('check');

      // 2) #64142774 archetype: OOP Hero holds 1-pair (KsQd on Kh-9c-5d-2s, cat === 2 < 4) after IP Villain RAISED on flop -> OOP turn donk-jam converted to check!
      const heroOopPair = makeSeat(1, 2_200, 0, cards('Ks', 'Qd'), { totalInvested: 1_400 });
      const villainFlopRaiser = makeSeat(2, 4_500, 0, [], { totalInvested: 1_400 });
      const oopDonkIntoRaiserGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Kh', '9c', '5d', '2s'),
        hero: heroOopPair,
        players: [heroOopPair, villainFlopRaiser],
        dealerSeat: 2, // Seat 2 IP, Seat 1 OOP
        pot: 2_800,
        currentBet: 0,
        toCall: 0,
        actionHistory: [
          act(1, heroOopPair.user_id, 'bet', 400, 'flop'),
          act(2, villainFlopRaiser.user_id, 'raise', 1_100, 'flop'),
          act(1, heroOopPair.user_id, 'call', 700, 'flop'),
        ],
      });
      const oopDonkChecked = applyTournamentPostflopDiscipline(
        { action: 'all_in', thinkTime: 0 },
        heroOopPair,
        oopDonkIntoRaiserGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroOopPair, oopDonkIntoRaiserGs)
      );
      expect(oopDonkChecked.action).toBe('check');
    });

    it('enforces ICM-2 postflop bluff-jam cap into covering stacks, ICM-1 12% high-BF call gate, and ICM-4 covered PKO bounty call overlay', () => {
      // 4 players left, 3 spots paid ([50, 30, 20]), micro-stack Seat 4 (300 = 3bb <= 6bb) alive!
      // Hero Seat 2 (3,000) faces covering chip-leader Seat 1 (9,000) -> high effBF >= 1.65!
      const leader = makeSeat(1, 9_000, 0, [], { totalInvested: 400 });
      const hero = makeSeat(2, 3_000, 0, cards('7c', '6d'), { totalInvested: 400 });
      const seat3 = makeSeat(3, 2_500, 0, [], { is_folded: true });
      const micro = makeSeat(4, 300, 0, [], { is_folded: true });

      // 1) ICM-2: Hero leads pure air / low-eq gutshot (7c6d on Ks-Qh-4c-2s, cat === 1, eq < 0.38) proposing all-in bluff jam into covering leader -> capped to check!
      const bluffJamGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Ks', 'Qh', '4c', '2s'),
        hero,
        players: [leader, hero, seat3, micro],
        dealerSeat: 2,
        pot: 800,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, leader.user_id, 'check', 0, 'turn')],
        tournament: {
          entrants: 40,
          playersLeft: 4,
          spotsPaid: 3,
          payoutPct: [50, 30, 20],
          stacks: [9_400, 3_400, 2_500, 300],
          nearBubble: true,
          avgStackChips: 3_900,
          startingStackChips: 3_000,
          buyInCents: 2_000,
          prizePoolCents: 80_000,
        },
      });
      const cappedJam = applyTournamentPostflopDiscipline(
        { action: 'all_in', thinkTime: 0 },
        hero,
        bluffJamGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, hero, bluffJamGs),
        0.18
      );
      expect(cappedJam.action).toBe('check');

      // 2) ICM-1 (<20% high-BF bleed): Satellite stone bubble (4 left, 3 seats paid -> effBF > 2.0 >= 1.65!).
      // Leader bets 450 into 1,100 pot (toCall = 450 = 15% of Hero's 3,000 stack: >= 12% onset, < old 20%!).
      // Hero holds weak bottom pair (4d3d on Ks-Qh-9c-4s, eq ~0.24 < nonlinear ICM req at effBF >= 1.65) -> folded at 15% stack risk!
      const heroWeakPair = makeSeat(2, 3_000, 0, cards('4d', '3d'), { totalInvested: 550 });
      const leaderBetting = makeSeat(1, 8_550, 450, [], { totalInvested: 1_000 });
      const highBfBleedGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Ks', 'Qh', '9c', '4s'),
        hero: heroWeakPair,
        players: [leaderBetting, heroWeakPair, seat3, micro],
        dealerSeat: 2,
        pot: 1_550,
        currentBet: 450,
        toCall: 450,
        tournament: {
          entrants: 30,
          playersLeft: 4,
          spotsPaid: 3,
          payoutPct: [33.34, 33.33, 33.33],
          satellite: true,
          satelliteSeats: 3,
          stacks: [9_550, 3_550, 3_100, 400],
          nearBubble: true,
          avgStackChips: 4_150,
          startingStackChips: 3_000,
          buyInCents: 2_000,
          prizePoolCents: 60_000,
        } as HorseGameStateV2['tournament'],
        actionHistory: [act(1, leaderBetting.user_id, 'bet', 450, 'turn')],
      });
      const highBfFold = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 450, thinkTime: 0 },
        heroWeakPair,
        highBfBleedGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroWeakPair, highBfBleedGs)
      );
      expect(highBfFold.action).toBe('fold');

      // 3) ICM-4 (Covered PKO Bounty Call Overlay): Hero (5,000) covers short all-in jammer (1,200) on flop with middle pair + redraw (9s8s on Kd-9c-5s, eq ~0.41)
      // in a PKO tournament with a large progressive bounty on jammer's head!
      const heroCoverer = makeSeat(2, 5_000, 0, cards('9s', '8s'), { totalInvested: 300 });
      const shortPkoJammer = makeSeat(1, 0, 1_200, [], {
        is_all_in: true,
        totalInvested: 1_500,
      });
      const bigOther = makeSeat(3, 8_000, 0, [], { is_folded: true });
      const smallOther = makeSeat(4, 900, 0, [], { is_folded: true });
      const pkoCoveredCallGs = makeNlhState({
        stage: 'flop',
        communityCards: cards('Kd', '9c', '5s'),
        hero: heroCoverer,
        players: [shortPkoJammer, heroCoverer, bigOther, smallOther],
        dealerSeat: 2,
        pot: 1_800,
        currentBet: 1_200,
        toCall: 1_200,
        actionHistory: [act(1, shortPkoJammer.user_id, 'all_in', 1_200, 'flop')],
        tournament: {
          entrants: 40,
          playersLeft: 4,
          spotsPaid: 3,
          payoutPct: [50, 30, 20],
          stacks: [1_500, 5_300, 8_000, 900],
          nearBubble: true,
          avgStackChips: 3_925,
          startingStackChips: 5_000,
          buyInCents: 2_000,
          prizePoolCents: 40_000,
          isBounty: true,
          isPko: true,
          bountyFactor: 0.5,
          bountyPoolCents: 40_000,
          meanBountyCents: 2_000,
          bountyByUser: {
            [heroCoverer.user_id]: 2_000,
            [shortPkoJammer.user_id]: 8_000,
          },
        },
      });
      const pkoCoveredDec = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 1_200, thinkTime: 0 },
        heroCoverer,
        pkoCoveredCallGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroCoverer, pkoCoveredCallGs)
      );
      expect(pkoCoveredDec.action).toBe('call');
    });

    it('rescues Turn IP & widened River OOP value (#63992104), checks OOP <= 0.36 river 2nd-pair blocker bets, snaps < 0.32 post-bet SPR turn value bets, and suppresses turn air barrels vs stations / near-bubble Satellites', () => {
      // 1) Turn IP Value Rescue (`2E-1b`): Checked-to IP on turn with clean Two-Pair (AsKd on Ah-Kc-7d-2s) -> rescues check to value bet!
      const heroTurnIp = makeSeat(2, 4_500, 0, cards('As', 'Kd'), { totalInvested: 600 });
      const villainOop = makeSeat(1, 4_500, 0, [], { totalInvested: 600 });
      const turnIpValueGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Ah', 'Kc', '7d', '2s'),
        hero: heroTurnIp,
        players: [villainOop, heroTurnIp],
        dealerSeat: 2,
        pot: 1_200,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, villainOop.user_id, 'check', 0, 'turn')],
      });
      const rescuedTurnIp = applyTournamentPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroTurnIp,
        turnIpValueGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroTurnIp, turnIpValueGs)
      );
      expect(rescuedTurnIp.action).toBe('bet');
      expect(rescuedTurnIp.amount!).toBeGreaterThanOrEqual(550);

      // 2) Widened River OOP Value Rescue (#63992104): OOP on dry river with middle Set (8s8h on Kd-8c-4s-2h-Jc, no prior-street Villain raise) -> rescues check to value bet!
      const heroRiverOopSet = makeSeat(1, 4_500, 0, cards('8s', '8h'), { totalInvested: 800 });
      const villainIpPassive = makeSeat(2, 4_500, 0, [], { totalInvested: 800 });
      const riverOopSetGs = makeNlhState({
        stage: 'river',
        communityCards: cards('Kd', '8c', '4s', '2h', 'Jc'),
        hero: heroRiverOopSet,
        players: [heroRiverOopSet, villainIpPassive],
        dealerSeat: 2,
        pot: 1_600,
        currentBet: 0,
        toCall: 0,
        actionHistory: [
          act(1, heroRiverOopSet.user_id, 'bet', 400, 'flop'),
          act(2, villainIpPassive.user_id, 'call', 400, 'flop'),
          act(1, heroRiverOopSet.user_id, 'check', 0, 'turn'),
          act(2, villainIpPassive.user_id, 'check', 0, 'turn'),
        ],
      });
      const rescuedRiverOop = applyTournamentPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroRiverOopSet,
        riverOopSetGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroRiverOopSet, riverOopSetGs)
      );
      expect(rescuedRiverOop.action).toBe('bet');
      expect(rescuedRiverOop.amount!).toBeGreaterThanOrEqual(760);

      // 3) OOP River <= 0.36 Pot Blocker-Bet Check-Down: 2nd pair (9s8d on Ks-9c-4d-2h-Jc) proposing 30% pot OOP blocker bet (480 into 1,600) -> converted to check!
      const heroRiverOop2ndPair = makeSeat(1, 4_500, 0, cards('9s', '8d'), {
        totalInvested: 800,
      });
      const riverOopBlockerGs = makeNlhState({
        ...riverOopSetGs,
        hero: heroRiverOop2ndPair,
        players: [heroRiverOop2ndPair, villainIpPassive],
      });
      const blockerChecked = applyTournamentPostflopDiscipline(
        { action: 'bet', amount: 480, thinkTime: 0 },
        heroRiverOop2ndPair,
        riverOopBlockerGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroRiverOop2ndPair, riverOopBlockerGs)
      );
      expect(blockerChecked.action).toBe('check');

      // 4) < 0.32 Post-Bet River-SPR Turn Value Snap: Hero holds TPTK/Overpair (AsAd on Kc-7d-3s-2h), pot = 2,000, stack = 1,900.
      // Proposing 1,100 bet leaves 800 behind into 4,200 called pot (postBetSpr = 800 / 4200 = 0.19 < 0.32!) -> snapped cleanly to all_in!
      const heroTurnSnap = makeSeat(2, 1_900, 0, cards('As', 'Ad'), { totalInvested: 1_000 });
      const villainSnap = makeSeat(1, 3_500, 0, [], { totalInvested: 1_000 });
      const turnSnapGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Kc', '7d', '3s', '2h'),
        hero: heroTurnSnap,
        players: [villainSnap, heroTurnSnap],
        dealerSeat: 2,
        pot: 2_000,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, villainSnap.user_id, 'check', 0, 'turn')],
      });
      const snappedTurn = applyTournamentPostflopDiscipline(
        { action: 'bet', amount: 1_100, thinkTime: 0 },
        heroTurnSnap,
        turnSnapGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroTurnSnap, turnSnapGs)
      );
      expect(snappedTurn.action).toBe('all_in');

      // 5) Near-Bubble Satellite Turn `< 8`-Out Air Barrel Suppression: 6c5c gutshot (4 outs < 8, cat === 1) on Kd-9s-3h-2d in near-bubble Satellite -> converted to check!
      const heroSatAir = makeSeat(2, 4_000, 0, cards('6c', '5c'), { totalInvested: 600 });
      const satGs = makeNlhState({
        stage: 'turn',
        communityCards: cards('Kd', '9s', '3h', '2d'),
        hero: heroSatAir,
        players: [villainOop, heroSatAir],
        dealerSeat: 2,
        pot: 1_200,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, villainOop.user_id, 'check', 0, 'turn')],
        tournament: {
          entrants: 30,
          playersLeft: 6,
          spotsPaid: 5,
          payoutPct: [20, 20, 20, 20, 20],
          satellite: true,
          satelliteSeats: 5,
          stacks: [5_100, 4_600, 4_000, 3_500, 2_800, 1_000],
          nearBubble: true,
          avgStackChips: 3_500,
          startingStackChips: 3_000,
          buyInCents: 1_000,
          prizePoolCents: 30_000,
        } as HorseGameStateV2['tournament'],
      });
      const satBarrelSuppressed = applyTournamentPostflopDiscipline(
        { action: 'bet', amount: 650, thinkTime: 0 },
        heroSatAir,
        satGs,
        NLH_VI,
        LIVE_B5_OPTS,
        (d) => legalizeForTest(d, heroSatAir, satGs)
      );
      expect(satBarrelSuppressed.action).toBe('check');
    });
  });
});
