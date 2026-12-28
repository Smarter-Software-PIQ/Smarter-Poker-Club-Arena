/**
 * LAW: THE OPPONENT READ STARTS FROM HIS SHARED RECORD (HorseOpponentSharedRead.ts; shared memory swarm, worker
 * shm-read, 2026-12-27). The arithmetic every use of the shared record stands on.
 *
 * Producers: the shared level of law 7 is the real read of the one opponent record (applyRecordHand ->
 * opponentRecordRead with the production constants OPPONENT_RECORD_CONSTANTS), turned into a level by
 * sharedLevelFromRecord; laws 1 to 6 make their levels from public counts with sharedLevelFromCounts.
 *
 * What holds:
 *   1. nothing known is people's rate exactly; no record is the old formula exactly (hits + K0 x pop) / (chances + K0);
 *   2. no hand floor: ONE event moves the estimate, and five events move it only a little (bounded);
 *   3. a long record is the player: 1,400 chances at his rate read his rate, whatever people do;
 *   4. the record is a prior, not a swap: it never counts for more than the drift cap against this session, so a
 *      player who changes today is followed;
 *   5. a session already inside the record is counted once;
 *   6. the pair (prior, priorChances) reproduces the estimate through the session formula a second reader uses
 *      (one read, not two); unusable inputs answer null; a level typed by hand is no record; deterministic;
 *   7. the level made from the one record carries the record's OWN people's rate and strength, so the counts rebuilt
 *      from its mean are the record's (whatever pop / popStrength a caller passes beside it).
 */
import { describe, expect, it } from 'vitest';
import {
  recordPeoplePrior,
  sharedLevelFromCounts,
  sharedLevelFromRecord,
  sharedPriorOf,
  sharedRateBeyond,
  sharedRateRead,
  type SharedLevel,
} from './HorseOpponentSharedRead.js';
import { betaCdf } from './HorseOpponentExploit.js';
import { opponentRecordRead } from './opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './opponentRecord/OpponentRecordConstants.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  emptyRecordSections,
} from './opponentRecord/OpponentRecordSections.js';

const base = { pop: 0.2, popStrength: 24, drift: 64, sessionInShared: false } as const;
const level = (hits: number, chances: number): SharedLevel =>
  sharedLevelFromCounts(hits, chances, 0.2, 24)!;

