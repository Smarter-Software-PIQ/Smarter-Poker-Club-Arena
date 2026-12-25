/**
 * Emits, as JSON on stdout, the rows the decision-record writer sends (server/src/services/HorseDecisionRecords.ts),
 * built by the real builders in server/src/engine/HorseDecisionRecord.ts, for scripts/ci/test-horse-decision-records.py:
 * a Horse-only cash hand, a tournament hand a person was dealt into whose decisions carry a person's planted cards in
 * every string a decision can carry, and the same person's own decision (which must not be kept).
 * Run from server/: node --import tsx ../scripts/ci/fixtures/horse-decision-records/emit-rows.ts
 */
import {
  buildHorseDecisionRecordCore,
  horseDecisionRecordRow,
  noteHorseDecisionRecord,
  type PendingHorseDecisionRecord,
} from '../../../../server/src/engine/HorseDecisionRecord.js';
import type { HorseDecision } from '../../../../server/src/types.js';

const H1 = '00000000-0000-4000-8000-0000000000a1';
const H2 = '00000000-0000-4000-8000-0000000000a2';
const P1 = '00000000-0000-4000-8000-0000000000b1';
const roster = [
  { userId: H1, isHorse: true },
  { userId: H2, isHorse: true },
  { userId: P1, isHorse: false },
];

const cash: PendingHorseDecisionRecord[] = [];
noteHorseDecisionRecord(
  cash,
  H1,
  buildHorseDecisionRecordCore({ action: 'call', thinkTime: 1 } as HorseDecision, {
    evSites: [
      {
        site: 'river_call',
        candidates: [
          { action: 'fold', amount: null, ev: 0 },
          { action: 'call', amount: null, ev: 3.21 },
        ],
      },
    ],
  }),
  { seat: 1, actionOrdinal: 7, executed: 'call', decided: 'call' }
);
noteHorseDecisionRecord(cash, H2, { r: 'reference' }, { seat: 3, actionOrdinal: 8, executed: 'fold' });

const planted = buildHorseDecisionRecordCore(
  {
    action: 'fold',
    thinkTime: 1,
    preflopAuthority: { events: [{ branch: 'As Kd' }], intent: { a: 'fold', receipt: 'Qh' } },
    holeCards: ['As', 'Kd'],
  } as unknown as HorseDecision,
  {
    ruleReceipts: [
      { receipt: 'JcTh', before: { action: 'call', amount: null }, after: { action: 'fold', amount: null } },
      {
        receipt: 'holdemTournamentAllInCallIsPriced',
        before: { action: 'call', amount: null },
        after: { action: 'fold', amount: null },
      },
    ],
    tournamentNote: { sources: ['9s9h'], bubbleFactor: 1.4, bubbleRiskChips: 2000 },
  }
);
const trn: PendingHorseDecisionRecord[] = [];
noteHorseDecisionRecord(trn, H1, planted, {
  seat: 2,
  actionOrdinal: 4,
  executed: 'fold',
  decided: 'fold',
  optionReceipts: [{ option: 'holdemTournamentAllInCallIsPriced', before: 'call', after: 'fold' }],
});
// the person's own decision: never kept
noteHorseDecisionRecord(trn, P1, { r: 'reference' }, { seat: 5, actionOrdinal: 5, executed: 'raise' });

const rows = [
  horseDecisionRecordRow(
    '00000000-0000-4000-8000-0000000000c1',
    { playedAt: '2026-12-13T20:00:00Z', hasHuman: false, tournament: false, gameVariant: 'plo4', bigBlind: 2 },
    cash,
    roster
  ),
  horseDecisionRecordRow(
    '00000000-0000-4000-8000-0000000000c2',
    { playedAt: '2026-12-13T20:01:00Z', hasHuman: true, tournament: true, gameVariant: 'nlh', bigBlind: 400 },
    trn,
    roster
  ),
];
process.stdout.write(JSON.stringify(rows));
