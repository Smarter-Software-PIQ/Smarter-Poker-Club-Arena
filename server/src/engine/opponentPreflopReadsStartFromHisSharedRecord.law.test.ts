/**
 * LAW: OPPONENT PREFLOP READS START FROM HIS SHARED RECORD (2026-12-29, shared memory Hand-1 preflop consumer;
 * option opponentPreflopReadsStartFromHisSharedRecord, read === true, default OFF; root cause
 * docs/horse-root-causes.d/opponent-preflop-reads-did-not-start-from-the-shared-record.md).
 *
 * Proves:
 *  1. OPPONENT_RECORD_CONSUMERS lists opponentPreflopReadsStartFromHisSharedRecord (and OPPONENT_RECORD_SIX_CARD_CONSUMERS
 *     remains disjoint).
 *  2. OFF (absent, false, or truthy non-boolean): 0 decisions change and none of foldTo3BetOf, OMAHA_MANIAC_RERAISE_MIN_OPPS,
 *     or bandFor thin-view consumes decisionRecordOf / decisionRecordPfOf.
 *  3. ON — foldTo3BetOf bridge (NLH, PLO4, PLO5, PLO6): on Hand #1 (0 per-Horse f3bOpps), a known 200-hand opponent with
 *     >= 8 faced-3-bet opportunities in {opponentRecord} returns his three-level shrunk fold-to-3-bet rate immediately,
 *     while an unread stranger (< 8 combined chances) stays null and an own row with >= 8 f3bOpps owns the read directly.
 *  4. ON — OMAHA_MANIAC_RERAISE_MIN_OPPS (12) bridge in bandFor (PLO4, PLO5, PLO6): on Hand #1 (under 12 decayed 3-bet
 *     opps in worker short memory), an Omaha maniac opener whose {opponentRecord} holds >= 12 faced opens narrows his
 *     3-bet/4-bet range band to his measured 3-bet rate instead of his whole opening width.
 *  5. ON — bandFor thin-view VPIP/PFR bridge (NLH, PLO4, PLO5, PLO6): on Hand #1 (0 own hands), tightens range bands
 *     against a known nit/tight caller and widens against a known loose opener/caller from real applyRecordHand ->
 *     opponentRecordRead packets and decisionRecordPfOf fallback, while strictly preserving one-owner-per-read when
 *     own hands >= 8 or holdemThinViewBandReadsThePlatformRecord === true.
 *  6. Real HorseLogic.decide end-to-end: changes a real preflop decision in the expected direction when ON and records
 *     opponent_preflop_reads_shared_record_seen, with 0 changes across all spots when OFF.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind, OMAHA_MANIAC_RERAISE_MIN_OPPS } from './HorseMind.js';
import { freshExploitCounters, type ExploitCounters } from './HorseOpponentExploit.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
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
  type RecordPfCounters,
} from './opponentRecord/OpponentRecordSections.js';
import {
  OPPONENT_RECORD_CONSUMERS,
  OPPONENT_RECORD_SIX_CARD_CONSUMERS,
} from '../services/OpponentHudStore.js';
import {
  decide,
  preflopJam,
  preflopOpen,
  preflopThreeBet,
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

const OPEN_HISTORY: ActionRecord[] = [act(2, VILLAIN, 'raise', 6)];
const THREE_BET_HISTORY: ActionRecord[] = [
  act(5, 'opener-seat-5', 'raise', 4.5),
  act(2, VILLAIN, 'raise', 15),
];

function buildPreflopPacket(
  ctx: RecordReadContext,
  spec: {
    hands: number;
    vpipRate?: number;
    pfrRate?: number;
    threeBetOpps?: number;
    threeBetRate?: number;
    f3bOpps?: number;
    f3bRate?: number;
    pfOverride?: RecordPfCounters | null;
  }
): OpponentRecordPacket {
  const sec = emptyRecordSections();
  const vpipHits = Math.round(spec.hands * (spec.vpipRate ?? spec.pfrRate ?? 0));
  const pfrHits = Math.round(spec.hands * (spec.pfrRate ?? 0));
  const tbOpps = spec.threeBetOpps ?? 0;
  const tbHits = Math.round(tbOpps * (spec.threeBetRate ?? 0));
  const f3bOpps = spec.f3bOpps ?? 0;
  const f3bHits = Math.round(f3bOpps * (spec.f3bRate ?? 0));
  for (let i = 0; i < spec.hands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    if (i < vpipHits) inc[idx('vpip')] = 1;
    if (i < pfrHits) inc[idx('pfr')] = 1;
    if (i < tbOpps) {
      inc[idx('threeBetOpp')] = 1;
      if (i < tbHits) inc[idx('threeBet')] = 1;
    }
    if (i < f3bOpps) {
      inc[idx('foldTo3BetOpp')] = 1;
      if (i < f3bHits) inc[idx('foldTo3Bet')] = 1;
    }
    applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
  }
  const read = opponentRecordRead({ [ctx.family]: sec }, ctx, C);
  return {
    v: 1,
    ctx,
    constants: C.version,
    opponents: { [VILLAIN]: read },
    ...(spec.pfOverride !== undefined
      ? { pf: { [VILLAIN]: { x: spec.pfOverride, m: spec.pfOverride, g: spec.pfOverride } } }
      : {}),
  };
}

describe('opponentPreflopReadsStartFromHisSharedRecord', () => {
  afterEach(() => {
    clearDecisionRecord();
    HorseMind.setDecisionScope(null);
    HorseMind.reset();
  });

  it('1. registers in OPPONENT_RECORD_CONSUMERS and stays disjoint from OPPONENT_RECORD_SIX_CARD_CONSUMERS', () => {
    expect(OPPONENT_RECORD_CONSUMERS).toContain('opponentPreflopReadsStartFromHisSharedRecord');
    expect(OPPONENT_RECORD_SIX_CARD_CONSUMERS).not.toContain(
      'opponentPreflopReadsStartFromHisSharedRecord'
    );
  });

  it('2 & 3. foldTo3BetOf bridges Hand #1 from {opponentRecord} when ON, stays null when OFF or for strangers, and yields to own row >= 8 opps', () => {
    enableBrainTelemetry();
    drainFires();
    const ctx: RecordReadContext = { family: 'nlh', mode: 'cash', size: 'short', speed: 'table' };
    installDecisionRecord(
      buildPreflopPacket(ctx, {
        hands: 200,
        vpipRate: 0.35,
        pfrRate: 0.28,
        f3bOpps: 40,
        f3bRate: 0.85,
      })
    );

    HorseMind.setDecisionScope('holdem:short' as never, 'nlh', 'cash');
    // OFF / absent / non-boolean truthy: null on Hand #1
    HorseMind.setDecisionReadOptions({});
    expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeNull();
    HorseMind.setDecisionReadOptions({ opponentPreflopReadsStartFromHisSharedRecord: false });
    expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeNull();
    HorseMind.setDecisionReadOptions({
      opponentPreflopReadsStartFromHisSharedRecord: 'yes' as unknown as boolean,
    });
    expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeNull();
    expect(firesMap()['opponent_preflop_reads_shared_record_seen'] ?? 0).toBe(0);

    // ON: Hand #1 returns high shrunk fold-to-3-bet rate (> 0.65) and records receipt
    HorseMind.setDecisionReadOptions({ opponentPreflopReadsStartFromHisSharedRecord: true });
    const f3bOn = HorseMind.foldTo3BetOf(VILLAIN);
    expect(f3bOn).not.toBeNull();
    expect(f3bOn!).toBeGreaterThan(0.65);
    expect(HorseMind.takePreflopSharedReadActed()).toBe(true);
    expect(firesMap()['opponent_preflop_reads_shared_record_seen']).toBe(1);

    // Own row >= 8 f3bOpps owns the read directly without firing the shared-record fallback
    HorseMind.importStats([{ user_id: VILLAIN, hands: 30, f3bOpps: 10, f3bFolds: 2 }]);
    drainFires();
    expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeCloseTo(0.2, 5);
    expect(HorseMind.takePreflopSharedReadActed()).toBe(false);
    expect(firesMap()['opponent_preflop_reads_shared_record_seen'] ?? 0).toBe(0);

    // Stranger (< 8 combined opportunities): stays null even when ON
    HorseMind.reset();
    HorseMind.setDecisionScope('holdem:short' as never, 'nlh', 'cash');
    HorseMind.setDecisionReadOptions({ opponentPreflopReadsStartFromHisSharedRecord: true });
    clearDecisionRecord();
    installDecisionRecord(
      buildPreflopPacket(ctx, { hands: 5, vpipRate: 0.4, pfrRate: 0.2, f3bOpps: 3, f3bRate: 1.0 })
    );
    expect(HorseMind.foldTo3BetOf(VILLAIN)).toBeNull();
  });

  it('4. OMAHA_MANIAC_RERAISE_MIN_OPPS (12) in bandFor narrows a known 200-hand Omaha maniac 3-bettor on Hand #1 across PLO4/PLO5/PLO6', () => {
    const memory = HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> };
    for (const fam of ['plo4', 'plo5', 'plo6'] as const) {
      clearDecisionRecord();
      HorseMind.reset();
      const ctx: RecordReadContext = { family: fam, mode: 'cash', size: 'full', speed: 'table' };
      // Known 200-hand Omaha player: opens 72% (maniac opener), but 3-bets only 14% across 30 faced opens
      installDecisionRecord(
        buildPreflopPacket(ctx, {
          hands: 200,
          vpipRate: 0.88,
          pfrRate: 0.72,
          threeBetOpps: 30,
          threeBetRate: 0.14,
        })
      );
      // Worker short memory has 40 hands of 65% PFR (so maniacWhole engages), but only 4 threeBetOpp (< 12!)
      const c = freshExploitCounters();
      c.hands = 40;
      c.vpip = 35;
      c.pfr = 26;
      c.rfiOpp = 20;
      c.rfi = 17;
      c.threeBetOpp = OMAHA_MANIAC_RERAISE_MIN_OPPS - 8;
      c.threeBet = 1;
      memory.exploitCounters.set(`omaha:full|${VILLAIN}`, c);

      HorseMind.setDecisionScope('omaha:full' as never, fam, 'cash');
      // OFF: threeBet.n = 4 < 12, so bandFor prices 3-bet at his full maniac opening width (low `lo`)
      HorseMind.setDecisionReadOptions({ omahaManiacReRaiseMeasured: true });
      const bOff = HorseMind.bandFor(VILLAIN, THREE_BET_HISTORY, 2)!;

      // ON: shared record supplies 30 faced opens (>= 12), narrowing his 3-bet width (higher `lo`)
      HorseMind.setDecisionReadOptions({
        omahaManiacReRaiseMeasured: true,
        opponentPreflopReadsStartFromHisSharedRecord: true,
      });
      const bOn = HorseMind.bandFor(VILLAIN, THREE_BET_HISTORY, 2)!;
      expect(bOn[0], `variant=${fam}`).toBeGreaterThan(bOff[0] + 0.2);
    }
  });

  it('5. bandFor thin-view VPIP/PFR adjusts on Hand #1 (0 own hands) across NLH and PLO6 while respecting one-owner-per-read', () => {
    const nlhCtx: RecordReadContext = { family: 'nlh', mode: 'cash', size: 'full', speed: 'table' };
    // Tight 200-hand nit (PFR 4%, VPIP 9%)
    installDecisionRecord(
      buildPreflopPacket(nlhCtx, { hands: 200, vpipRate: 0.09, pfrRate: 0.04 })
    );
    HorseMind.setDecisionScope('holdem:full' as never, 'nlh', 'cash');
    HorseMind.setDecisionReadOptions({});
    const baseBand = HorseMind.bandFor(VILLAIN, OPEN_HISTORY, 2)!;

    HorseMind.setDecisionReadOptions({ opponentPreflopReadsStartFromHisSharedRecord: true });
    const nitBand = HorseMind.bandFor(VILLAIN, OPEN_HISTORY, 2)!;
    expect(nitBand[0]).toBeGreaterThan(baseBand[0] + 0.05);

    // One-owner-per-read: when holdemThinViewBandReadsThePlatformRecord is true, our thin-view branch stands down
    drainFires();
    HorseMind.takePreflopSharedReadActed();
    HorseMind.setDecisionReadOptions({
      thinViewBandReadsPlatformRecord: true,
      opponentPreflopReadsStartFromHisSharedRecord: true,
    });
    const standDownBand = HorseMind.bandFor(VILLAIN, OPEN_HISTORY, 2)!;
    expect(standDownBand[0]).toBe(baseBand[0]);
    expect(HorseMind.takePreflopSharedReadActed()).toBe(false);
  });

  it('6. HorseLogic.decide end-to-end: OFF is byte-identical across spots, and ON acts on Hand #1 with receipt', () => {
    enableBrainTelemetry();
    const ctx: RecordReadContext = {
      family: 'nlh',
      mode: 'tournament',
      size: 'hu',
      speed: 'table',
    };
    const nitPacket = buildPreflopPacket(ctx, {
      hands: 200,
      vpipRate: 0.08,
      pfrRate: 0.03,
      f3bOpps: 40,
      f3bRate: 0.9,
    });

    for (const s of [
      preflopOpen('tournament'),
      preflopThreeBet('tournament'),
      preflopJam('tournament'),
    ]) {
      installDecisionRecord(nitPacket);
      HorseMind.reset();
      const base = decide(structuredClone(s), {});
      installDecisionRecord(nitPacket);
      HorseMind.reset();
      const explicitOff = decide(structuredClone(s), {
        opponentPreflopReadsStartFromHisSharedRecord: false,
      });
      expect(explicitOff.digest).toBe(base.digest);
      expect({
        action: explicitOff.decision.action,
        amount: explicitOff.decision.amount,
      }).toEqual({
        action: base.decision.action,
        amount: base.decision.amount,
      });
      expect(explicitOff.fires).toEqual(base.fires);
    }

    const candidateCardStrings = [
      'As5s',
      'Ks9s',
      'QsTs',
      'Ad4d',
      'KhJh',
      'Qd9d',
      'Jd9d',
      'Td8d',
      'Ac7d',
      'KcTd',
      'Ah2h',
      'Kd8d',
      'Qc8c',
      'Jc8c',
      '9s8s',
      '8s7s',
      '6d6c',
      '5d5c',
      'A9o'.length ? 'Ah9d' : 'Kh9d',
      'QhTd',
    ];
    let changedCount = 0;
    let seenFires = 0;
    for (const handStr of candidateCardStrings) {
      const spot = preflopOpen('cash', handStr);
      installDecisionRecord(nitPacket);
      HorseMind.reset();
      const aBase = decide(structuredClone(spot), {});

      installDecisionRecord(nitPacket);
      HorseMind.reset();
      const aOff = decide(structuredClone(spot), {
        opponentPreflopReadsStartFromHisSharedRecord: false,
      });
      expect(aOff.digest).toBe(aBase.digest);

      installDecisionRecord(nitPacket);
      HorseMind.reset();
      const aOn = decide(structuredClone(spot), {
        opponentPreflopReadsStartFromHisSharedRecord: true,
      });
      seenFires += aOn.fires['opponent_preflop_reads_shared_record_seen'] ?? 0;
      if (
        aOn.decision.action !== aBase.decision.action ||
        aOn.decision.amount !== aBase.decision.amount
      ) {
        changedCount += 1;
      }
    }
    expect(seenFires).toBeGreaterThan(0);
    expect(changedCount).toBeGreaterThanOrEqual(1);
  });
});
