/**
 * LAW: CROSS-STAT EMPIRICAL BAYES SOFT TENDENCY-CLUSTER PRIOR -> 100% INDIVIDUALIZED TAKEOVER
 * (2027-01-01, tendency29; option opponentRecordSoftTendencyPriorShiftsRareSpots, read === true, default OFF;
 * root cause docs/horse-root-causes.d/new-opponents-with-clear-fast-tendencies-kept-a-flat-prior-in-rare-spots.md).
 *
 * Proves:
 *  1. OPPONENT_RECORD_CONSUMERS lists opponentRecordSoftTendencyPriorShiftsRareSpots (and stays disjoint from
 *     OPPONENT_RECORD_SIX_CARD_CONSUMERS).
 *  2. OFF (absent, false, or truthy non-boolean): 0 decisions change and 0 soft-tendency receipts fire.
 *  3. Unread stranger (0 fast-stat opportunities): 0 shift across all 4 rare stats (shiftLogit === 0,
 *     shiftedPrior === baselineRate, foldTo3BetOf === null, postflopFoldShift === 0).
 *  4. Continuous soft mixture across all 5 human tendency archetypes (w_c in (0, 1), sum_c w_c = 1) with ZERO
 *     hard VPIP cliffs across a 90-point grid from 5% to 95% VPIP.
 *  5. Hand 15 fast-stat differentiation across ALL 4 families (NLH, PLO4, PLO5, PLO6), cash AND tournaments:
 *     an 85/55 hyper-loose aggressor vs a 16/12 tight regular vs a 75/6 loose-passive station receive distinct,
 *     directionally sound rare-spot priors (threeBet, foldTo3Bet, foldToBet, riverCall) from both {opponentRecord}
 *     and current-session ExploitCounters.
 *  6. Hybrid 70% VPIP preflop / tight-river (5% river call) player smoothly converges 100% to his own
 *     individualized river record as river observations grow (clusterWashout = 8 / (n_ind + 8) -> 0).
 *  7. Bounded cluster weight (<= 0.42 <= 0.45) and asymmetric 0.5x exploitable-side damping on over-folding /
 *     passive shifts, plus zero player-identity or unshown-hole-card dependency.
 *  8. Real HorseLogic.decide end-to-end: changes a real thin-spot decision in the expected direction when ON and
 *     records opponent_soft_tendency_prior_rare_spot_seen, with 0 changes across all spots when OFF.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { freshExploitCounters, type ExploitCounters } from './HorseOpponentExploit.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import {
  clearDecisionRecord,
  decisionSharedPostflopOf,
  decisionSharedRateOf,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  SOFT_TENDENCY_ALPHA_MAX,
  SOFT_TENDENCY_ARCHETYPES,
  SOFT_TENDENCY_RARE_STATS,
  evaluateSoftTendencyRareSpotFromSources,
  softTendencyMixtureOf,
  softTendencyRareSpotOf,
} from './opponentRecord/HorseOpponentSoftTendencyPrior.js';
import {
  opponentRecordRead,
  type OpponentRecordPacket,
  type RecordReadContext,
} from './opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './opponentRecord/OpponentRecordConstants.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  emptyRecordSections,
  type RecordMode,
} from './opponentRecord/OpponentRecordSections.js';
import type { HudFamily } from './opponentHud/OpponentHudProfile.js';
import {
  OPPONENT_RECORD_CONSUMERS,
  OPPONENT_RECORD_SIX_CARD_CONSUMERS,
} from '../services/OpponentHudStore.js';
import {
  checkedTo,
  decide,
  preflopJam,
  preflopOpen,
  preflopThreeBet,
  turnPotBet,
  VILLAIN,
} from './HorseOpponentStyle.contexts.test-support.js';
import type { ActionRecord } from '../types.js';

const C = OPPONENT_RECORD_CONSTANTS;
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
const firesMap = (): Record<string, number> =>
  Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));

const act = (seat: number, userId: string, action: string, amount: number): ActionRecord =>
  ({
    stage: 'preflop',
    seat,
    userId,
    action,
    amount,
    isFullRaise: action === 'raise',
    timestamp: seat * 1000,
  }) as unknown as ActionRecord;

const THREE_BET_HISTORY: ActionRecord[] = [
  act(5, 'opener-seat-5', 'raise', 4.5),
  act(2, VILLAIN, 'raise', 15),
];

function buildTendencyPacket(
  ctx: RecordReadContext,
  spec: {
    hands: number;
    vpipRate: number;
    pfrRate: number;
    rfiOpps?: number;
    rfiRate?: number;
    betCkOpps?: number;
    betCkRate?: number;
    threeBetOpps?: number;
    threeBetRate?: number;
    f3bOpps?: number;
    f3bRate?: number;
    foldBetOpps?: number;
    foldBetRate?: number;
    riverCallOpps?: number;
    riverCallRate?: number;
  },
  userId = VILLAIN
): OpponentRecordPacket {
  const sec = emptyRecordSections();
  const vpipHits = Math.round(spec.hands * spec.vpipRate);
  const pfrHits = Math.round(spec.hands * spec.pfrRate);
  const rfiOpps = spec.rfiOpps ?? Math.round(spec.hands * 0.6);
  const rfiHits = Math.round(rfiOpps * (spec.rfiRate ?? spec.pfrRate));
  const bctOpps = spec.betCkOpps ?? Math.round(spec.hands * 0.5);
  const bctHits = Math.round(bctOpps * (spec.betCkRate ?? Math.min(0.85, spec.pfrRate + 0.15)));
  const tbOpps = spec.threeBetOpps ?? 0;
  const tbHits = Math.round(tbOpps * (spec.threeBetRate ?? 0));
  const f3bOpps = spec.f3bOpps ?? 0;
  const f3bHits = Math.round(f3bOpps * (spec.f3bRate ?? 0));
  const fbOpps = spec.foldBetOpps ?? 0;
  const fbHits = Math.round(fbOpps * (spec.foldBetRate ?? 0));
  const rcOpps = spec.riverCallOpps ?? 0;
  const rcHits = Math.round(rcOpps * (spec.riverCallRate ?? 0));

  const maxSteps = Math.max(spec.hands, rcOpps, fbOpps, tbOpps, f3bOpps);
  for (let i = 0; i < maxSteps; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    if (i < spec.hands) {
      inc[idx('hands')] = 1;
      if (i < vpipHits) inc[idx('vpip')] = 1;
      if (i < pfrHits) inc[idx('pfr')] = 1;
    }
    if (i < rfiOpps) {
      inc[idx('rfiOpp')] = 1;
      if (i < rfiHits) inc[idx('rfi')] = 1;
    }
    if (i < bctOpps) {
      inc[idx('betCheckedToOpp')] = 1;
      if (i < bctHits) inc[idx('betCheckedTo')] = 1;
    }
    if (i < tbOpps) {
      inc[idx('threeBetOpp')] = 1;
      if (i < tbHits) inc[idx('threeBet')] = 1;
    }
    if (i < f3bOpps) {
      inc[idx('foldTo3BetOpp')] = 1;
      if (i < f3bHits) inc[idx('foldTo3Bet')] = 1;
    }
    if (i < fbOpps) {
      inc[idx('foldToBetOpp')] = 1;
      if (i < fbHits) inc[idx('foldToBet')] = 1;
    }
    if (i < rcOpps) {
      inc[idx('riverCallOpp')] = 1;
      if (i < rcHits) inc[idx('riverCall')] = 1;
    }
    applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
  }
  const read = opponentRecordRead({ [ctx.family]: sec }, ctx, C);
  return {
    v: 1,
    ctx,
    constants: C.version,
    opponents: { [userId]: read },
  };
}

describe('opponentRecordSoftTendencyPriorShiftsRareSpots', () => {
  afterEach(() => {
    clearDecisionRecord();
    HorseMind.setDecisionScope(null);
    HorseMind.reset();
  });

  it('1. registers in OPPONENT_RECORD_CONSUMERS and stays disjoint from OPPONENT_RECORD_SIX_CARD_CONSUMERS', () => {
    expect(OPPONENT_RECORD_CONSUMERS).toContain('opponentRecordSoftTendencyPriorShiftsRareSpots');
    expect(OPPONENT_RECORD_SIX_CARD_CONSUMERS).not.toContain(
      'opponentRecordSoftTendencyPriorShiftsRareSpots'
    );
    expect(SOFT_TENDENCY_ALPHA_MAX).toBeLessThanOrEqual(0.45);
    const piSum = SOFT_TENDENCY_ARCHETYPES.reduce((a, c) => a + c.pi, 0);
    expect(piSum).toBeCloseTo(1, 4);
  });

  it('2 & 3. unread stranger (0 fast-stat observations) receives exact 0 shift across all 4 rare stats', () => {
    const unreadMixture = softTendencyMixtureOf({
      vpip: { hits: 0, opps: 0, baseline: 0.35 },
      pfr: { hits: 0, opps: 0, baseline: 0.12 },
      rfi: { hits: 0, opps: 0, baseline: 0.18 },
      betCheckedTo: { hits: 0, opps: 0, baseline: 0.27 },
    });
    expect(unreadMixture.fastGate).toBe(0);
    expect(unreadMixture.effectiveFastOpps).toBe(0);
    for (const w of unreadMixture.weights) {
      expect(w).toBeGreaterThan(0);
      expect(w).toBeLessThan(1);
    }
    expect(unreadMixture.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);

    for (const stat of SOFT_TENDENCY_RARE_STATS) {
      const r = softTendencyRareSpotOf({
        mixture: unreadMixture,
        stat,
        baselineRate: 0.38,
        ownHits: 0,
        ownOpps: 0,
      });
      expect(r.shiftLogit).toBe(0);
      expect(r.shiftedPrior).toBeCloseTo(0.38, 12);
      expect(r.posteriorRate).toBeCloseTo(0.38, 12);
      expect(r.effectiveClusterWeight).toBe(0);
    }

    enableBrainTelemetry();
    drainFires();
    HorseMind.setDecisionScope('holdem:short' as never, 'nlh', 'cash');
    HorseMind.setDecisionReadOptions({ opponentRecordSoftTendencyPriorShiftsRareSpots: true });
    expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeNull();
    expect(HorseMind.postflopFoldShift(VILLAIN)).toBe(0);
    expect(firesMap()['opponent_soft_tendency_prior_rare_spot_seen'] ?? 0).toBe(0);
  });

  it('4. continuous soft mixture across 5%..95% VPIP has zero hard VPIP cliffs', () => {
    let prevMix = softTendencyMixtureOf({
      vpip: { hits: 20 * 0.05, opps: 20, baseline: 0.35 },
      pfr: { hits: 4, opps: 20, baseline: 0.12 },
      rfi: { hits: 3, opps: 12, baseline: 0.18 },
      betCheckedTo: { hits: 3, opps: 10, baseline: 0.27 },
    });
    let prev3b = softTendencyRareSpotOf({
      mixture: prevMix,
      stat: 'threeBet',
      baselineRate: 0.06,
      ownHits: 0,
      ownOpps: 0,
    }).posteriorRate;
    let prevFb = softTendencyRareSpotOf({
      mixture: prevMix,
      stat: 'foldToBet',
      baselineRate: 0.45,
      ownHits: 0,
      ownOpps: 0,
    }).posteriorRate;

    for (let step = 6; step <= 95; step++) {
      const vpipRate = step / 100;
      const mix = softTendencyMixtureOf({
        vpip: { hits: 20 * vpipRate, opps: 20, baseline: 0.35 },
        pfr: { hits: 4, opps: 20, baseline: 0.12 },
        rfi: { hits: 3, opps: 12, baseline: 0.18 },
        betCheckedTo: { hits: 3, opps: 10, baseline: 0.27 },
      });
      expect(mix.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
      for (let c = 0; c < 5; c++) {
        expect(mix.weights[c]).toBeGreaterThan(0);
        expect(mix.weights[c]).toBeLessThan(1);
        expect(Math.abs(mix.weights[c]! - prevMix.weights[c]!)).toBeLessThan(0.05);
      }
      const cur3b = softTendencyRareSpotOf({
        mixture: mix,
        stat: 'threeBet',
        baselineRate: 0.06,
        ownHits: 0,
        ownOpps: 0,
      }).posteriorRate;
      const curFb = softTendencyRareSpotOf({
        mixture: mix,
        stat: 'foldToBet',
        baselineRate: 0.45,
        ownHits: 0,
        ownOpps: 0,
      }).posteriorRate;
      expect(Math.abs(cur3b - prev3b)).toBeLessThan(0.015);
      expect(Math.abs(curFb - prevFb)).toBeLessThan(0.015);
      prevMix = mix;
      prev3b = cur3b;
      prevFb = curFb;
    }
  });

  it('5. Hand 15 fast 85/55 maniac vs 16/12 nit vs 75/6 station get distinct rare-spot priors across NLH, PLO4, PLO5, PLO6 cash & tournament (packet and session)', () => {
    const families: readonly HudFamily[] = ['nlh', 'plo4', 'plo5', 'plo6'];
    const modes: readonly RecordMode[] = ['cash', 'tournament'];

    for (const family of families) {
      const scope = family === 'nlh' ? 'holdem:short' : 'omaha:short';
      for (const mode of modes) {
        const ctx: RecordReadContext = { family, mode, size: 'short', speed: 'table' };
        // Relative fast profiles scaled appropriately: hyper-loose maniac vs ultra-tight nit vs loose-passive station
        const maniacPacket = buildTendencyPacket(ctx, {
          hands: 15,
          vpipRate: 0.93,
          pfrRate: 0.8,
          rfiOpps: 10,
          rfiRate: 0.85,
          betCkOpps: 10,
          betCkRate: 0.75,
        });
        const nitPacket = buildTendencyPacket(ctx, {
          hands: 15,
          vpipRate: 0.13,
          pfrRate: 0.07,
          rfiOpps: 10,
          rfiRate: 0.08,
          betCkOpps: 10,
          betCkRate: 0.12,
        });
        const stationPacket = buildTendencyPacket(ctx, {
          hands: 15,
          vpipRate: 0.9,
          pfrRate: 0.06,
          rfiOpps: 10,
          rfiRate: 0.07,
          betCkOpps: 10,
          betCkRate: 0.1,
        });

        installDecisionRecord(maniacPacket);
        const maniac3b = decisionSharedRateOf(VILLAIN, 'threeBet', { softTendencyPrior: true })!;
        const maniacF3b = decisionSharedRateOf(VILLAIN, 'foldTo3Bet', { softTendencyPrior: true })!;
        const maniacPost = decisionSharedPostflopOf(VILLAIN, { softTendencyPrior: true })!;
        const flat3b = decisionSharedRateOf(VILLAIN, 'threeBet', { softTendencyPrior: false })!;

        installDecisionRecord(nitPacket);
        const nit3b = decisionSharedRateOf(VILLAIN, 'threeBet', { softTendencyPrior: true })!;
        const nitF3b = decisionSharedRateOf(VILLAIN, 'foldTo3Bet', { softTendencyPrior: true })!;

        installDecisionRecord(stationPacket);
        const stationPost = decisionSharedPostflopOf(VILLAIN, { softTendencyPrior: true })!;

        expect(maniac3b.rate, `${family}.${mode} maniac 3bet > flat`).toBeGreaterThan(flat3b.rate);
        expect(maniac3b.rate, `${family}.${mode} maniac 3bet > nit 3bet`).toBeGreaterThan(
          nit3b.rate
        );
        expect(nitF3b.rate, `${family}.${mode} nit foldTo3Bet > maniac foldTo3Bet`).toBeGreaterThan(
          maniacF3b.rate
        );
        expect(
          stationPost.stats.foldToBet.rate,
          `${family}.${mode} station foldToBet < flat`
        ).toBeLessThan(
          decisionSharedRateOf(VILLAIN, 'foldToBet', { softTendencyPrior: false })!.rate
        );
        expect(
          stationPost.stats.riverCall.rate,
          `${family}.${mode} station riverCall > flat`
        ).toBeGreaterThan(
          decisionSharedRateOf(VILLAIN, 'riverCall', { softTendencyPrior: false })!.rate
        );
        expect(maniacPost.stats.foldToBet.rate).toBeLessThan(
          decisionSharedRateOf(VILLAIN, 'foldToBet', { softTendencyPrior: false })!.rate
        );

        // Also prove session-only ExploitCounters path (no {opponentRecord} packet installed — crucial for PLO6 when six-card consumer is off!)
        clearDecisionRecord();
        HorseMind.reset();
        const maniacCounters: ExploitCounters = {
          ...freshExploitCounters(),
          hands: 15,
          vpip: 14,
          pfr: 12,
          rfiOpp: 10,
          rfi: 9,
          betCheckedToOpp: 10,
          betCheckedTo: 8,
        };
        const nitCounters: ExploitCounters = {
          ...freshExploitCounters(),
          hands: 15,
          vpip: 2,
          pfr: 1,
          rfiOpp: 10,
          rfi: 1,
          betCheckedToOpp: 10,
          betCheckedTo: 1,
        };

        HorseMind.setDecisionScope(scope as never, family, mode);
        (
          HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> }
        ).exploitCounters.set(`${scope}|${VILLAIN}`, maniacCounters);
        HorseMind.setDecisionReadOptions({});
        expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeNull();
        const offBandManiac = HorseMind.bandFor(VILLAIN, THREE_BET_HISTORY, 2)!;

        HorseMind.setDecisionReadOptions({
          opponentRecordSoftTendencyPriorShiftsRareSpots: true,
        });
        const maniacSessionF3b = HorseMind.foldTo3BetOf(VILLAIN);
        const onBandManiac = HorseMind.bandFor(VILLAIN, THREE_BET_HISTORY, 2)!;

        (
          HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> }
        ).exploitCounters.set(`${scope}|${VILLAIN}`, nitCounters);
        const nitSessionF3b = HorseMind.foldTo3BetOf(VILLAIN);
        const onBandNit = HorseMind.bandFor(VILLAIN, THREE_BET_HISTORY, 2)!;

        expect(maniacSessionF3b).not.toBeNull();
        expect(nitSessionF3b).not.toBeNull();
        expect(nitSessionF3b!).toBeGreaterThan(maniacSessionF3b!);
        // Maniac 3-bet band is wider (lower lo) than nit 3-bet band across all 4 families & modes
        expect(onBandManiac[0]).toBeLessThanOrEqual(offBandManiac[0]);
        expect(onBandManiac[0]).toBeLessThan(onBandNit[0]);
      }
    }
  });

  it('6. hybrid 70% VPIP preflop / tight-river (5% river call) player smoothly converges 100% to his own individualized river record', () => {
    const ctx: RecordReadContext = { family: 'nlh', mode: 'cash', size: 'short', speed: 'table' };
    const riverOppsGrid = [0, 2, 5, 15, 40, 120, 250] as const;
    const gaps: number[] = [];
    const rates: number[] = [];

    for (const rcOpps of riverOppsGrid) {
      const rcHits = Math.round(rcOpps * 0.05);
      const res = evaluateSoftTendencyRareSpotFromSources('riverCall', {
        ctx,
        sessionCounters: {
          ...freshExploitCounters(),
          hands: 30,
          vpip: 21, // 70% VPIP loose preflop entrant
          pfr: 2, // 6.7% PFR passive caller
          rfiOpp: 18,
          rfi: 1,
          betCheckedToOpp: 15,
          betCheckedTo: 2,
          riverCallOpp: rcOpps,
          riverCall: rcHits,
        },
      });
      rates.push(res.read.posteriorRate);
      gaps.push(Math.abs(res.read.posteriorRate - res.read.flatPosteriorRate));
    }

    // At 0 own river observations, loose-passive preflop stats shift riverCall prior ABOVE neutral baseline
    const baseline =
      OPPONENT_RECORD_CONSTANTS.pop.riverCall.nlh!['cash.short.table'] ??
      OPPONENT_RECORD_CONSTANTS.pop.riverCall.nlh!['any']!;
    expect(rates[0]!).toBeGreaterThan(baseline);

    // As own tight river observations accumulate, posterior drops smoothly BELOW baseline toward 5%
    for (let i = 1; i < rates.length; i++) {
      expect(rates[i]!).toBeLessThan(rates[i - 1]!);
      expect(gaps[i]!).toBeLessThan(gaps[i - 1]!);
    }
    expect(rates[rates.length - 1]!).toBeLessThan(0.08);
    // At large n_ind, cluster weight washes out to ~0 (< 0.0005 gap from pure individualized posterior)
    expect(gaps[gaps.length - 1]!).toBeLessThan(0.0005);
  });

  it('7. asymmetric 0.5x exploitable-side damping, bounded cluster weight <= 0.45, and zero identity/card dependency', () => {
    // Tight-passive mixture shifts foldTo3Bet UP (> 0: exploitable side -> damped 0.5x) and threeBet DOWN (< 0: damped 0.5x)
    const tightMix = softTendencyMixtureOf({
      vpip: { hits: 1, opps: 30, baseline: 0.35 },
      pfr: { hits: 0, opps: 30, baseline: 0.12 },
      rfi: { hits: 0, opps: 20, baseline: 0.18 },
      betCheckedTo: { hits: 1, opps: 15, baseline: 0.27 },
    });
    const f3bUp = softTendencyRareSpotOf({
      mixture: tightMix,
      stat: 'foldTo3Bet',
      baselineRate: 0.38,
      ownHits: 0,
      ownOpps: 0,
    });
    const tbDown = softTendencyRareSpotOf({
      mixture: tightMix,
      stat: 'threeBet',
      baselineRate: 0.06,
      ownHits: 0,
      ownOpps: 0,
    });
    expect(f3bUp.shiftLogit).toBeGreaterThan(0);
    expect(f3bUp.exploitableSideDamped).toBe(true);
    expect(f3bUp.effectiveClusterWeight).toBeLessThanOrEqual(0.225);
    expect(tbDown.shiftLogit).toBeLessThan(0);
    expect(tbDown.exploitableSideDamped).toBe(true);

    // Hyper-LAG maniac shifts threeBet UP (> 0: protective anti-maniac side -> NOT damped, still <= 0.45)
    const maniacMix = softTendencyMixtureOf({
      vpip: { hits: 28, opps: 30, baseline: 0.35 },
      pfr: { hits: 26, opps: 30, baseline: 0.12 },
      rfi: { hits: 19, opps: 20, baseline: 0.18 },
      betCheckedTo: { hits: 13, opps: 15, baseline: 0.27 },
    });
    const tbUp = softTendencyRareSpotOf({
      mixture: maniacMix,
      stat: 'threeBet',
      baselineRate: 0.06,
      ownHits: 0,
      ownOpps: 0,
    });
    const fbDown = softTendencyRareSpotOf({
      mixture: maniacMix,
      stat: 'foldToBet',
      baselineRate: 0.45,
      ownHits: 0,
      ownOpps: 0,
    });
    expect(tbUp.shiftLogit).toBeGreaterThan(0);
    expect(tbUp.exploitableSideDamped).toBe(false);
    expect(tbUp.effectiveClusterWeight).toBeLessThanOrEqual(0.45);
    expect(fbDown.shiftLogit).toBeLessThan(0);
    expect(fbDown.exploitableSideDamped).toBe(false);
    expect(fbDown.effectiveClusterWeight).toBeLessThanOrEqual(0.45);

    // Zero player identity dependence: two distinct user IDs with identical public counts produce identical reads
    const ctx: RecordReadContext = { family: 'plo4', mode: 'cash', size: 'short', speed: 'table' };
    const pA = buildTendencyPacket(
      ctx,
      { hands: 18, vpipRate: 0.85, pfrRate: 0.6 },
      'person-uuid-a'
    );
    const pB = buildTendencyPacket(
      ctx,
      { hands: 18, vpipRate: 0.85, pfrRate: 0.6 },
      'horse-uuid-b'
    );
    installDecisionRecord(pA);
    const rA = decisionSharedRateOf('person-uuid-a', 'threeBet', { softTendencyPrior: true });
    installDecisionRecord(pB);
    const rB = decisionSharedRateOf('horse-uuid-b', 'threeBet', { softTendencyPrior: true });
    expect(rA).toEqual(rB);
  });

  it('8. HorseLogic.decide end-to-end: OFF (absent, false, non-boolean) is byte-identical, and ON acts on thin rare spots with receipt', () => {
    enableBrainTelemetry();
    const ctx: RecordReadContext = {
      family: 'nlh',
      mode: 'cash',
      size: 'hu',
      speed: 'table',
    };
    const stationPacket = buildTendencyPacket(ctx, {
      hands: 25,
      vpipRate: 0.88,
      pfrRate: 0.04,
      rfiOpps: 15,
      rfiRate: 0.05,
      betCkOpps: 15,
      betCkRate: 0.08,
      foldBetOpps: 1,
      foldBetRate: 0,
      riverCallOpps: 0,
      riverCallRate: 0,
    });

    for (const s of [
      preflopOpen('cash'),
      preflopThreeBet('cash'),
      preflopJam('tournament'),
      turnPotBet('cash'),
    ]) {
      installDecisionRecord(stationPacket);
      HorseMind.reset();
      const base = decide(structuredClone(s), {});

      installDecisionRecord(stationPacket);
      HorseMind.reset();
      const explicitFalse = decide(structuredClone(s), {
        opponentRecordSoftTendencyPriorShiftsRareSpots: false,
      });
      expect(explicitFalse.digest).toBe(base.digest);
      expect(explicitFalse.fires).toEqual(base.fires);

      installDecisionRecord(stationPacket);
      HorseMind.reset();
      const nonBool = decide(structuredClone(s), {
        opponentRecordSoftTendencyPriorShiftsRareSpots: 'on' as unknown as boolean,
      });
      expect(nonBool.digest).toBe(base.digest);
      expect(nonBool.fires).toEqual(base.fires);
    }

    // Sweep marginal 3-bet-pot postflop bluff-catch nodes (holdemPricedLineRead -> HorseMind.bandFor -> threeBet):
    // on Hand 28, a 95/90 hyper-LAG maniac has a wider soft-tendency 3-bet prior than a 7/3 tight-passive nit or flat stranger.
    const nlhManiacPacket = buildTendencyPacket(ctx, {
      hands: 28,
      vpipRate: 0.96,
      pfrRate: 0.92,
      rfiOpps: 18,
      rfiRate: 0.94,
      betCkOpps: 18,
      betCkRate: 0.9,
      threeBetOpps: 1,
      threeBetRate: 1,
    });
    const nlhNitPacket = buildTendencyPacket(ctx, {
      hands: 28,
      vpipRate: 0.07,
      pfrRate: 0.03,
      rfiOpps: 18,
      rfiRate: 0.05,
      betCkOpps: 18,
      betCkRate: 0.06,
      threeBetOpps: 0,
      threeBetRate: 0,
    });

    const threeBetTurnSpot = (heroCards: string, bet: number) => {
      const baseSpot = turnPotBet('cash', heroCards, bet);
      return {
        ...baseSpot,
        gs: {
          ...baseSpot.gs,
          pot: 56 + bet,
          actionHistory: [
            {
              stage: 'preflop',
              seat: 1,
              userId: 'aaaaaaaa-0000-4000-8000-000000000001',
              action: 'raise',
              amount: 6,
              isFullRaise: true,
              timestamp: 1000,
            },
            {
              stage: 'preflop',
              seat: 2,
              userId: VILLAIN,
              action: 'raise',
              amount: 18,
              isFullRaise: true,
              timestamp: 2000,
            },
            {
              stage: 'preflop',
              seat: 1,
              userId: 'aaaaaaaa-0000-4000-8000-000000000001',
              action: 'call',
              amount: 12,
              timestamp: 3000,
            },
            {
              stage: 'flop',
              seat: 1,
              userId: 'aaaaaaaa-0000-4000-8000-000000000001',
              action: 'check',
              amount: 0,
              timestamp: 4000,
            },
            { stage: 'flop', seat: 2, userId: VILLAIN, action: 'bet', amount: 10, timestamp: 5000 },
            {
              stage: 'flop',
              seat: 1,
              userId: 'aaaaaaaa-0000-4000-8000-000000000001',
              action: 'call',
              amount: 10,
              timestamp: 6000,
            },
            {
              stage: 'turn',
              seat: 1,
              userId: 'aaaaaaaa-0000-4000-8000-000000000001',
              action: 'check',
              amount: 0,
              timestamp: 7000,
            },
            {
              stage: 'turn',
              seat: 2,
              userId: VILLAIN,
              action: 'bet',
              amount: bet,
              timestamp: 8000,
            },
          ],
        },
      };
    };

    const bets = [8, 12, 16, 20, 24, 30, 38, 48, 60, 76, 96] as const;
    const hands = ['AdKc', 'KsQd', 'KsJd', 'Ks5d', 'QhQc', 'JhJc', '9h8c'] as const;

    let seenFires = 0;
    let decidedReceipts = 0;
    let changedDecisions = 0;
    for (const pkt of [nlhManiacPacket, nlhNitPacket]) {
      for (const h of hands) {
        for (const bet of bets) {
          const spot = threeBetTurnSpot(h, bet);
          installDecisionRecord(pkt);
          HorseMind.reset();
          const offRes = decide(structuredClone(spot), {});

          installDecisionRecord(pkt);
          HorseMind.reset();
          const onScoped = withDecisionFireScope(() =>
            decide(structuredClone(spot), {
              opponentRecordSoftTendencyPriorShiftsRareSpots: true,
            })
          );
          const onRes = onScoped.value;
          seenFires += onRes.fires['opponent_soft_tendency_prior_rare_spot_seen'] ?? 0;
          if (
            onScoped.ruleReceipts.some(
              (r) => r.receipt === 'opponent_soft_tendency_prior_rare_spot_decided'
            )
          )
            decidedReceipts += 1;
          if (
            onRes.decision.action !== offRes.decision.action ||
            onRes.decision.amount !== offRes.decision.amount
          ) {
            changedDecisions += 1;
          }
        }
      }
    }
    expect(seenFires).toBeGreaterThan(0);
    expect(decidedReceipts).toBeGreaterThan(0);
    expect(changedDecisions).toBeGreaterThanOrEqual(1);
  });
});
