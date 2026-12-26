import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Card, SeatPlayer } from '../types.js';
import { HorseLogic, plo6FacingBetPricedV2VerdictOf, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  plo6FacingBetPricedV2,
  plo6FacingBetPricedV2Scope,
  plo6V2Refusal,
  plo6V2Spot,
} from './HorsePlo6FacingBetPricedV2.js';
import type { Plo6V2Spot } from './HorsePlo6FacingBetPricedV2.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import {
  actionKind,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import { withoutMeasurements } from './HorseDeclaredWork.test-support.js';
import {
  horseDecisionReceiptRefusal,
  horseDecisionReceiptRefusalForGates,
  plo6FacingBetIsPricedV2GateCandidates,
} from './horseDecision/responseValidation.js';
import {
  OPTION_SWITCH_ON_SHADOW_NAMES,
  OPTION_SWITCH_PLAIN_NAMES,
  OPTION_SWITCH_SHADOW_NAMES,
} from './HorseOptionSwitch.js';

const FIXTURE = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'Plo6FacingBetIsPriced.fixture.json'),
    'utf8'
  )
) as { hands: { hand: ExtractedHand; ords: number[]; ids: Record<string, string> }[] };
const LIVE = replayProfiles('cash').find((p) => p.live)!;

const card = (s: string): Card => {
  const map: Record<string, Card['suit']> = {
    c: 'clubs',
    d: 'diamonds',
    h: 'hearts',
    s: 'spades',
  };
  return { rank: s[0] as Card['rank'], suit: map[s[1]]! };
};
const cards = (spec: string): Card[] => spec.trim().split(/\s+/).map(card);

beforeAll(() => enableBrainTelemetry());
afterAll(() => disarmBrainTelemetryForTest());
afterEach(() => {
  HorseMind.reset();
});

