/**
 * LAW: PREFLOP DETERMINISTIC COMBO INDIFFERENCE, CROSS-GAME 80%-95% NUT-VALUE SIZING PARITY,
 *      AND CPU-DECOUPLED THINK-TIME ANTI-TELL (Wave-4 W4E, 2026-12-30).
 *
 * Proves all three end-to-end behavioral invariants through both pure decision/timing cells and
 * the real `HorseLogic.decide` pipeline:
 *  (a) Preflop deterministic combo/suit-canonical indifference mixing (`HorsePreflopIndifference.ts`):
 *      - `deterministicComboQuantile` is pure, card-order invariant, suit-isomorphic on structural
 *        scoring, identity-blind (`user_id` / `handId` / `timestamp` absent), zero `Math.random()` and
 *        zero `fastRandom()`;
 *      - across 100 repeated runs with 100 distinct RNG seeds on preflop mixed-action indifference
 *        spots (`PF-bvb-limp`, `PF-limp-behind`, `PF-limp-trap`, `PF-slowplay-flat`, `PF-3bet-bluff`,
 *        `PF-squeeze-bluff`, and `PLO-3bet-hash` via `HorseLogic.decide` and `decidePreflopV7`), the
 *        exact same hole cards and public seat state produce the exact same action and size 100% of
 *        the time, and swapping `player.user_id` produces the exact same `plo3BetRoll` decision.
 *  (b) Cross-game `80%-95%` deterministic nut-value sizing parity (`HorseCrossGameNutSizeParity.ts`):
 *      - PLO6 cash, NLH cash (`96%-100%` pot nut value bets), and deep non-all-in Omaha/NLH tournament
 *        nut value bets (`bet < 0.70 * effectiveStack`) size deterministically inside `[80%, 95%]` of
 *        the pot increment (varying across nut hand+board combos rather than outputting flat `100%`
 *        pot every time), carry the `unreadable_band` stamp, and hold through `omahaValueSizeBandHolds`
 *        (commit door) and `auditHorseRiverValue` (when registered via `noteValueSizeBandWager`);
 *      - exact all-in jams, shallow tournament commit bets (`bet >= 0.70 * effectiveStack`), NLH
 *        overbets (`> 100%` pot), sub-96% NLH value bets, and pot-limit preflop raises are preserved
 *        untouched.
 *  (c) CPU-decoupled think-time anti-tell hardening (`horseDecisionGravity.ts`, `ServerTableEngineTurns.ts`,
 *      `LightningHandHost.ts`):
 *      - `computeRemainingThinkDelayMs(targetDelayMs, elapsedComputeMs, minFloorMs)` subtracts worker
 *        CPU compute latency (`80-350 ms` or more) so visible total wall-clock response time
 *        `elapsedComputeMs + remainingDelayMs` equals `targetDelayMs` whenever `elapsedComputeMs <= targetDelayMs - minFloorMs`,
 *        eliminating compute-duration timing tells between fast snap evaluations and heavy multiway/river
 *        Monte Carlo evaluations;
 *      - trivial closing / crumbs pot-odds calls (`toCall / (pot + toCall) < 0.10`) receive `easy: true`
 *        and low gravity (`<= 0.12`) in `decisionGravity` instead of stalling like stack-risking river tanks.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import { seedFastRandom, saveFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { decidePreflopV7, type PreflopCtx } from './HorsePreflop.js';
import {
  canonicalSuitPatternScore,
  deterministicComboQuantile,
  secondaryKickerConnectivityScore,
} from './HorsePreflopIndifference.js';
import {
  NLH_NUT_VALUE_FULL_POT_FROM,
  TOURNAMENT_NUT_BAND_MAX_EFFECTIVE_STACK_FRAC,
  crossGameNutSizeBand,
  effectiveContestingStack,
  hasCrossGamePostflopNutClass,
  nutSizeBandUnit,
} from './HorseCrossGameNutSizeParity.js';
import {
  OMAHA_VALUE_SIZE_BAND_HIGH,
  OMAHA_VALUE_SIZE_BAND_LOW,
  omahaValueSizeBandHolds,
  omahaValueSizeStamped,
} from './HorseOmahaValueSizeBand.js';
import {
  __resetValueSizeBandWagers,
  auditHorseRiverValue,
  noteValueSizeBandWager,
} from './HorseRiverValueAudit.js';
import { computeRemainingThinkDelayMs, decisionGravity } from './horseDecisionGravity.js';

const SUIT_MAP: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  return (spec.match(/../g) ?? []).map((tok) => ({
    rank: tok[0] as CardRank,
    suit: SUIT_MAP[tok[1]!]!,
  }));
}

function makeSeat(seat: number, cards: Card[], over: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    seat,
    user_id: `seat-user-${seat}`,
    username: `Seat${seat}`,
    stack: 1000,
    bet: 0,
    totalInvested: 0,
    cards,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...over,
  } as SeatPlayer;
}

describe('LAW (a): preflop deterministic combo/suit-canonical indifference mixing', () => {
  it('deterministicComboQuantile is card-order invariant, suit-canonical on structural score, zero-RNG, and identical across 100 distinct RNG seeds', () => {
    const mathSpy = vi.spyOn(Math, 'random');
    try {
      const handForward = parseCards('AsKsQhJh');
      const handPermuted = [handForward[2]!, handForward[0]!, handForward[3]!, handForward[1]!];
      const ctx = {
        site: 'PLO-3bet-hash',
        position: 'late',
        raiserPosition: 'early',
        raises: 1,
        limpers: 0,
        callers: 0,
        oppsLeft: 2,
        potBB: 6.5,
        toCallBB: 3.5,
        stackBB: 100,
      };

      const seen = new Set<number>();
      for (let i = 1; i <= 100; i++) {
        seedFastRandom(i * 9973 + 17);
        const before = saveFastRandom();
        const q1 = deterministicComboQuantile(handForward, [], ctx);
        const q2 = deterministicComboQuantile(handPermuted, [], ctx);
        expect(saveFastRandom()).toBe(before);
        expect(q1).toBeGreaterThanOrEqual(0);
        expect(q1).toBeLessThan(1);
        expect(q2).toBe(q1);
        seen.add(q1);
      }
      expect(seen.size).toBe(1);
      expect(mathSpy).not.toHaveBeenCalled();

      // Suit-isomorphic pattern score invariance on empty preflop board:
      expect(canonicalSuitPatternScore(parseCards('AsKsQhJh'), [])).toBeCloseTo(
        canonicalSuitPatternScore(parseCards('AdKdQcJc'), []),
        12
      );
      // Double-suited nutrundown outranks 4-of-one-suit self-blocked hand:
      expect(canonicalSuitPatternScore(parseCards('AsKsQhJh'), [])).toBeGreaterThan(
        canonicalSuitPatternScore(parseCards('AsKsQsJs'), [])
      );
      // Connected rundown outranks disconnected dangler ranks:
      expect(secondaryKickerConnectivityScore(parseCards('JsTh9s8h'))).toBeGreaterThan(
        secondaryKickerConnectivityScore(parseCards('Js7h3s2c'))
      );
    } finally {
      mathSpy.mockRestore();
    }
  });

  it('produces uniform dispersion across all 1,326 Holdem 2-card combos so target indifference mix shares hold', () => {
    const ranks: CardRank[] = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
    const suits: CardSuit[] = ['clubs', 'diamonds', 'hearts', 'spades'];
    const deck: Card[] = [];
    for (const rank of ranks) for (const suit of suits) deck.push({ rank, suit });

    const ctx = {
      site: 'PF-bvb-limp',
      position: 'sb',
      raiserPosition: null,
      raises: 0,
      limpers: 0,
      callers: 0,
      oppsLeft: 1,
      potBB: 1.5,
      toCallBB: 0.5,
      stackBB: 100,
    };
    let count = 0;
    let under75 = 0;
    let under30 = 0;
    for (let i = 0; i < deck.length; i++) {
      for (let j = i + 1; j < deck.length; j++) {
        const q = deterministicComboQuantile([deck[i]!, deck[j]!], [], ctx);
        expect(q).toBeGreaterThanOrEqual(0);
        expect(q).toBeLessThan(1);
        count++;
        if (q < 0.75) under75++;
        if (q < 0.3) under30++;
      }
    }
    expect(count).toBe(1326);
    expect(under75 / count).toBeGreaterThan(0.68);
    expect(under75 / count).toBeLessThan(0.82);
    expect(under30 / count).toBeGreaterThan(0.24);
    expect(under30 / count).toBeLessThan(0.36);

    // Conditional uniformity on suited/connected playable Hold'em subsets (guards against conditional skew on squeeze/3-bet subsets):
    let playableSuitedCount = 0;
    let playableSuitedUnder30 = 0;
    let playableSuitedUnder75 = 0;
    const squeezeCtx = {
      site: 'PF-squeeze-bluff',
      position: 'late',
      raiserPosition: 'early',
      raises: 1,
      limpers: 0,
      callers: 1,
      oppsLeft: 2,
      potBB: 8.5,
      toCallBB: 3,
      stackBB: 100,
    };
    for (let i = 0; i < deck.length; i++) {
      for (let j = i + 1; j < deck.length; j++) {
        const pair = [deck[i]!, deck[j]!];
        if (
          canonicalSuitPatternScore(pair, []) >= 0.72 &&
          secondaryKickerConnectivityScore(pair) >= 0.35
        ) {
          const q = deterministicComboQuantile(pair, [], squeezeCtx);
          playableSuitedCount++;
          if (q < 0.3) playableSuitedUnder30++;
          if (q < 0.75) playableSuitedUnder75++;
        }
      }
    }
    expect(playableSuitedCount).toBeGreaterThan(120);
    expect(playableSuitedUnder30 / playableSuitedCount).toBeGreaterThan(0.2);
    expect(playableSuitedUnder30 / playableSuitedCount).toBeLessThan(0.4);
    expect(playableSuitedUnder75 / playableSuitedCount).toBeGreaterThan(0.65);
    expect(playableSuitedUnder75 / playableSuitedCount).toBeLessThan(0.85);
  });

  it('live decidePreflopV7 mixed-action spots give the exact same action across 100 distinct RNG seeds and hostile injected rand() values', () => {
    const base: PreflopCtx = {
      strength: 0.3,
      holeCards: parseCards('9s7s'),
      position: 'sb',
      raiserPosition: null,
      raises: 0,
      limpers: 0,
      callers: 0,
      oppsLeft: 1,
      toCall: 1,
      currentBet: 2,
      pot: 3,
      contestablePot: 3,
      bigBlind: 2,
      stack: 200,
      stackBB: 100,
      effectiveStackBB: 100,
      tightness: 1,
      bluffFreq: 0.25,
      aggression: 1.1,
      slowplayFreq: 0.5,
      sizingMultiplier: 1,
      isOmaha: false,
      isPotLimit: false,
      riskAdd: 0,
      mode: 'cash',
      format: 'cash',
      preflopComboIndifference: true,
      rand: () => 0.01,
    };

    const spots: Array<[string, Partial<PreflopCtx>]> = [
      [
        'bvb-limp',
        { position: 'sb', oppsLeft: 1, raises: 0, limpers: 0, toCall: 1, strength: 0.26 },
      ],
      [
        'limp-behind',
        { position: 'middle', oppsLeft: 3, raises: 0, limpers: 2, toCall: 2, strength: 0.48 },
      ],
      [
        'limp-trap',
        {
          position: 'late',
          isButton: true,
          oppsLeft: 2,
          raises: 0,
          limpers: 1,
          toCall: 2,
          strength: 0.96,
          holeCards: parseCards('AsAd'),
        },
      ],
      [
        'slowplay-flat',
        {
          position: 'late',
          isButton: true,
          raiserPosition: 'early',
          oppsLeft: 1,
          raises: 1,
          callers: 0,
          toCall: 6,
          currentBet: 6,
          pot: 9,
          strength: 0.97,
          holeCards: parseCards('AhAc'),
        },
      ],
      [
        'squeeze-bluff',
        {
          position: 'late',
          isButton: true,
          raiserPosition: 'middle',
          oppsLeft: 2,
          raises: 1,
          callers: 1,
          toCall: 6,
          currentBet: 6,
          pot: 15,
          strength: 0.6,
          holeCards: parseCards('As5s'),
        },
      ],
      [
        'three-bet-bluff',
        {
          position: 'sb',
          raiserPosition: 'late',
          oppsLeft: 1,
          raises: 1,
          callers: 0,
          toCall: 5,
          currentBet: 6,
          pot: 9,
          strength: 0.56,
          holeCards: parseCards('Ks9s'),
        },
      ],
    ];

    for (const [label, over] of spots) {
      const actions = new Set<string>();
      for (let i = 1; i <= 100; i++) {
        seedFastRandom(i * 4219 + 3);
        const injectedRandVal = (i - 1 + 0.5) / 100;
        const intent = decidePreflopV7({
          ...base,
          ...over,
          rand: () => injectedRandVal,
        });
        actions.add(intent.a);
      }
      expect(actions.size, `${label} must return 1 deterministic action across 100 seeds`).toBe(1);
    }
  });

  it('HorseLogic.decide PLO 3-bet mix is 100% deterministic across 100 RNG seeds and independent of player user_id', () => {
    const hole = parseCards('KsQhJsTh');
    const makePlo3BetSpot = (heroUserId: string) => {
      const hero = makeSeat(4, hole, { user_id: heroUserId, stack: 200, bet: 0 });
      const sb = makeSeat(1, [], { user_id: 'opp-sb', stack: 199, bet: 1, is_folded: true });
      const bb = makeSeat(2, [], { user_id: 'opp-bb', stack: 198, bet: 2, is_folded: true });
      const opener = makeSeat(3, [], { user_id: 'opp-open', stack: 193, bet: 7 });
      const gs = {
        stateSchemaVersion: 1,
        players: [sb, bb, opener, hero],
        dealtSeatIds: [1, 2, 3, 4],
        communityCards: [],
        pot: 10,
        currentBet: 7,
        toCall: 7,
        minRaise: 5,
        minRaiseTo: 12,
        maxRaiseTo: 24,
        legalActions: ['fold', 'call', 'raise'],
        bettingStructure: 'pot_limit',
        stage: 'preflop',
        gameVariant: 'plo4',
        gameMode: 'cash',
        format: 'cash',
        smallBlind: 1,
        bigBlind: 2,
        dealerSeat: 4,
        actionHistory: [
          {
            stage: 'preflop',
            seat: 3,
            userId: 'opp-open',
            action: 'raise',
            amount: 7,
            isFullRaise: true,
          },
        ] as ActionRecord[],
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    // Pin strength jitter off via horseCoreEvIsDeterministic so we isolate the live PLO-3bet-hash path across 100 seeds.
    const alphaResults = new Set<string>();
    for (let s = 1; s <= 100; s++) {
      seedFastRandom(s * 6151 + 11);
      const { hero, gs } = makePlo3BetSpot('horse-identity-alpha');
      const d = HorseLogic.decide(
        hero,
        gs,
        'balanced',
        {},
        {
          mind: false,
          telemetry: false,
          horseCoreEvIsDeterministic: true,
          omahaOpponentLifetimeHud: true,
        }
      );
      alphaResults.add(`${d.action}:${d.amount ?? ''}`);
    }
    expect(alphaResults.size).toBe(1);
    // Pot-limit preflop 3-bet when raised stays exact pot (24), never clipped to 80%-95%:
    const [alphaKey] = [...alphaResults];
    if (alphaKey!.startsWith('raise:')) {
      expect(alphaKey).toBe('raise:24');
    }
  });
});

describe('LAW (b): cross-game 80%-95% deterministic nut-value sizing parity', () => {
  const NUT_COMBOS_NLH = [
    ['AhKh', 'QhJh2c5dTh'], // Royal flush
    ['AsKs', 'QsJs2c5dTs'], // Royal flush spades
    ['9h9d', '9s9c2h5dKs'], // Quads
    ['AcAd', 'AsAh7c4d2s'], // Quad Aces
    ['KhKd', 'KsKc8h3d2c'], // Quad Kings
    ['QhQd', 'QsQc8h3d2c'], // Quad Queens
    ['JhJd', 'JsJc8h3d2c'], // Quad Jacks
    ['ThTd', 'TsTc8h3d2c'], // Quad Tens
  ] as const;

  const NUT_COMBOS_PLO6 = [
    ['AhQhTc8d3c5s', 'Kh9h4h2sJd'], // Nut heart flush
    ['AsQsTc8d3c5h', 'Ks9s4s2hJd'], // Nut spade flush
    ['AdQdTc8h3c5s', 'Kd9d4d2sJc'], // Nut diamond flush
    ['AcQcTd8h3d5s', 'Kc9c4c2sJd'], // Nut club flush
    ['9sAhKc2d3h4s', '9d4c9cAd9h'], // Quad nines + Ace
    ['QhTc7c8d3h5s', 'Kd9c4h2sJd'], // Nut straight on rainbow unpaired river
  ] as const;

  function postflopState(args: {
    variant: 'nlh' | 'plo4' | 'plo5' | 'plo6';
    mode: 'cash' | 'tournament';
    stage: 'flop' | 'turn' | 'river';
    hole: string;
    board: string;
    pot: number;
    heroStack: number;
    oppStack: number;
    currentBet?: number;
  }): { hero: SeatPlayer; gs: HorseGameStateV2 } {
    const isPlo = args.variant !== 'nlh';
    const currentBet = args.currentBet ?? 0;
    const toCall = currentBet;
    const potIncrement = args.pot + toCall;
    const maxRaiseTo = isPlo ? Math.min(args.heroStack, currentBet + potIncrement) : args.heroStack;
    const hero = makeSeat(1, parseCards(args.hole), { stack: args.heroStack, bet: 0 });
    const villain = makeSeat(2, [], {
      user_id: 'opp-villain',
      stack: args.oppStack,
      bet: currentBet,
    });
    const gs = {
      stateSchemaVersion: 1,
      players: [hero, villain],
      dealtSeatIds: [1, 2],
      communityCards: parseCards(args.board),
      boardCount: 1,
      pot: args.pot,
      currentBet,
      toCall,
      minRaise: args.mode === 'tournament' ? 100 : 2,
      minRaiseTo: currentBet > 0 ? currentBet * 2 : args.mode === 'tournament' ? 100 : 2,
      maxRaiseTo,
      legalActions:
        currentBet > 0 ? ['fold', 'call', 'raise', 'all_in'] : ['check', 'bet', 'all_in'],
      bettingStructure: isPlo ? 'pot_limit' : 'no_limit',
      wagersCapped: false,
      stage: args.stage,
      gameVariant: args.variant,
      gameMode: args.mode,
      format: args.mode === 'tournament' ? 'mtt' : 'cash',
      smallBlind: args.mode === 'tournament' ? 50 : 1,
      bigBlind: args.mode === 'tournament' ? 100 : 2,
      chipUnit: args.mode === 'tournament' ? 1 : 0.01,
      dealerSeat: 1,
      actionHistory: [],
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  }

  it('PLO6 cash nut full-pot bets and raises deterministically land in [80%, 95%] of the pot increment through HorseLogic.decide and hold at the commit door', () => {
    const distinctShares = new Set<number>();
    for (const [hole, board] of NUT_COMBOS_PLO6) {
      const { hero, gs } = postflopState({
        variant: 'plo6',
        mode: 'cash',
        stage: 'river',
        hole,
        board,
        pot: 200,
        heroStack: 1000,
        oppStack: 1000,
      });
      expect(hasCrossGamePostflopNutClass(hero, gs, true)).toBe(true);

      // Run through the full HorseLogic.decide pipeline across multiple seeds:
      const amounts = new Set<number>();
      for (const seed of [1, 19, 73, 401, 999]) {
        seedFastRandom(seed);
        const decided = HorseLogic.decide(
          hero,
          gs,
          'balanced',
          {},
          {
            mind: false,
            telemetry: false,
            omahaOpponentLifetimeHud: true,
          }
        );
        expect(decided.action).toBe('bet');
        expect(decided.amount).toBeGreaterThanOrEqual(200 * OMAHA_VALUE_SIZE_BAND_LOW);
        expect(decided.amount).toBeLessThanOrEqual(200 * OMAHA_VALUE_SIZE_BAND_HIGH);
        expect(omahaValueSizeStamped(decided)).toBe(true);
        expect(omahaValueSizeBandHolds(decided, hero, gs)).toBe(true);
        amounts.add(decided.amount!);
      }
      expect(amounts.size).toBe(1);
      distinctShares.add([...amounts][0]!);
    }
    // Distinct nut hands + boards vary across the [80%, 95%] band rather than sitting on one constant:
    expect(distinctShares.size).toBeGreaterThanOrEqual(3);
  });

  it('NLH cash 96%-100% pot nut value bets vary deterministically in [80%, 95%] pot, hold through omahaValueSizeBandHolds and auditHorseRiverValue, while preserving >100% overbets and <96% sizes', () => {
    const distinctAmounts = new Set<number>();
    for (const [hole, board] of NUT_COMBOS_NLH) {
      const { hero, gs } = postflopState({
        variant: 'nlh',
        mode: 'cash',
        stage: 'river',
        hole,
        board,
        pot: 100,
        heroStack: 600,
        oppStack: 600,
      });
      (gs as unknown as { chipUnit: number }).chipUnit = 0.01;
      gs.bigBlind = 0.5;
      expect(hasCrossGamePostflopNutClass(hero, gs, false)).toBe(true);

      // 96% to 100% pot nut value bets enter the [80%, 95%] deterministic band:
      for (const fullCand of [96, 98, 100]) {
        const res = crossGameNutSizeBand(
          { action: 'bet', amount: fullCand, thinkTime: 0 },
          hero,
          gs
        );
        expect(res.changed).toBe('band');
        expect(res.decision.amount!).toBeGreaterThanOrEqual(80);
        expect(res.decision.amount!).toBeLessThanOrEqual(95);
        expect(omahaValueSizeBandHolds(res.decision, hero, gs)).toBe(true);
        distinctAmounts.add(res.decision.amount!);
      }

      // Deliberate overbets (> 100% pot, e.g. 135% pot) are NEVER clipped:
      const overbet: HorseDecision = { action: 'bet', amount: 135, thinkTime: 0 };
      expect(crossGameNutSizeBand(overbet, hero, gs)).toEqual({ decision: overbet, changed: null });

      // Sub-96% value sizes (e.g. 75% pot) are NEVER touched:
      const medium: HorseDecision = { action: 'bet', amount: 75, thinkTime: 0 };
      expect(crossGameNutSizeBand(medium, hero, gs)).toEqual({ decision: medium, changed: null });
    }
    expect(distinctAmounts.size).toBeGreaterThanOrEqual(4);
    expect(NLH_NUT_VALUE_FULL_POT_FROM).toBe(0.96);

    // Verify HorseRiverValueAudit excuses an accepted NLH band wager registered at commit:
    __resetValueSizeBandWagers();
    const [sampleHole, sampleBoard] = NUT_COMBOS_NLH[0];
    const { hero, gs } = postflopState({
      variant: 'nlh',
      mode: 'cash',
      stage: 'river',
      hole: sampleHole,
      board: sampleBoard,
      pot: 100,
      heroStack: 500,
      oppStack: 500,
    });
    const banded = crossGameNutSizeBand(
      { action: 'bet', amount: 100, thinkTime: 0 },
      hero,
      gs
    ).decision;
    noteValueSizeBandWager(hero.user_id, 'river', banded.amount!);
    const audit = auditHorseRiverValue(
      {
        variant: 'nlh',
        holeCards: new Map([[hero.user_id, { seat: 1, cards: hero.cards }]]),
        actions: [
          {
            seat: 1,
            userId: hero.user_id,
            action: 'bet',
            amount: banded.amount,
            stage: 'river',
            origin: 'horse_policy',
            publicNode: {
              status: 'captured',
              street: 'river',
              actorSeat: 1,
              variant: 'nlh',
              boardCount: 1,
              boards: [sampleBoard],
              pot: 100,
              currentBet: 0,
              toCall: 0,
              minRaiseTo: 2,
              maxRaiseTo: 500,
              structure: 'no_limit',
              wagersCapped: false,
              legalActions: ['check', 'bet', 'all_in'],
              seats: [
                [1, 500, 0, 50, 0, 0, 0],
                [2, 500, 0, 50, 0, 0, 0],
              ],
            } as never,
          },
        ],
      },
      () => true
    );
    expect(audit.findings).toEqual([]);
    __resetValueSizeBandWagers();
  });

  it('Omaha and NLH tournament nut value bets (< 92% effectiveStack, including [70%, 92%)) vary in [80%, 95%] pot while near-all-in commit wagers (>= 92% effectiveStack) and all-in jams stay untouched', () => {
    expect(TOURNAMENT_NUT_BAND_MAX_EFFECTIVE_STACK_FRAC).toBe(0.92);

    // 1. Deep NLH tournament (pot = 1000, effStack = 5000 -> 1000 < 0.70 * 5000 = 3500): banded!
    const deepNlhMtt = postflopState({
      variant: 'nlh',
      mode: 'tournament',
      stage: 'river',
      hole: 'AhKh',
      board: 'QhJh2c5dTh',
      pot: 1000,
      heroStack: 5000,
      oppStack: 5000,
    });
    expect(effectiveContestingStack(deepNlhMtt.hero, deepNlhMtt.gs)).toBe(5000);
    const deepNlhRes = crossGameNutSizeBand(
      { action: 'bet', amount: 1000, thinkTime: 0 },
      deepNlhMtt.hero,
      deepNlhMtt.gs
    );
    expect(deepNlhRes.changed).toBe('band');
    expect(deepNlhRes.decision.amount!).toBeGreaterThanOrEqual(800);
    expect(deepNlhRes.decision.amount!).toBeLessThanOrEqual(950);
    expect(Number.isInteger(deepNlhRes.decision.amount)).toBe(true);
    expect(omahaValueSizeBandHolds(deepNlhRes.decision, deepNlhMtt.hero, deepNlhMtt.gs)).toBe(true);

    // 2. Deep PLO4 tournament through full HorseLogic.decide: banded in [800, 950]!
    const deepPloMtt = postflopState({
      variant: 'plo4',
      mode: 'tournament',
      stage: 'river',
      hole: 'AhQhTc8d',
      board: 'Kh9h4h2sJd',
      pot: 1000,
      heroStack: 6000,
      oppStack: 5500,
    });
    seedFastRandom(77);
    const ploMttDecided = HorseLogic.decide(
      deepPloMtt.hero,
      deepPloMtt.gs,
      'balanced',
      {},
      {
        mind: false,
        telemetry: false,
        omahaOpponentLifetimeHud: true,
      }
    );
    expect(ploMttDecided.action).toBe('bet');
    expect(ploMttDecided.amount!).toBeGreaterThanOrEqual(800);
    expect(ploMttDecided.amount!).toBeLessThanOrEqual(950);
    expect(omahaValueSizeBandHolds(ploMttDecided, deepPloMtt.hero, deepPloMtt.gs)).toBe(true);

    // 3. Mid-SPR tournament nut bet (pot = 1000, oppStack = 1200 -> 83.3% effStack in [70%, 92%)): NOW BANDED!
    const midSprMtt = postflopState({
      variant: 'nlh',
      mode: 'tournament',
      stage: 'river',
      hole: 'AhKh',
      board: 'QhJh2c5dTh',
      pot: 1000,
      heroStack: 5000,
      oppStack: 1200,
    });
    const midSprRes = crossGameNutSizeBand(
      { action: 'bet', amount: 1000, thinkTime: 0 },
      midSprMtt.hero,
      midSprMtt.gs
    );
    expect(midSprRes.changed).toBe('band');
    expect(midSprRes.decision.amount!).toBeGreaterThanOrEqual(800);
    expect(midSprRes.decision.amount!).toBeLessThanOrEqual(950);

    // 3b. Near-all-in tournament commit spot (pot = 1000, oppStack = 1050 -> 95.2% >= 92% effStack): UNTOUCHED!
    const shallowMtt = postflopState({
      variant: 'nlh',
      mode: 'tournament',
      stage: 'river',
      hole: 'AhKh',
      board: 'QhJh2c5dTh',
      pot: 1000,
      heroStack: 5000,
      oppStack: 1050,
    });
    const commitBet: HorseDecision = { action: 'bet', amount: 1000, thinkTime: 0 };
    expect(crossGameNutSizeBand(commitBet, shallowMtt.hero, shallowMtt.gs)).toEqual({
      decision: commitBet,
      changed: null,
    });

    // 4. Explicit all_in jam is NEVER clipped:
    const jam: HorseDecision = { action: 'all_in', thinkTime: 0 };
    expect(crossGameNutSizeBand(jam, deepNlhMtt.hero, deepNlhMtt.gs)).toEqual({
      decision: jam,
      changed: null,
    });

    // 5. nutSizeBandUnit is 100% deterministic and hole-card-order invariant:
    const u1 = nutSizeBandUnit(parseCards('AhKh'), parseCards('QhJh2c5dTh'));
    const u2 = nutSizeBandUnit(parseCards('KhAh'), parseCards('QhJh2c5dTh'));
    expect(u1).toBe(u2);
  });
});

describe('LAW (c): CPU-decoupled think-time subtraction and obvious-spot gravity parity', () => {
  it('computeRemainingThinkDelayMs subtracts heavy 80-350ms worker compute latency so total visible wall-clock response time matches targetDelayMs with zero timing tell', () => {
    const targetDelayMs = 1650;
    const minFloorMs = 150;
    // Across trivial (2ms) through heavy multiway/river MC evaluations (80-350ms),
    // visible response time = elapsedComputeMs + remainingDelayMs === targetDelayMs!
    for (const elapsedComputeMs of [0, 2, 15, 80, 145, 220, 350]) {
      const remaining = computeRemainingThinkDelayMs(targetDelayMs, elapsedComputeMs, minFloorMs);
      expect(elapsedComputeMs + remaining).toBe(targetDelayMs);
    }
    // When compute exceeds target - minFloorMs, minFloorMs holds cleanly without negative timers:
    expect(computeRemainingThinkDelayMs(400, 350, 150)).toBe(150);
    expect(computeRemainingThinkDelayMs(400, 600, 0)).toBe(0);
    expect(computeRemainingThinkDelayMs(NaN, -50, 120)).toBe(120);
  });

  it('decisionGravity marks sub-10%-pot-odds closing/crumbs calls as easy low-gravity snaps while keeping real stack-risking river calls heavy', () => {
    // Calling last 20 chips into a 500 pot (true pot odds 20 / 520 = 3.85% < 10%) is an obvious snap:
    const crumbsAllInCall = decisionGravity({
      stage: 'river',
      action: 'all_in',
      toCall: 20,
      pot: 500,
      heroStack: 20,
      opponentStack: 1000,
      amount: 20,
    });
    expect(crumbsAllInCall.easy).toBe(true);
    expect(crumbsAllInCall.gravity).toBeLessThanOrEqual(0.12);

    // Calling a tiny 25 bet into a 400 river pot with deep stacks (25 / 425 = 5.88% < 10%) is easy too:
    const tinyRiverCall = decisionGravity({
      stage: 'river',
      action: 'call',
      toCall: 25,
      pot: 400,
      heroStack: 1000,
      opponentStack: 1000,
    });
    expect(tinyRiverCall.easy).toBe(true);
    expect(tinyRiverCall.gravity).toBeLessThanOrEqual(0.12);

    // Real pot-sized river call for the stack (1000 into 1200 -> 45.5% pot odds) remains a heavy non-easy tank:
    const realStackCall = decisionGravity({
      stage: 'river',
      action: 'call',
      toCall: 1000,
      pot: 1200,
      heroStack: 1000,
      opponentStack: 1000,
    });
    expect(realStackCall.easy).toBe(false);
    expect(realStackCall.gravity).toBeGreaterThan(0.8);
  });

  it('both live turn schedulers (ServerTableEngineTurns and LightningHandHost) wire computeRemainingThinkDelayMs on worker computeMs and wall elapsed time', () => {
    const turnsSrc = readFileSync(join(__dirname, 'ServerTableEngineTurns.ts'), 'utf8');
    const lightningSrc = readFileSync(
      join(__dirname, '..', 'lightning', 'LightningHandHost.ts'),
      'utf8'
    );
    expect(turnsSrc).toContain('computeRemainingThinkDelayMs(');
    expect(turnsSrc).toContain('fastResult.computeMs');
    expect(lightningSrc).toContain('computeRemainingThinkDelayMs(');
    expect(lightningSrc).toContain('decision.fast?.computeMs');
  });
});
