import { describe, expect, it } from 'vitest';
import {
  RECORD_FIELDS,
  emptyRecordSections,
  applyRecordHand,
  type OpponentRecordSections,
} from './OpponentRecordSections.js';
import {
  opponentRecordRead,
  RECORD_STAT_NAMES,
  type RecordReadConstants,
} from './OpponentRecordRead.js';

// Test constants only (the production ones are fitted on people: scripts/opponent-record-fit.ts).
const flat = (v: number) =>
  Object.fromEntries(RECORD_STAT_NAMES.map((s) => [s, v])) as Record<
    (typeof RECORD_STAT_NAMES)[number],
    number
  >;
const C: RecordReadConstants = {
  version: 'test',
  pop: Object.fromEntries(
    RECORD_STAT_NAMES.map((s) => [
      s,
      { plo4: { any: 0.3 }, plo5: { any: 0.35 }, nlh: { any: 0.25 } },
    ])
  ) as unknown as RecordReadConstants['pop'],
  K: flat(20),
  rhoContext: flat(0.8),
  rhoGame: flat(0.5),
};
const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
/** a record of `hands` hands where he raises preflop (pfr) in `share` of them, in one context */
function maniac(
  s: OpponentRecordSections,
  ctx: Parameters<typeof applyRecordHand>[1],
  hands: number,
  share: number,
  t0: number
) {
  for (let i = 0; i < hands; i++) {
    const inc = RECORD_FIELDS.map(() => 0);
    inc[idx('hands')] = 1;
    inc[idx('vpip')] = 1;
    if (i < hands * share) inc[idx('pfr')] = 1;
    applyRecordHand(s, ctx, t0 + i, (t0 + i).toString(16).padStart(12, '0'), inc);
  }
}
describe('the one opponent record: the accessor', () => {
  it('SJ2d: his first PLO5 hand (no PLO5 row at all) is read from his PLO4 and NLH rows, not the population', () => {
    const plo4 = emptyRecordSections();
    maniac(plo4, { mode: 'cash', size: 'full', speed: 'table' }, 1000, 0.6, 1e6);
    const nlh = emptyRecordSections();
    maniac(nlh, { mode: 'cash', size: 'short', speed: 'lightning' }, 500, 0.6, 2e6);
    const r = opponentRecordRead(
      { plo4, nlh },
      { family: 'plo5', mode: 'cash', size: 'hu', speed: 'table' },
      C
    );
    expect(r.pfr.n[0]).toBe(0);
    expect(r.pfr.mean).toBeGreaterThan(0.35 + 3 * r.pfr.sd); // beyond the population, credibly
    expect(r.pfr.mean).toBeLessThan(0.6); // a prior, not his raw PLO4 rate
    const none = opponentRecordRead(
      {},
      { family: 'plo5', mode: 'cash', size: 'hu', speed: 'table' },
      C
    );
    expect(none.pfr.mean).toBeCloseTo(0.35, 10);
  });
  it('SJ2c: another size or speed of the same game reads strictly between the population and his record', () => {
    const plo4 = emptyRecordSections();
    maniac(plo4, { mode: 'cash', size: 'full', speed: 'table' }, 300, 0.6, 1e6);
    for (const ctx of [
      { size: 'hu', speed: 'table' },
      { size: 'short', speed: 'lightning' },
    ] as const) {
      const r = opponentRecordRead({ plo4 }, { family: 'plo4', mode: 'cash', ...ctx }, C);
      expect(r.pfr.mean).toBeGreaterThan(0.3);
      expect(r.pfr.mean).toBeLessThan(0.6);
    }
  });
  it('is identical for the same record whatever table, worker or order asks (pure)', () => {
    const plo4 = emptyRecordSections();
    maniac(plo4, { mode: 'cash', size: 'full', speed: 'table' }, 300, 0.6, 1e6);
    const ctx = { family: 'plo4', mode: 'cash', size: 'full', speed: 'table' } as const;
    const a = JSON.stringify(opponentRecordRead({ plo4 }, ctx, C));
    expect(
      JSON.stringify(opponentRecordRead(JSON.parse(JSON.stringify({ plo4 })), ctx, C)) === a
    ).toBe(true);
  });
  it('moves after ONE opportunity, monotonically (no count floor)', () => {
    const ctx = { mode: 'cash', size: 'full', speed: 'table' } as const;
    let prev = opponentRecordRead({}, { family: 'nlh', ...ctx }, C).pfr.mean;
    const s = emptyRecordSections();
    for (let i = 1; i <= 5; i++) {
      maniac(s, ctx, 1, 1, 1e6 + i);
      const m = opponentRecordRead({ nlh: s }, { family: 'nlh', ...ctx }, C).pfr.mean;
      expect(m).toBeGreaterThan(prev);
      prev = m;
    }
  });
});
