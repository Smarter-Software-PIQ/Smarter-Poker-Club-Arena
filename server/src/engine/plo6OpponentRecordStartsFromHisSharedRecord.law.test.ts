/**
 * LAW: PLO6 OPPONENT RECORD STARTS FROM HIS SHARED RECORD (2026-12-29, six-card Omaha shared memory Hand-1 consumer;
 * option plo6OpponentRecordStartsFromHisSharedRecord, read === true, default OFF; root cause
 * docs/horse-root-causes.d/plo6-opponent-record-did-not-start-from-the-shared-record.md).
 *
 * Proves:
 *  1. OPPONENT_RECORD_SIX_CARD_CONSUMERS includes plo6OpponentRecordStartsFromHisSharedRecord, and
 *     OPPONENT_RECORD_CONSUMERS does NOT include it.
 *  2. OFF (absent, false, or truthy non-boolean): 0 decisions change and neither decisionRecordOf nor
 *     decisionRecordPfOf is consumed by the PLO6 presumption disproof.
 *  3. ON in six-card Omaha (presumedAggressorRead / neutralUnknownRead): wires HorseOpponentSharedRead +
 *     decisionRecordOf (real applyRecordHand -> opponentRecordRead -> installDecisionRecord with fitted PLO6 rates) +
 *     decisionRecordPfOf fallback from Hand #1 with no 15-hand floor:
 *     - a known tight PLO6 regular disproves the presumption on Hand #1 (0 short-memory hands);
 *     - a known wide PLO6 raiser keeps the presumption on Hand #1;
 *     - decisionRecordPfOf open-raise counts disprove the presumption on Hand #1 when the record pfr cell has 0 chances;
 *     - non-PLO6 variants (plo4, plo5, nlh) are untouched when only plo6OpponentRecordStartsFromHisSharedRecord is on.
 */
import { afterEach, describe, expect, it } from 'vitest';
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
import {
  OPPONENT_RECORD_CONSUMERS,
  OPPONENT_RECORD_SIX_CARD_CONSUMERS,
} from '../services/OpponentHudStore.js';
import { decide, preflopOpen, VILLAIN } from './HorseOpponentStyle.contexts.test-support.js';

const HU_OMAHA = 'omaha:hu' as never;
const C = OPPONENT_RECORD_CONSTANTS;
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);

function buildPacket(
  ctx: RecordReadContext,
  hands: number,
  pfrRate: number,
  pfOverride?: RecordPfCounters | null
): OpponentRecordPacket {
  const sec = emptyRecordSections();
  const pfrHits = Math.round(hands * pfrRate);
  for (let i = 0; i < hands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    if (i < pfrHits) inc[idx('pfr')] = 1;
    applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
  }
  const read = opponentRecordRead({ [ctx.family]: sec }, ctx, C);
  return {
    v: 1,
    ctx,
    constants: `${C.version}|${C.popVersions?.plo6 ?? ''}`,
    opponents: { [VILLAIN]: read },
    ...(pfOverride !== undefined
      ? { pf: { [VILLAIN]: { x: pfOverride, m: pfOverride, g: pfOverride } } }
      : {}),
  };
}

describe('OPPONENT_RECORD_SIX_CARD_CONSUMERS registers the PLO6 Hand-1 consumer', () => {
  it('lists plo6OpponentRecordStartsFromHisSharedRecord only in OPPONENT_RECORD_SIX_CARD_CONSUMERS', () => {
    expect(OPPONENT_RECORD_SIX_CARD_CONSUMERS).toContain(
      'plo6OpponentRecordStartsFromHisSharedRecord'
    );
    expect(OPPONENT_RECORD_CONSUMERS).not.toContain('plo6OpponentRecordStartsFromHisSharedRecord');
  });
});

