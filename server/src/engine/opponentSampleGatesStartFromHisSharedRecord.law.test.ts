/**
 * LAW: OPPONENT SAMPLE GATES START FROM HIS SHARED RECORD (2026-12-28, shared memory Hand-1 consumer; option
 * opponentSampleGatesStartFromHisSharedRecord, read === true, default OFF; root cause
 * docs/horse-root-causes.d/opponent-sample-gates-did-not-start-from-the-shared-record.md).
 *
 * Proves:
 *  1. OPPONENT_RECORD_CONSUMERS includes opponentSampleGatesStartFromHisSharedRecord.
 *  2. OFF (absent, false, or truthy non-boolean): 0 decisions change and neither decisionRecordOf nor
 *     decisionRecordPfOf is consumed by the sample gates.
 *  3. ON in Hold'em (where holdemManiacSampleGate is on): wires HorseOpponentSharedRead + decisionRecordOf
 *     (real applyRecordHand -> opponentRecordRead -> installDecisionRecord) + decisionRecordPfOf fallback from
 *     Hand #1 with no hand-count floor:
 *     - a known maniac from his shared record is read on Hand #1 (0 short-memory hands);
 *     - a known tight regular from his shared record is protected against early-session raises;
 *     - decisionRecordPfOf re-raise counts engage on Hand #1 when the record's threeBet cell has 0 chances;
 *     - with no shared record loaded, 8 straight HU raises engage while 3 do not.
 *  4. ON in Omaha (presumedAggressorRead): wires the three-level shared-record prior from Hand #1 with no
 *     15-hand floor:
 *     - a known tight regular disproves the presumption on Hand #1 (0 short-memory hands);
 *     - a known wide raiser keeps the presumption on Hand #1.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  maniacRaiseWidth,
  opponentExploitRead,
  withManiacSampleGate,
} from './HorseOpponentExploit.js';
import { withManiacPosteriorGate } from './HorseOpponentSharedGate.js';
import { HorseMind } from './HorseMind.js';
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
import { OPPONENT_RECORD_CONSUMERS } from '../services/OpponentHudStore.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  decide,
  install,
  preflopJam,
  preflopOpen,
  preflopThreeBet,
  VILLAIN,
} from './HorseOpponentStyle.contexts.test-support.js';

const HU_NLH = 'holdem:hu' as never;
const HU_PLO4 = 'omaha:hu' as never;
const C = OPPONENT_RECORD_CONSTANTS;
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);

function buildPacket(
  ctx: RecordReadContext,
  hands: number,
  pfrRate: number,
  threeBetOpps = 0,
  threeBetRate = 0,
  pfOverride?: RecordPfCounters | null
): OpponentRecordPacket {
  const sec = emptyRecordSections();
  const pfrHits = Math.round(hands * pfrRate);
  const tbHits = Math.round(threeBetOpps * threeBetRate);
  for (let i = 0; i < hands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    if (i < pfrHits) inc[idx('pfr')] = 1;
    if (i < threeBetOpps) {
      inc[idx('threeBetOpp')] = 1;
      if (i < tbHits) inc[idx('threeBet')] = 1;
    }
    applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
  }
  const read = opponentRecordRead({ [ctx.family]: sec }, ctx, C);
  return {
    v: 1,
    ctx,
    constants: C.version,
    opponents: { [VILLAIN]: read },
    ...(pfOverride !== undefined
      ? { pf: { [VILLAIN]: { x: pfOverride, m: pfOverride, g: pfOverride } } }
      : {}),
  };
}

describe('OPPONENT_RECORD_CONSUMERS registers the Hand-1 consumer', () => {
  it('lists opponentSampleGatesStartFromHisSharedRecord', () => {
    expect(OPPONENT_RECORD_CONSUMERS).toContain('opponentSampleGatesStartFromHisSharedRecord');
  });
});

describe("Hold'em sample gate starts from his shared record on Hand #1", () => {
  const nlhCtx: RecordReadContext = {
    family: 'nlh',
    mode: 'tournament',
    size: 'hu',
    speed: 'table',
  };

  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });

  it('Hand #1 (0 short-memory hands): a known maniac is read immediately when ON, and unread when OFF', () => {
    enableBrainTelemetry();
    const packet = buildPacket(nlhCtx, 80, 0.85);
    installDecisionRecord(packet);

    for (const [opts, expected] of [
      [{ holdemManiacSampleGate: true }, false],
      [{ holdemManiacSampleGate: true, opponentSampleGatesStartFromHisSharedRecord: false }, false],
      [{ holdemManiacSampleGate: true, opponentSampleGatesStartFromHisSharedRecord: 'yes' }, false],
      [{ holdemManiacSampleGate: true, opponentSampleGatesStartFromHisSharedRecord: true }, true],
    ] as const) {
      HorseMind.reset();
      HorseMind.setDecisionScope(HU_NLH, 'nlh', 'tournament');
      HorseMind.setDecisionReadOptions(opts as never);
      drainFires();
      const r = HorseMind.opponentRead(VILLAIN);
      const fires = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
      expect(maniacRaiseWidth(r) !== null, JSON.stringify(opts)).toBe(expected);
      if (expected) {
        expect(r?.maniacPosterior?.sharedPfrChances).toBeGreaterThan(0);
        expect(r?.maniacPosterior?.pfrBeyondLine).toBe(true);
        expect((fires.opponent_sample_gate_shared_record_seen ?? 0) > 0).toBe(true);
      } else {
        expect(r).toBeNull();
        expect(fires.opponent_sample_gate_shared_record_seen ?? 0).toBe(0);
      }
    }
  });

  it('a known tight regular from his shared record is protected even after 6 straight raises today', () => {
    const tightPacket = buildPacket(nlhCtx, 120, 0.18);
    installDecisionRecord(tightPacket);
    install(
      { stats: { hands: 6, aggr: 6, passive: 0 }, counters: raiser({ hands: 6, pfr: 1, rfi: 1 }) },
      'tournament',
      'hu'
    );
    HorseMind.setDecisionScope(HU_NLH, 'nlh', 'tournament');
    HorseMind.setDecisionReadOptions({
      holdemManiacSampleGate: true,
      opponentSampleGatesStartFromHisSharedRecord: true,
    });
    const r = HorseMind.opponentRead(VILLAIN);
    expect(r?.maniacPosterior?.sharedPfrChances).toBeGreaterThan(0);
    expect(r?.maniacPosterior?.pfrBeyondLine).toBe(false);
    expect(maniacRaiseWidth(r)).toBeNull();
  });

  it('decisionRecordPfOf supplies Hand #1 re-raise evidence when the record threeBet cell has 0 chances', () => {
    const emptyRead = opponentRecordRead({}, nlhCtx, C);
    const pf: RecordPfCounters = {
      open: 0,
      openRaises: 0,
      openRaiseSizes: [0, 0, 0],
      openJams: [0, 0, 0],
      faced: 20,
      reRaises: 14,
      reRaiseSizes: [0, 0, 0],
      reJams: [0, 0, 0],
      facedJam: [0, 0, 0],
      jamCalls: [0, 0, 0],
      limps: 0,
      coldCalls: 0,
    };
    installDecisionRecord({
      v: 1,
      ctx: nlhCtx,
      constants: C.version,
      opponents: { [VILLAIN]: emptyRead },
      pf: { [VILLAIN]: { x: pf, m: pf, g: pf } },
    });
    HorseMind.reset();
    HorseMind.setDecisionScope(HU_NLH, 'nlh', 'tournament');
    HorseMind.setDecisionReadOptions({
      holdemManiacSampleGate: true,
      opponentSampleGatesStartFromHisSharedRecord: true,
    });
    const r = HorseMind.opponentRead(VILLAIN);
    expect(r?.maniacPosterior?.sharedReChances).toBe(20);
    expect(r?.maniacPosterior?.reBeyondLine).toBe(true);
    expect(maniacRaiseWidth(r)).not.toBeNull();
  });

  it('with no shared record, no hand floor blocks 8 straight raises and 3 raises do not flip it', () => {
    clearDecisionRecord();
    const c8 = raiser({ hands: 8, pfr: 1, rfi: 1 });
    const c3 = raiser({ hands: 3, pfr: 1, rfi: 1 });
    expect(
      maniacRaiseWidth(
        withManiacSampleGate(opponentExploitRead(c8, HU_NLH, 'nlh'), c8, HU_NLH, 'nlh')
      )
    ).toBeNull();
    expect(
      maniacRaiseWidth(
        withManiacPosteriorGate(opponentExploitRead(c8, HU_NLH, 'nlh'), c8, HU_NLH, 'nlh', null)
      )
    ).not.toBeNull();
    expect(
      maniacRaiseWidth(
        withManiacPosteriorGate(opponentExploitRead(c3, HU_NLH, 'nlh'), c3, HU_NLH, 'nlh', null)
      )
    ).toBeNull();
  });

  it("without holdemManiacSampleGate, the option adds no gate in Hold'em", () => {
    installDecisionRecord(buildPacket(nlhCtx, 80, 0.85));
    HorseMind.reset();
    HorseMind.setDecisionScope(HU_NLH, 'nlh', 'tournament');
    HorseMind.setDecisionReadOptions({});
    const off = HorseMind.opponentRead(VILLAIN);
    HorseMind.setDecisionReadOptions({ opponentSampleGatesStartFromHisSharedRecord: true });
    const on = HorseMind.opponentRead(VILLAIN);
    expect(on?.maniacPosterior).toBeUndefined();
    expect(maniacRaiseWidth(on)).toBe(maniacRaiseWidth(off));
  });
});

describe('Omaha presumption disproof starts from his shared record on Hand #1', () => {
  const plo4Ctx: RecordReadContext = {
    family: 'plo4',
    mode: 'tournament',
    size: 'hu',
    speed: 'table',
  };

  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });

  it('Hand #1 (0 short-memory hands): a known tight regular disproves the presumption when ON, stays presumed when OFF', () => {
    enableBrainTelemetry();
    installDecisionRecord(buildPacket(plo4Ctx, 100, 0.1));

    HorseMind.reset();
    HorseMind.setDecisionScope(HU_PLO4, 'plo4', 'tournament');
    HorseMind.setDecisionReadOptions({});
    const off = HorseMind.opponentRead(VILLAIN);
    expect(off?.presumed).toBe(true);

    drainFires();
    HorseMind.setDecisionReadOptions({ opponentSampleGatesStartFromHisSharedRecord: true });
    const on = HorseMind.opponentRead(VILLAIN);
    const fires = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
    expect(on?.presumed).toBeUndefined();
    expect((fires.opponent_sample_gate_shared_record_seen ?? 0) > 0).toBe(true);
  });

  it('Hand #1 (0 short-memory hands): a known wide raiser keeps the presumption when ON', () => {
    installDecisionRecord(buildPacket(plo4Ctx, 100, 0.65));
    HorseMind.reset();
    HorseMind.setDecisionScope(HU_PLO4, 'plo4', 'tournament');
    HorseMind.setDecisionReadOptions({ opponentSampleGatesStartFromHisSharedRecord: true });
    const on = HorseMind.opponentRead(VILLAIN);
    expect(on?.presumed).toBe(true);
  });
});

describe('OFF changes 0 decisions', () => {
  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });

  it('absent vs explicit false produce identical decisions even with an installed shared-record packet', () => {
    const nlhCtx: RecordReadContext = {
      family: 'nlh',
      mode: 'tournament',
      size: 'hu',
      speed: 'table',
    };
    installDecisionRecord(buildPacket(nlhCtx, 80, 0.85));
    const spots = [
      preflopOpen('tournament'),
      preflopThreeBet('tournament'),
      preflopJam('tournament'),
    ];
    for (const s of spots) {
      HorseMind.reset();
      const base = decide(structuredClone(s), { holdemManiacSampleGate: true });
      HorseMind.reset();
      const off = decide(structuredClone(s), {
        holdemManiacSampleGate: true,
        opponentSampleGatesStartFromHisSharedRecord: false,
      });
      expect(off.digest).toBe(base.digest);
      expect(off.decision.action).toBe(base.decision.action);
      expect(off.decision.amount).toBe(base.decision.amount);
    }
  });
});