describe('the opponent read starts from his shared record', () => {
  it('1. nothing known is people; no record is the old formula', () => {
    expect(sharedRateRead({ ...base, shared: null, session: null })!.rate).toBe(0.2);
    const r = sharedRateRead({ ...base, shared: null, session: { hits: 5, chances: 5 } })!;
    expect(r.rate).toBeCloseTo((5 + 24 * 0.2) / (5 + 24), 12);
    expect(r.priorChances).toBe(24);
    expect(r.sharedChances).toBe(0);
    // an empty record is no record
    expect(sharedRateRead({ ...base, shared: level(0, 0), session: null })!.rate).toBe(0.2);
  });

  it('2. no hand floor: one event moves it, five move it a little', () => {
    const one = sharedRateRead({ ...base, shared: null, session: { hits: 1, chances: 1 } })!;
    expect(one.rate).toBeGreaterThan(0.2);
    const five = sharedRateRead({ ...base, shared: null, session: { hits: 5, chances: 5 } })!;
    expect(five.rate - 0.2).toBeLessThanOrEqual(5 / (5 + 24));
    expect(five.rate).toBeLessThan(0.35);
    // through the shared level too: five chances on record, nothing this session
    const rec5 = sharedRateRead({ ...base, shared: level(5, 5), session: null })!;
    expect(rec5.rate).toBeCloseTo(five.rate, 12);
    const rec1 = sharedRateRead({ ...base, shared: level(1, 1), session: null })!;
    expect(rec1.rate).toBeCloseTo(one.rate, 12);
  });

  it('3. a long record is the player', () => {
    const r = sharedRateRead({ ...base, shared: level(980, 1400), session: null })!;
    expect(Math.abs(r.rate - 0.7)).toBeLessThan(0.01);
    expect(r.priorChances).toBe(64);
    expect(r.sharedChances).toBe(1400);
  });

  it('4. a prior, not a swap: today is followed', () => {
    const rec = level(140, 1400);
    const today = sharedRateRead({ ...base, shared: rec, session: { hits: 20, chances: 20 } })!;
    // 20 straight against a 1,400-chance record of 10%: the cap of 64 chances lets today through
    expect(today.rate).toBeCloseTo((20 + 64 * rec.mean) / 84, 12);
    expect(today.rate).toBeGreaterThan(0.3);
    // with no cap the record is simply added and today barely shows
    const added = sharedRateRead({
      ...base,
      drift: Infinity,
      shared: rec,
      session: { hits: 20, chances: 20 },
    })!;
    expect(added.rate).toBeLessThan(0.12);
    // a cap under people's strength is the measured case of a frequency whose sessions swing more than players differ
    const low = sharedRateRead({
      ...base,
      drift: 8,
      shared: null,
      session: { hits: 3, chances: 3 },
    })!;
    expect(low.priorChances).toBe(8);
    expect(low.prior).toBe(0.2);
    // more chances on record never widen the estimate's spread at the same mean
    const thin = sharedRateRead({ ...base, shared: level(2, 5), session: null })!;
    const thick = sharedRateRead({ ...base, shared: level(12, 30), session: null })!;
    expect(thick.priorChances).toBeGreaterThan(thin.priorChances);
  });

  it('5. a session inside the record is counted once', () => {
    // record: 40 chances, 30 hits, of which this session is 10 chances, 10 hits
    const rec = level(30, 40);
    const inside = sharedPriorOf({
      ...base,
      sessionInShared: true,
      shared: rec,
      session: { hits: 10, chances: 10 },
    })!;
    expect(inside.sharedChances).toBe(30);
    expect(inside.prior).toBeCloseTo((20 + 24 * 0.2) / 54, 12);
    const r = sharedRateRead({
      ...base,
      drift: Infinity,
      sessionInShared: true,
      shared: rec,
      session: { hits: 10, chances: 10 },
    })!;
    // taken out and put back: the record's own mean
    expect(r.rate).toBeCloseTo(rec.mean, 12);
  });

  it('6. one read, not two; null on unusable inputs; a hand-typed level is no record; deterministic', () => {
    const input = { ...base, shared: level(36, 80), session: { hits: 4, chances: 6 } };
    const pr = sharedPriorOf(input)!;
    const r = sharedRateRead(input)!;
    expect(r.rate).toBeCloseTo((4 + pr.priorChances * pr.prior) / (6 + pr.priorChances), 12);
    expect(sharedRateRead(input)).toEqual(r);
    expect(sharedRateRead({ ...input, pop: Number.NaN })).toBeNull();
    expect(sharedRateRead({ ...input, popStrength: 0 })).toBeNull();
    expect(sharedLevelFromCounts(1, 1, Number.NaN, 24)).toBeNull();
    // a raw rate typed by hand (1 of 1 = 100%) is not a level: read as no record
    const forged = { mean: 1, chances: 1, strength: 24, pop: 0.2 } as unknown as SharedLevel;
    const f = sharedRateRead({ ...base, shared: forged, session: null })!;
    expect(f.rate).toBe(0.2);
    expect(f.sharedChances).toBe(0);
    // the credibility a floor stood in for: grows with evidence at the same raw rate
    const few = sharedRateRead({ ...base, shared: null, session: { hits: 3, chances: 3 } })!;
    const many = sharedRateRead({ ...base, shared: null, session: { hits: 30, chances: 30 } })!;
    expect(sharedRateBeyond(many, 0.5, betaCdf)).toBeGreaterThan(
      sharedRateBeyond(few, 0.5, betaCdf)
    );
    expect(sharedRateBeyond(few, 0.5, betaCdf)).toBeLessThan(0.5);
  });

  it("7. the level from the one record carries the record's own people rate and strength", () => {
    const C = OPPONENT_RECORD_CONSTANTS;
    const ctx = { family: 'plo4', mode: 'tournament', size: 'hu', speed: 'table' } as const;
    const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
    // 200 heads-up tournament hands; he re-raises 60 of 100 chances
    const plo4 = emptyRecordSections();
    for (let i = 0; i < 200; i++) {
      const inc = RECORD_FIELDS.map(() => 0);
      inc[idx('hands')] = 1;
      if (i % 2 === 0) {
        inc[idx('threeBetOpp')] = 1;
        if (i % 10 < 6) inc[idx('threeBet')] = 1;
      }
      applyRecordHand(plo4, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
    }
    const read = opponentRecordRead({ plo4 }, ctx, C).threeBet;
    const people = recordPeoplePrior('threeBet', ctx, C)!;
    const lv = sharedLevelFromRecord(read, 'threeBet', ctx, C)!;
    expect(lv.chances).toBe(read.post[1]);
    expect(lv.chances).toBe(100);
    expect(lv.strength).toBe(C.K.threeBet);
    expect(lv.pop).toBe(people.pop);
    // the counts rebuilt from the mean are the record's: his 60 hits plus people's pseudo-hits
    expect(lv.mean * (lv.chances + lv.strength)).toBeCloseTo(60 + C.K.threeBet * people.pop, 9);
    // a caller that passes ANOTHER people rate and strength beside the level does not move the read
    const a = sharedRateRead({
      ...people,
      drift: Infinity,
      sessionInShared: false,
      shared: lv,
      session: null,
    })!;
    const b = sharedRateRead({
      pop: 0.9,
      popStrength: 500,
      drift: Infinity,
      sessionInShared: false,
      shared: lv,
      session: null,
    })!;
    expect(b.rate).toBe(a.rate);
    expect(a.rate).toBeCloseTo(read.mean, 12);
    // no record of him: people's rate of the same declaration
    const none = opponentRecordRead({}, ctx, C).threeBet;
    const nl = sharedLevelFromRecord(none, 'threeBet', ctx, C)!;
    expect(
      sharedRateRead({ ...people, drift: 32, sessionInShared: false, shared: nl, session: null })!
        .rate
    ).toBe(people.pop);
    expect(sharedLevelFromRecord(null, 'threeBet', ctx, C)).toBeNull();
  });
});