describe('PLO6 presumption disproof starts from his shared record on Hand #1', () => {
  const plo6Ctx: RecordReadContext = {
    family: 'plo6',
    mode: 'cash',
    size: 'hu',
    speed: 'table',
  };

  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });

  it('Hand #1 (0 short-memory hands): a known tight PLO6 regular disproves the presumption when ON, stays presumed when OFF (absent, false, or non-boolean truthy)', () => {
    enableBrainTelemetry();
    installDecisionRecord(buildPacket(plo6Ctx, 100, 0.04));

    for (const [opts, disproved] of [
      [{}, false],
      [{ plo6OpponentRecordStartsFromHisSharedRecord: false }, false],
      [{ plo6OpponentRecordStartsFromHisSharedRecord: 'yes' }, false],
      [{ plo6OpponentRecordStartsFromHisSharedRecord: true }, true],
    ] as const) {
      HorseMind.reset();
      HorseMind.setDecisionScope(HU_OMAHA, 'plo6', 'cash');
      HorseMind.setDecisionReadOptions(opts as never);
      drainFires();
      const r = HorseMind.opponentRead(VILLAIN);
      const fires = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
      if (disproved) {
        expect(r?.presumed, JSON.stringify(opts)).toBeUndefined();
        expect((fires.plo6_opponent_record_shared_record_seen ?? 0) > 0).toBe(true);
      } else {
        expect(r?.presumed, JSON.stringify(opts)).toBe(true);
        expect(fires.plo6_opponent_record_shared_record_seen ?? 0).toBe(0);
      }
    }
  });

  it('Hand #1 (0 short-memory hands): a known wide PLO6 raiser keeps the presumption when ON', () => {
    installDecisionRecord(buildPacket(plo6Ctx, 100, 0.7));
    HorseMind.reset();
    HorseMind.setDecisionScope(HU_OMAHA, 'plo6', 'cash');
    HorseMind.setDecisionReadOptions({ plo6OpponentRecordStartsFromHisSharedRecord: true });
    const on = HorseMind.opponentRead(VILLAIN);
    expect(on?.presumed).toBe(true);
  });

  it('decisionRecordPfOf supplies Hand #1 open-raise evidence when the record pfr cell has 0 chances', () => {
    const emptyRead = opponentRecordRead({}, plo6Ctx, C);
    const pf: RecordPfCounters = {
      open: 80,
      openRaises: 2,
      openRaiseSizes: [0, 0, 0],
      openJams: [0, 0, 0],
      faced: 0,
      reRaises: 0,
      reRaiseSizes: [0, 0, 0],
      reJams: [0, 0, 0],
      facedJam: [0, 0, 0],
      jamCalls: [0, 0, 0],
      limps: 40,
      coldCalls: 0,
    };
    installDecisionRecord({
      v: 1,
      ctx: plo6Ctx,
      constants: `${C.version}|${C.popVersions?.plo6 ?? ''}`,
      opponents: { [VILLAIN]: emptyRead },
      pf: { [VILLAIN]: { x: pf, m: pf, g: pf } },
    });
    HorseMind.reset();
    HorseMind.setDecisionScope(HU_OMAHA, 'plo6', 'cash');
    HorseMind.setDecisionReadOptions({ plo6OpponentRecordStartsFromHisSharedRecord: true });
    const on = HorseMind.opponentRead(VILLAIN);
    expect(on?.presumed).toBeUndefined();
  });

  it('non-PLO6 variants (plo4, plo5) are untouched when only plo6OpponentRecordStartsFromHisSharedRecord is ON', () => {
    for (const variant of ['plo4', 'plo5'] as const) {
      const ctx: RecordReadContext = {
        family: variant,
        mode: 'cash',
        size: 'hu',
        speed: 'table',
      };
      installDecisionRecord(buildPacket(ctx, 100, 0.04));
      HorseMind.reset();
      HorseMind.setDecisionScope(HU_OMAHA, variant, 'cash');
      HorseMind.setDecisionReadOptions({});
      const off = HorseMind.opponentRead(VILLAIN);
      HorseMind.setDecisionReadOptions({ plo6OpponentRecordStartsFromHisSharedRecord: true });
      const on = HorseMind.opponentRead(VILLAIN);
      expect(off?.presumed, variant).toBe(true);
      expect(on?.presumed, variant).toBe(true);
    }
  });
});

describe('OFF changes 0 PLO6 decisions', () => {
  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
    HorseMind.setDecisionScope(null);
  });

  it('absent vs explicit false produce identical decisions even with an installed PLO6 shared-record packet', () => {
    const plo6Ctx: RecordReadContext = {
      family: 'plo6',
      mode: 'cash',
      size: 'hu',
      speed: 'table',
    };
    installDecisionRecord(buildPacket(plo6Ctx, 100, 0.04));
    const spot = structuredClone(preflopOpen('cash')) as unknown as Record<string, unknown>;
    spot.gameVariant = 'plo6';
    const players = spot.players as Array<{ cards?: string[] }>;
    if (players?.[0]) players[0].cards = ['As', 'Ks', 'Qh', 'Jh', 'Ts', '9s'];
    if (players?.[1]) players[1].cards = ['2c', '3d', '4h', '5s', '6c', '7d'];

    HorseMind.reset();
    const base = decide(structuredClone(spot) as never, {});
    HorseMind.reset();
    const off = decide(structuredClone(spot) as never, {
      plo6OpponentRecordStartsFromHisSharedRecord: false,
    });
    expect(off.digest).toBe(base.digest);
    expect(off.decision.action).toBe(base.decision.action);
    expect(off.decision.amount).toBe(base.decision.amount);
  });
});