describe('HorsePlo6FacingBetPricedV2: root-cause fixes for F6 bleed and HVH48 river', () => {
  it('Defect 1 & 2: low-SPR 3-bet flop all-in jam uses tight native six-card big-bucket range (not under40 stab blowup)', () => {
    const hero: SeatPlayer = {
      seat: 2,
      user_id: '00000000-0000-4000-8000-000000000002',
      name: 'hero',
      stack: 40,
      bet: 0,
      totalInvested: 60,
      cards: cards('Kh Qh 9c 8c 4d 2s'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    } as unknown as SeatPlayer;
    const bettor: SeatPlayer = {
      seat: 1,
      user_id: '00000000-0000-4000-8000-000000000001',
      name: 'bettor',
      stack: 0,
      bet: 40,
      totalInvested: 100,
      cards: [],
      is_folded: false,
      is_all_in: true,
      is_sitting_out: false,
    } as unknown as SeatPlayer;
    const gs: HorseGameStateV2 = {
      gameVariant: 'plo6',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      boardCount: 1,
      bombPot: false,
      allInOrFold: false,
      wagersCapped: false,
      rakeConfig: { percent: 0, cap: 0 },
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      pot: 160,
      currentBet: 40,
      toCall: 40,
      minRaiseTo: 80,
      maxRaiseTo: 40,
      communityCards: cards('As Kd 7s'),
      players: [bettor, hero],
      legalActions: ['fold', 'all_in'],
      actionHistory: [
        { userId: 'u1', seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: 1 },
        { userId: 'u2', seat: 2, stage: 'preflop', action: 'raise', amount: 24, timestamp: 2 },
        { userId: 'u1', seat: 1, stage: 'preflop', action: 'raise', amount: 60, timestamp: 3 },
        { userId: 'u2', seat: 2, stage: 'preflop', action: 'call', amount: 36, timestamp: 4 },
        { userId: 'u1', seat: 1, stage: 'flop', action: 'all_in', amount: 40, timestamp: 5 },
      ],
    } as unknown as HorseGameStateV2;

    const spot = plo6V2Spot(hero, gs);
    expect(spot).not.toBeNull();
    expect(spot!.potFrac).toBeCloseTo(40 / 120, 4);
    expect(spot!.isAllInJam).toBe(true);
    expect(spot!.preRaises).toBe(3);
    expect(spot!.bucket).toBe('big');
    expect(spot!.valueShare).toBeLessThan(0.3);
    expect(spot!.priorBluff).toBeLessThan(0.1);

    const v = plo6FacingBetPricedV2(hero, gs, { rake: 0 });
    expect(v).not.toBeNull();
    expect(v!.action).toBe('fold');
    expect(v!.callPriced).toBe(false);
  });

  it('Defect 3: paired-board fold guard is preserved against committing river bet without a boat', () => {
    const hero: SeatPlayer = {
      seat: 2,
      user_id: '00000000-0000-4000-8000-000000000002',
      name: 'hero',
      stack: 120,
      bet: 0,
      totalInvested: 40,
      cards: cards('Ah Kh Qd Jd 9c 8c'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    } as unknown as SeatPlayer;
    const bettor: SeatPlayer = {
      seat: 1,
      user_id: '00000000-0000-4000-8000-000000000001',
      name: 'bettor',
      stack: 80,
      bet: 40,
      totalInvested: 80,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    } as unknown as SeatPlayer;
    const gs: HorseGameStateV2 = {
      gameVariant: 'plo6',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      stage: 'river',
      boardCount: 1,
      bombPot: false,
      allInOrFold: false,
      wagersCapped: false,
      rakeConfig: { percent: 0, cap: 0 },
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      pot: 120,
      currentBet: 40,
      toCall: 40,
      minRaiseTo: 80,
      maxRaiseTo: 200,
      communityCards: cards('7h 7s 5h 3h 2c'),
      players: [bettor, hero],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { userId: 'u1', seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: 1 },
        { userId: 'u2', seat: 2, stage: 'preflop', action: 'call', amount: 5, timestamp: 2 },
        { userId: 'u1', seat: 1, stage: 'flop', action: 'bet', amount: 10, timestamp: 3 },
        { userId: 'u2', seat: 2, stage: 'flop', action: 'call', amount: 10, timestamp: 4 },
        { userId: 'u1', seat: 1, stage: 'turn', action: 'bet', amount: 23, timestamp: 5 },
        { userId: 'u2', seat: 2, stage: 'turn', action: 'call', amount: 23, timestamp: 6 },
        { userId: 'u1', seat: 1, stage: 'river', action: 'bet', amount: 40, timestamp: 7 },
      ],
    } as unknown as HorseGameStateV2;

    const v = plo6FacingBetPricedV2VerdictOf(hero, gs);
    expect(v).not.toBeNull();
    expect(v!.valueShare).toBeLessThan(0.25);
    expect(v!.action).toBe('fold');
    expect(v!.pairedBoardGuardStands).toBe(true);
    expect(v!.callPriced).toBe(false);
  });

  it('Default OFF: unset, false, and truthy non-boolean produce byte-identical decisions on all audit fixtures', () => {
    withFrozenDecisionClock(() => {
      for (const h of FIXTURE.hands) {
        for (const ord of h.ords) {
          const node = h.hand.actions.find(
            (a) => (a as unknown as { ord: number }).ord === ord
          )! as ComplaintAction;
          const st = stateAt(h.hand, node);
          const run = (opts: Record<string, unknown>) => {
            seedFastRandom(7);
            HorseMind.reset();
            return JSON.stringify(
              withoutMeasurements(
                HorseLogic.decide(st.hero, st.gs, LIVE.style, LIVE.mods, {
                  mind: false,
                  ...opts,
                } as never)
              )
            );
          };
          const unset = run({});
          expect(run({ plo6FacingBetIsPricedV2: false })).toBe(unset);
          expect(run({ plo6FacingBetIsPricedV2: 'yes' })).toBe(unset);
          expect(run({ plo6FacingBetIsPricedV2: 1 as unknown as boolean })).toBe(unset);
        }
      }
    });
  });

  it('Scope isolation: returns null and decides byte-identically on PLO4, PLO5, NLH, tournament, hi-lo, multi-board, bomb pot, AoF, and fixed-limit', () => {
    const baseHero: SeatPlayer = {
      seat: 2,
      user_id: '00000000-0000-4000-8000-000000000002',
      name: 'hero',
      stack: 120,
      bet: 0,
      totalInvested: 40,
      cards: cards('Ah Kh Qd Jd 9c 8c'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    } as unknown as SeatPlayer;
    const baseBettor: SeatPlayer = {
      seat: 1,
      user_id: '00000000-0000-4000-8000-000000000001',
      name: 'bettor',
      stack: 80,
      bet: 40,
      totalInvested: 80,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    } as unknown as SeatPlayer;
    const baseGs: HorseGameStateV2 = {
      gameVariant: 'plo6',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      stage: 'river',
      boardCount: 1,
      bombPot: false,
      allInOrFold: false,
      wagersCapped: false,
      rakeConfig: { percent: 0, cap: 0 },
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      pot: 120,
      currentBet: 40,
      toCall: 40,
      minRaiseTo: 80,
      maxRaiseTo: 200,
      communityCards: cards('7h 7s 5h 3h 2c'),
      players: [baseBettor, baseHero],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { userId: 'u1', seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: 1 },
        { userId: 'u2', seat: 2, stage: 'preflop', action: 'call', amount: 5, timestamp: 2 },
        { userId: 'u1', seat: 1, stage: 'river', action: 'bet', amount: 40, timestamp: 3 },
      ],
    } as unknown as HorseGameStateV2;

    const cases: Array<{ label: string; hero: SeatPlayer; gs: HorseGameStateV2 }> = [
      {
        label: 'plo4',
        hero: { ...baseHero, cards: cards('Ah Kh Qd Jd') },
        gs: { ...baseGs, gameVariant: 'plo4' },
      },
      {
        label: 'plo5',
        hero: { ...baseHero, cards: cards('Ah Kh Qd Jd 9c') },
        gs: { ...baseGs, gameVariant: 'plo5' },
      },
      {
        label: 'nlh',
        hero: { ...baseHero, cards: cards('Ah Kh') },
        gs: { ...baseGs, gameVariant: 'nlh' },
      },
      {
        label: 'plo6_tournament',
        hero: baseHero,
        gs: { ...baseGs, gameMode: 'tournament' },
      },
      {
        label: 'plo6_hilo',
        hero: baseHero,
        gs: { ...baseGs, variantRules: { splitLow8OrBetter: true } as never },
      },
      {
        label: 'plo6_multiboard',
        hero: baseHero,
        gs: { ...baseGs, boardCount: 2 },
      },
      {
        label: 'plo6_bomb_pot',
        hero: baseHero,
        gs: { ...baseGs, bombPot: true },
      },
      {
        label: 'plo6_aof',
        hero: baseHero,
        gs: { ...baseGs, allInOrFold: true },
      },
      {
        label: 'plo6_fixed_limit',
        hero: baseHero,
        gs: { ...baseGs, bettingStructure: 'fixed_limit' },
      },
    ];

    withFrozenDecisionClock(() => {
      for (const c of cases) {
        const gsWithHero = { ...c.gs, players: [baseBettor, c.hero] } as HorseGameStateV2;
        expect(plo6FacingBetPricedV2Scope(c.hero, gsWithHero), c.label).toBeNull();
        expect(plo6V2Spot(c.hero, gsWithHero), c.label).toBeNull();
        const decide = (opts: Record<string, unknown>) => {
          seedFastRandom(7);
          HorseMind.reset();
          return JSON.stringify(
            withoutMeasurements(
              HorseLogic.decide(c.hero, gsWithHero, LIVE.style, LIVE.mods, {
                mind: false,
                ...opts,
              } as never)
            )
          );
        };
        expect(decide({ plo6FacingBetIsPricedV2: true }), c.label).toBe(decide({}));
      }
    });
  });

  it('Receipt validator admits every V2 decision under plo6FacingBetIsPricedV2: true and refuses V2 fold->call when gate is off', () => {
    const seeds = [1, 7, 42];
    let totalChecked = 0;
    let gatedFoldToCall = 0;
    for (const h of FIXTURE.hands) {
      for (const ord of h.ords) {
        const node = h.hand.actions.find(
          (a) => (a as unknown as { ord: number }).ord === ord
        )! as ComplaintAction;
        const st = stateAt(h.hand, node);
        for (const seed of seeds) {
          seedFastRandom(seed);
          HorseMind.reset();
          const d = HorseLogic.decide(st.hero, st.gs, LIVE.style, LIVE.mods, {
            mind: false,
            plo6FacingBetIsPricedV2: true,
          });
          totalChecked++;
          const baseCtx = { player: st.hero, gameState: st.gs };
          expect(
            horseDecisionReceiptRefusal(structuredClone(d), 'plo6', {
              ...baseCtx,
              plo6FacingBetIsPricedV2: true,
            })
          ).toBeNull();
          expect(
            horseDecisionReceiptRefusalForGates(
              structuredClone(d),
              'plo6',
              baseCtx,
              [false],
              [false],
              [false],
              [false],
              [false],
              [false],
              [false],
              [true]
            )
          ).toBeNull();

          const graph = (d as { policyGraph?: { transitions: Array<Record<string, unknown>> } })
            .policyGraph;
          const wagerNode = graph?.transitions.find((t) => t.node === 'wager_rules');
          const before = wagerNode?.before as { action?: string } | null | undefined;
          const after = wagerNode?.after as { action?: string } | undefined;
          if (
            after?.action === 'call' &&
            before &&
            ['fold', 'raise', 'all_in'].includes(String(before.action))
          ) {
            const refusalOff = horseDecisionReceiptRefusal(structuredClone(d), 'plo6', baseCtx);
            if (refusalOff !== null) {
              gatedFoldToCall++;
              expect(
                horseDecisionReceiptRefusalForGates(
                  structuredClone(d),
                  'plo6',
                  baseCtx,
                  [false],
                  [false],
                  [false],
                  [false],
                  [false],
                  [false],
                  [false],
                  [false]
                )
              ).not.toBeNull();
            }
          }
        }
      }
    }
    expect(totalChecked).toBeGreaterThanOrEqual(36);
    // The calls that needed this gate were flop and turn calls priced on PLO4 / PLO5 realization: none is left here. A
    // river fold -> call is admitted by the river rules with or without it.
    expect(gatedFoldToCall).toBe(0);

    expect(OPTION_SWITCH_PLAIN_NAMES).toContain('plo6FacingBetIsPricedV2');
    expect(OPTION_SWITCH_SHADOW_NAMES).toContain('plo6FacingBetIsPricedV2');
    expect(OPTION_SWITCH_ON_SHADOW_NAMES).toContain('plo6FacingBetIsPricedV2');
    expect(plo6FacingBetIsPricedV2GateCandidates(undefined, null)).toEqual([false]);
    expect(plo6FacingBetIsPricedV2GateCandidates({ plo6FacingBetIsPricedV2: false }, null)).toEqual(
      [false]
    );
    expect(plo6FacingBetIsPricedV2GateCandidates({ plo6FacingBetIsPricedV2: true }, null)).toEqual([
      true,
    ]);
    // Registered v2 live switch config emits true/false candidates matching V1 plo6FacingBetIsPricedGateCandidates.
    const cfgOn = {
      version: 2,
      style: { version: 1, options: {} },
      options: { plo6FacingBetIsPricedV2: 'on' },
    };
    const cfgOff = {
      version: 2,
      style: { version: 1, options: {} },
      options: { plo6FacingBetIsPricedV2: 'off' },
    };
    expect(plo6FacingBetIsPricedV2GateCandidates(undefined, cfgOn, cfgOff)).toEqual([true, false]);
    expect(plo6FacingBetIsPricedV2GateCandidates({ plo6FacingBetIsPricedV2: true }, cfgOn)).toEqual(
      [true]
    );
    expect(plo6FacingBetIsPricedV2GateCandidates(undefined, cfgOff)).toEqual([false]);
    // Malformed switch config (missing version/style) fails closed to [false].
    expect(
      plo6FacingBetIsPricedV2GateCandidates(undefined, {
        options: { plo6FacingBetIsPricedV2: 'on' },
      })
    ).toEqual([false]);
  });

  it('the river is priced both ways; a flop or turn decision with betting left is refused, never priced on PLO4 / PLO5 realization', () => {
    const byHand = (hn: number) => {
      const h = FIXTURE.hands.find(
        (x) => Number((x.hand as unknown as { handNumber: number }).handNumber) === hn
      );
      if (!h) throw new Error(`missing fixture hand ${hn}`);
      const ord = h.ords[0]!;
      const node = h.hand.actions.find(
        (a) => (a as unknown as { ord: number }).ord === ord
      )! as ComplaintAction;
      return stateAt(h.hand, node);
    };
    const decideKind = (st: ReturnType<typeof stateAt>, v2: boolean) => {
      seedFastRandom(1);
      HorseMind.reset();
      const d = HorseLogic.decide(st.hero, st.gs, LIVE.style, LIVE.mods, {
        mind: false,
        ...(v2 ? { plo6FacingBetIsPricedV2: true } : {}),
      });
      return actionKind(d.action, d.amount, st.pn);
    };

    // The river fold -> call fires (#59974054). The flop (#60067736) and turn (#59973455) folds had been turned into
    // calls on realization figures measured on PLO4 / PLO5: with betting left, or a player still to act, there is no PLO6
    // number to price them on, so they stand.
    const river = byHand(59974054);
    expect(decideKind(river, false)).toBe('fold');
    expect(decideKind(river, true)).toBe('call');
    for (const [hn, why] of [
      [60067736, 'no_plo6_continue_rate'],
      [59973455, 'no_plo6_realization'],
    ] as const) {
      const st = byHand(hn);
      expect(plo6V2Refusal(plo6V2Spot(st.hero, st.gs)!)).toBe(why);
      expect(plo6FacingBetPricedV2VerdictOf(st.hero, st.gs)).toBeNull();
      expect(decideKind(st, false)).toBe('fold');
      expect(decideKind(st, true)).toBe('fold');
    }

    // River call -> fold fires on dominated underboat (#59973335).
    const riverDom = byHand(59973335);
    expect(decideKind(riverDom, false)).toBe('call');
    expect(decideKind(riverDom, true)).toBe('fold');

    // A flop call with betting left has no PLO6 price either: it stands.
    const flopStandingCallHero: SeatPlayer = {
      seat: 2,
      user_id: '00000000-0000-4000-8000-000000000002',
      name: 'hero',
      stack: 190,
      bet: 0,
      totalInvested: 10,
      cards: cards('As Kc Qd Jc 9d 4c'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    } as unknown as SeatPlayer;
    const flopBettor: SeatPlayer = {
      seat: 1,
      user_id: '00000000-0000-4000-8000-000000000001',
      name: 'bettor',
      stack: 182,
      bet: 8,
      totalInvested: 18,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    } as unknown as SeatPlayer;
    const flopGs: HorseGameStateV2 = {
      gameVariant: 'plo6',
      gameMode: 'cash',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      boardCount: 1,
      bombPot: false,
      allInOrFold: false,
      wagersCapped: false,
      rakeConfig: { percent: 0, cap: 0 },
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      pot: 28,
      currentBet: 8,
      toCall: 8,
      minRaiseTo: 16,
      maxRaiseTo: 44,
      communityCards: cards('Ah 8s 3h'),
      players: [flopBettor, flopStandingCallHero],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { userId: 'u1', seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: 1 },
        { userId: 'u2', seat: 2, stage: 'preflop', action: 'call', amount: 5, timestamp: 2 },
        { userId: 'u1', seat: 1, stage: 'flop', action: 'bet', amount: 8, timestamp: 3 },
      ],
    } as unknown as HorseGameStateV2;

    const flopV2Verdict = plo6FacingBetPricedV2VerdictOf(flopStandingCallHero, flopGs);
    expect(flopV2Verdict).toBeNull();
    seedFastRandom(1);
    HorseMind.reset();
    const baseFlop = HorseLogic.decide(flopStandingCallHero, flopGs, LIVE.style, LIVE.mods, {
      mind: false,
    });
    seedFastRandom(1);
    HorseMind.reset();
    const v2Flop = HorseLogic.decide(flopStandingCallHero, flopGs, LIVE.style, LIVE.mods, {
      mind: false,
      plo6FacingBetIsPricedV2: true,
    });
    expect(baseFlop.action).toBe('call');
    expect(v2Flop.action).toBe('call');
  });

  it('refuses, never borrows or assumes: betting left, a player still to act, a third player in the pot and a stab', () => {
    const spot = {
      street: 'river',
      final: true,
      behind: 0,
      callers: 0,
      allIns: 0,
      lead: false,
      stab: false,
      potFrac: 0.6,
    } as unknown as Plo6V2Spot;
    expect(plo6V2Refusal(spot)).toBeNull();
    expect(plo6V2Refusal({ ...spot, behind: 1 })).toBe('no_plo6_continue_rate');
    expect(plo6V2Refusal({ ...spot, callers: 1 })).toBe('no_plo6_caller_range');
    expect(plo6V2Refusal({ ...spot, allIns: 1 })).toBe('no_plo6_caller_range');
    expect(plo6V2Refusal({ ...spot, street: 'flop', lead: true })).toBe('no_plo6_lead_rate');
    expect(plo6V2Refusal({ ...spot, street: 'flop', stab: true })).toBe('no_plo6_stab_rate');
    expect(plo6V2Refusal({ ...spot, street: 'turn', final: false })).toBe('no_plo6_realization');
  });

  it('a refusal leaves the decision as it is with the option off, the river nut rules included', () => {
    // 2026-12-25: with the option on, V58 / V59 stood aside in the whole river scope, also where V2 had refused to price,
    // so a refused river was played with neither rule. A third player in the pot is refused: on must equal off.
    let nutRuleFolds = 0;
    const ranks = '23456789TJQKA';
    for (let k = 0; k < 160; k++) {
      let a = (k + 1) * 7_919;
      const random = (): number => (a = (a * 1_664_525 + 1_013_904_223) >>> 0) / 4_294_967_296;
      const deck = [...ranks].flatMap((r) => ['c', 'd', 'h', 's'].map((s) => `${r}${s}`));
      for (let i = 0; i < 11; i++) {
        const j = i + Math.floor(random() * (52 - i));
        [deck[i], deck[j]] = [deck[j]!, deck[i]!];
      }
      const seat = (n: number, bet: number, hole: string): SeatPlayer =>
        ({
          seat: n,
          user_id: `00000000-0000-4000-8000-00000000000${n}`,
          name: `p${n}`,
          stack: 200 - bet,
          bet,
          totalInvested: 20 + bet,
          cards: hole ? cards(hole) : [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: n === 3,
        }) as unknown as SeatPlayer;
      const hero = seat(3, 0, deck.slice(0, 6).join(' '));
      const act = (n: number, stage: string, action: string, amount: number) => ({
        userId: `u${n}`,
        seat: n,
        stage,
        action,
        amount,
        timestamp: 1,
      });
      const gs = {
        gameVariant: 'plo6',
        gameMode: 'cash',
        bettingStructure: 'pot_limit',
        stage: 'river',
        boardCount: 1,
        bombPot: false,
        allInOrFold: false,
        wagersCapped: false,
        rakeConfig: { percent: 0, cap: 0 },
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 3,
        pot: 60 + 40 + 40,
        currentBet: 40,
        toCall: 40,
        minRaiseTo: 80,
        maxRaiseTo: 200,
        communityCards: cards(deck.slice(6, 11).join(' ')),
        players: [seat(1, 40, ''), seat(2, 40, ''), hero],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [
          act(1, 'preflop', 'raise', 7),
          act(2, 'preflop', 'call', 7),
          act(3, 'preflop', 'call', 7),
          act(1, 'river', 'bet', 40),
          act(2, 'river', 'call', 40),
        ],
      } as unknown as HorseGameStateV2;
      const verdict = plo6FacingBetPricedV2VerdictOf(hero, gs);
      expect(plo6V2Refusal(plo6V2Spot(hero, gs)!)).toBe('no_plo6_caller_range');
      if (verdict !== null) {
        expect(verdict.currentRiverNutsFloor).toBe(true); // only the held nuts are called
        expect(verdict.action).toBe('call');
        continue;
      }
      const decide = (opts: Record<string, unknown>) => {
        seedFastRandom(7);
        HorseMind.reset();
        drainFires();
        const d = HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, {
          mind: false,
          telemetry: true,
          ...opts,
        } as never);
        const fires = drainFires().map((f) => f.feature);
        return { said: `${d.action} ${d.amount ?? ''}`, fires };
      };
      const off = decide({});
      expect(decide({ plo6FacingBetIsPricedV2: true }).said, `deal ${k}`).toBe(off.said);
      if (off.fires.some((f) => /^v5[89]_plo6_river/.test(f))) nutRuleFolds++;
    }
    expect(nutRuleFolds, 'no deal reached the river nut rules').toBeGreaterThan(5);
  });
});
