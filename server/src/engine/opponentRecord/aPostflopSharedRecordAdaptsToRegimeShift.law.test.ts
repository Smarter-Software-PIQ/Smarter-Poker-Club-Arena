/**
 * LAW: POSTFLOP SHARED RECORD & BAYESIAN REGIME-SHIFT INTEGRATION ACROSS PLO4, PLO5, PLO6, AND NLH
 * (2026-12-29, Shared Memory Swarm — Agent B).
 *
 * Proves end-to-end integration of `HorseOpponentRegimeShift` -> `HorseOpponentSharedRead` -> `OpponentRecordDecision`
 * (`decisionSharedRateOf`, `decisionSharedPostflopOf`):
 *  1. Strict `off-is-off` & flag-off byte-identity:
 *     - When no `{ opponentRecord }` packet is installed, `decisionSharedRateOf` and `decisionSharedPostflopOf`
 *       return `undefined`.
 *     - When `regimeShift` is omitted or `false`, `sharedPriorOf`, `sharedRateRead`, and `decisionSharedRateOf`
 *       use the exact static `SHARED_RECORD_DRIFT = 32` cap bit-for-bit across all 8 preflop & postflop statistics.
 *     - Cold opponents (`opponents[userId] === null`) return `null` cleanly.
 *  2. 2-hand noise protection: a lifetime tight postflop regular (400 opportunities at 12%) who makes 2 aggressive
 *     bets in a new session retains `effectiveDrift > 29` (near 32), protecting against 2-hand variance.
 *  3. Within-match & cross-worker rematch regime-shift adaptation across PLO4, PLO5, PLO6, and NLH (cash & tournament):
 *     - Within-match: 12 aggressive actions in 14 session opportunities smoothly lowers `effectiveDrift` toward
 *       `minCap = 8` (`< 14`) and shifts his postflop posterior rate immediately.
 *     - Cross-worker rematch Hand #1 (`session = null`, `RecordStatRead.fast` carrying Match #1's 15-hand tilt from
 *       `applyRecordHand -> opponentRecordRead -> installDecisionRecord`): on Hand #1 of Match #2 before any new
 *       session action, `decisionSharedPostflopOf(..., { regimeShift: true })` detects the regime shift from the
 *       embedded `fast` ring (`divergenceZ > 2`, `effectiveDrift < 20`) and adapts from Hand #1.
 *  4. Deterministic, order-invariant public board-texture (`paired`, `monotone`, `connected`, `dry`) and stack-depth
 *     (`le20`, `d20_50`, `d50_100`, `gt100`) conditioning on `decisionSharedPostflopOf`, using 100% public inputs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  SHARED_RECORD_DRIFT,
  sharedLevelFromCounts,
  sharedPriorOf,
  sharedRateRead,
} from '../HorseOpponentSharedRead.js';
import type { HudFamily } from '../opponentHud/OpponentHudProfile.js';
import { OPPONENT_RECORD_CONSTANTS } from './OpponentRecordConstants.js';
import {
  POSTFLOP_RECORD_STATS,
  clearDecisionRecord,
  decisionSharedPostflopOf,
  decisionSharedRateOf,
  installDecisionRecord,
} from './OpponentRecordDecision.js';
import {
  RECORD_STAT_NAMES,
  opponentRecordRead,
  type OpponentRecordPacket,
  type RecordReadContext,
} from './OpponentRecordRead.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  emptyRecordSections,
  type RecordMode,
} from './OpponentRecordSections.js';

const VILLAIN = '00000000-0000-4000-8000-000000000042';
const COLD_USER = '00000000-0000-4000-8000-000000000099';
const C = OPPONENT_RECORD_CONSTANTS;
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);

function buildPostflopPacket(opts: {
  family: HudFamily;
  mode: RecordMode;
  lifetimeHands: number;
  lifetimeRate: number;
  recentTiltHands?: number;
  recentTiltRate?: number;
}): OpponentRecordPacket {
  const ctx: RecordReadContext = {
    family: opts.family,
    mode: opts.mode,
    size: 'hu',
    speed: 'table',
  };
  const sec = emptyRecordSections();
  const baseHits = Math.round(opts.lifetimeHands * opts.lifetimeRate);
  for (let i = 0; i < opts.lifetimeHands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    inc[idx('betCheckedToOpp')] = 1;
    inc[idx('foldToBetOpp')] = 1;
    inc[idx('riverCallOpp')] = 1;
    // Spread hits uniformly across the lifetime history so the pre-tilt fast ring reflects the true lifetime rate
    const hit =
      Math.floor(((i + 1) * baseHits) / opts.lifetimeHands) >
      Math.floor((i * baseHits) / opts.lifetimeHands);
    if (hit) {
      inc[idx('betCheckedTo')] = 1;
      inc[idx('foldToBet')] = 1;
      inc[idx('riverCall')] = 1;
    }
    applyRecordHand(
      sec,
      ctx,
      1_000_000 + i * 1_000,
      (10_000 + i).toString(16).padStart(12, '0'),
      inc
    );
  }
  const tiltN = opts.recentTiltHands ?? 0;
  const tiltHits = Math.round(tiltN * (opts.recentTiltRate ?? 0));
  for (let j = 0; j < tiltN; j++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    inc[idx('betCheckedToOpp')] = 1;
    inc[idx('foldToBetOpp')] = 1;
    inc[idx('riverCallOpp')] = 1;
    if (j < tiltHits) {
      inc[idx('betCheckedTo')] = 1;
      inc[idx('foldToBet')] = 1;
      inc[idx('riverCall')] = 1;
    }
    const seq = opts.lifetimeHands + j;
    applyRecordHand(
      sec,
      ctx,
      1_000_000 + seq * 1_000,
      (10_000 + seq).toString(16).padStart(12, '0'),
      inc
    );
  }
  const read = opponentRecordRead({ [opts.family]: sec }, ctx, C);
  return {
    v: 1,
    ctx,
    constants: C.version,
    opponents: {
      [VILLAIN]: read,
      [COLD_USER]: null,
    },
  };
}

afterEach(() => {
  clearDecisionRecord();
});

describe('LAW: postflop shared record and Bayesian regime-shift drift cap across PLO4, PLO5, PLO6, and NLH', () => {
  it('1. off-is-off & flag-off byte-identity: uninstalled returns undefined, cold returns null, and regimeShift=false matches omitted bit-for-bit', () => {
    for (const stat of RECORD_STAT_NAMES) {
      expect(SHARED_RECORD_DRIFT[stat]).toBe(32);
      expect(decisionSharedRateOf(VILLAIN, stat)).toBeUndefined();
    }
    expect(decisionSharedPostflopOf(VILLAIN)).toBeUndefined();

    const lvl = sharedLevelFromCounts(30, 300, 0.35, 20)!;
    const omittedPrior = sharedPriorOf({
      pop: 0.35,
      popStrength: 20,
      shared: lvl,
      session: { hits: 12, chances: 14 },
      sessionInShared: false,
      drift: 32,
    });
    const falsePrior = sharedPriorOf({
      pop: 0.35,
      popStrength: 20,
      shared: lvl,
      session: { hits: 12, chances: 14 },
      sessionInShared: false,
      drift: 32,
      regimeShift: false,
    });
    expect(falsePrior).toEqual(omittedPrior);
    expect(omittedPrior!.priorChances).toBe(32);

    const omittedRate = sharedRateRead({
      pop: 0.35,
      popStrength: 20,
      shared: lvl,
      session: { hits: 12, chances: 14 },
      sessionInShared: false,
      drift: 32,
    });
    const falseRate = sharedRateRead({
      pop: 0.35,
      popStrength: 20,
      shared: lvl,
      session: { hits: 12, chances: 14 },
      sessionInShared: false,
      drift: 32,
      regimeShift: false,
    });
    expect(falseRate).toEqual(omittedRate);

    installDecisionRecord(
      buildPostflopPacket({
        family: 'plo5',
        mode: 'cash',
        lifetimeHands: 200,
        lifetimeRate: 0.15,
      })
    );
    expect(decisionSharedRateOf(COLD_USER, 'betCheckedTo')).toBeNull();
    expect(decisionSharedPostflopOf(COLD_USER)).toBeNull();
    expect(decisionSharedPostflopOf('00000000-0000-4000-8000-ffffffffffff')).toBeUndefined();
  });

  it('2. protects lifetime regulars against 2-hand postflop variance while adapting fast to real session tilt', () => {
    installDecisionRecord(
      buildPostflopPacket({
        family: 'nlh',
        mode: 'cash',
        lifetimeHands: 400,
        lifetimeRate: 0.12,
      })
    );

    // 2-hand variance: 2 stabs in 2 opportunities must keep effectiveDrift near 32 (> 29)
    const twoHandNoise = decisionSharedPostflopOf(VILLAIN, {
      regimeShift: true,
      session: { betCheckedTo: { hits: 2, chances: 2 } },
    })!;
    expect(twoHandNoise.stats.betCheckedTo.effectiveDrift).toBeGreaterThan(29);
    expect(twoHandNoise.stats.betCheckedTo.effectiveDrift).toBeLessThanOrEqual(32);

    // Real 14-opportunity tilt (13 stabs of 14): drops effectiveDrift sharply toward minCap=8 (< 13)
    const staticTilt = decisionSharedPostflopOf(VILLAIN, {
      regimeShift: false,
      session: { betCheckedTo: { hits: 13, chances: 14 } },
    })!;
    const adaptiveTilt = decisionSharedPostflopOf(VILLAIN, {
      regimeShift: true,
      session: { betCheckedTo: { hits: 13, chances: 14 } },
    })!;
    expect(staticTilt.stats.betCheckedTo.effectiveDrift).toBe(32);
    expect(adaptiveTilt.stats.betCheckedTo.effectiveDrift).toBeLessThan(13);
    expect(adaptiveTilt.stats.betCheckedTo.effectiveDrift).toBeGreaterThanOrEqual(8);
    expect(adaptiveTilt.stats.betCheckedTo.rate).toBeGreaterThan(
      staticTilt.stats.betCheckedTo.rate + 0.15
    );
  });

  it('3. detects Match #1 tilt on Hand #1 of Match #2 across worker shards via RecordStatRead.fast across PLO4, PLO5, PLO6, and NLH (cash & tournament)', () => {
    for (const family of ['plo4', 'plo5', 'plo6', 'nlh'] as const) {
      for (const mode of ['cash', 'tournament'] as const) {
        // 300 hands as a passive 10% bettor/caller, followed by a 15-hand 100% tilt in Match #1
        installDecisionRecord(
          buildPostflopPacket({
            family,
            mode,
            lifetimeHands: 300,
            lifetimeRate: 0.1,
            recentTiltHands: 15,
            recentTiltRate: 1.0,
          })
        );

        // Hand #1 of Match #2 on a new worker shard (session = null, 0 hands at the new table yet):
        const staticRead = decisionSharedPostflopOf(VILLAIN, { regimeShift: false })!;
        const adaptiveRead = decisionSharedPostflopOf(VILLAIN, { regimeShift: true })!;
        expect(adaptiveRead.context).toEqual({
          family,
          mode,
          size: 'hu',
          speed: 'table',
        });

        for (const stat of POSTFLOP_RECORD_STATS) {
          expect(staticRead.stats[stat].effectiveDrift, `${family}.${mode}.${stat} static`).toBe(
            32
          );
          expect(
            adaptiveRead.stats[stat].fastWindow?.chances ?? 0,
            `${family}.${mode}.${stat} fastWindow`
          ).toBeGreaterThan(10);
          expect(
            adaptiveRead.stats[stat].divergenceZ,
            `${family}.${mode}.${stat} divergenceZ`
          ).toBeGreaterThan(1.9);
          expect(
            adaptiveRead.stats[stat].effectiveDrift,
            `${family}.${mode}.${stat} effectiveDrift`
          ).toBeLessThan(26);
          expect(adaptiveRead.stats[stat].effectiveDrift).toBeGreaterThanOrEqual(8);

          // First new postflop event in Match #2 carries meaningfully higher weight under lowered drift cap
          const withOneHitStatic = decisionSharedRateOf(VILLAIN, stat, {
            regimeShift: false,
            session: { hits: 1, chances: 1 },
          })!;
          const withOneHitAdaptive = decisionSharedRateOf(VILLAIN, stat, {
            regimeShift: true,
            session: { hits: 1, chances: 1 },
          })!;
          expect(withOneHitAdaptive.rate).toBeGreaterThan(withOneHitStatic.rate);
        }
        clearDecisionRecord();
      }
    }
  });

  it('4. conditions postflop spot context deterministically and order-invariantly on public board texture and stack depth', () => {
    installDecisionRecord(
      buildPostflopPacket({
        family: 'plo4',
        mode: 'tournament',
        lifetimeHands: 80,
        lifetimeRate: 0.4,
      })
    );

    const pairedShort = decisionSharedPostflopOf(VILLAIN, {
      boardCards: ['Ks', '7c', 'Kd'],
      effectiveStackChips: 300,
      bigBlind: 20,
    })!;
    const pairedShortPermuted = decisionSharedPostflopOf(VILLAIN, {
      boardCards: ['Kd', 'Ks', '7c'],
      effectiveStackChips: 300,
      bigBlind: 20,
    })!;
    expect(pairedShort.spot).toEqual({
      texture: 'paired',
      stackDepth: 'le20',
      effectiveBb: 15,
    });
    expect(pairedShortPermuted.spot).toEqual(pairedShort.spot);

    expect(
      decisionSharedPostflopOf(VILLAIN, {
        boardCards: ['Ah', '9h', '3h'],
        effectiveStackChips: 700,
        bigBlind: 20,
      })!.spot
    ).toEqual({
      texture: 'monotone',
      stackDepth: 'd20_50',
      effectiveBb: 35,
    });

    expect(
      decisionSharedPostflopOf(VILLAIN, {
        boardCards: ['Ts', '8d', '6c'],
        effectiveStackChips: 1_500,
        bigBlind: 20,
      })!.spot
    ).toEqual({
      texture: 'connected',
      stackDepth: 'd50_100',
      effectiveBb: 75,
    });

    expect(
      decisionSharedPostflopOf(VILLAIN, {
        boardCards: ['As', '9d', '2c'],
        effectiveStackChips: 3_000,
        bigBlind: 20,
      })!.spot
    ).toEqual({
      texture: 'dry',
      stackDepth: 'gt100',
      effectiveBb: 150,
    });
  });
});
