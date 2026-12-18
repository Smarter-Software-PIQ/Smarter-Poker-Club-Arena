/**
 * The decision-record writer (HorseDecisionRecords.ts) can never fail, delay or change a hand: it never rejects and
 * never throws, whatever the database does (an error reply, a throw, a synchronous throw from the client, a hang
 * past its timeout); it HOLDS a hand past its ceilings and while it rests after a failure (2026-12-18: held, in
 * order, never shed; the stall, order, spill and overflow cases are in HorseDecisionRecords.hold.test.ts); and it
 * sends exactly one row per hand, Horse seats only. The hand save calls it with `void` after the hand's own commit (everyHorseDecisionKeepsItsRecord
 * law D), so the hand's settlement has already happened and does not wait.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  mode: 'ok' as 'ok' | 'error' | 'refuse' | 'throw' | 'sync_throw' | 'hang',
  sent: [] as unknown[],
  throttled: vi.fn(),
}));

vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: () => {
      if (h.mode === 'sync_throw') throw new Error('client exploded');
      return {
        upsert: (row: unknown) => ({
          abortSignal: async (signal: AbortSignal) => {
            h.sent.push(row);
            if (h.mode === 'error')
              return { error: { message: 'relation does not exist', code: '42P01' } };
            if (h.mode === 'refuse')
              return { error: { message: 'violates check constraint', code: '23514' } };
            if (h.mode === 'throw') throw new Error('network down');
            if (h.mode === 'hang')
              await new Promise((_, reject) =>
                signal.addEventListener('abort', () => reject(new Error('aborted')))
              );
            return { error: null };
          },
        }),
      };
    },
  },
}));
vi.mock('./errorReporter.js', () => ({ reportThrottled: h.throttled, reportError: vi.fn() }));

import {
  HORSE_DECISION_RECORDS_IN_FLIGHT_MAX,
  HORSE_DECISION_RECORDS_PER_MINUTE_MAX,
  HORSE_DECISION_RECORDS_REST_MIN_MS,
  HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS,
  horseDecisionRecordsTally,
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from './HorseDecisionRecords.js';
import type { PendingHorseDecisionRecord } from '../engine/HorseDecisionRecord.js';
import { horseDecisionRecordsLostTotal } from '../observability/engineInstruments.js';

const HAND = '11111111-2222-3333-4444-555555555555';
const HAND2 = '11111111-2222-3333-4444-666666666666';
const META = {
  playedAt: '2026-12-13T21:00:00.000Z',
  hasHuman: false,
  tournament: false,
  gameVariant: 'plo4',
  bigBlind: 2,
};
const ROSTER = [
  { userId: 'h1', isHorse: true },
  { userId: 'p1', isHorse: false },
];
const RECORDS: PendingHorseDecisionRecord[] = [
  { userId: 'h1', entry: { o: 4, s: 1, a: 'call', r: 'reference' } },
  { userId: 'p1', entry: { o: 5, s: 2, a: 'raise', r: 'reference' } },
];

beforeEach(() => {
  resetHorseDecisionRecordsWriterForTest();
  h.mode = 'ok';
  h.sent = [];
  h.throttled.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('the decision-record writer', () => {
  it('sends one row for the hand, Horse seats only, and counts it', async () => {
    expect(await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER)).toBe(1);
    expect(h.sent).toEqual([
      {
        hand_id: HAND,
        played_at: META.playedAt,
        has_human: false,
        tournament: false,
        game_variant: 'plo4',
        big_blind: 2,
        decisions: [{ o: 4, s: 1, a: 'call', r: 'reference' }],
      },
    ]);
    expect(horseDecisionRecordsTally()).toMatchObject({
      handsWritten: 1,
      decisionsWritten: 1,
      writesFailed: 0,
    });
  });

  it('never rejects and never throws, whatever the database does', async () => {
    for (const mode of ['error', 'throw', 'sync_throw'] as const) {
      resetHorseDecisionRecordsWriterForTest();
      h.mode = mode;
      let threw = false;
      let p: Promise<number> | null = null;
      try {
        p = writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER);
      } catch {
        threw = true;
      }
      expect(threw).toBe(false);
      await expect(p).resolves.toBe(0);
      expect(horseDecisionRecordsTally().writesFailed).toBe(1);
    }
    expect(h.throttled).toHaveBeenCalled();
  });

  it('gives up at its timeout instead of waiting on a hung database', async () => {
    h.mode = 'hang';
    // The hung write is aborted by its own AbortSignal.timeout(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS) and counted
    // as a failed write; this test's own 10 s limit (twice the timeout) is the bound, with no wall-clock assertion.
    expect(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS).toBeLessThan(10_000);
    await expect(writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER)).resolves.toBe(0);
    expect(horseDecisionRecordsTally().writesFailed).toBe(1);
  }, 10_000);

  it('rests after a failure: the next hand is held, not sent and not lost, and both are written after the rest', async () => {
    vi.useFakeTimers({
      now: Date.UTC(2026, 11, 18, 2, 0, 0),
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    h.mode = 'error';
    await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER);
    h.mode = 'ok';
    expect(await writeHorseDecisionRecords(HAND2, META, RECORDS, ROSTER)).toBe(0);
    expect(h.sent.length).toBe(1);
    expect(horseDecisionRecordsTally()).toMatchObject({
      heldResting: 1,
      held: 2,
      resting: true,
      lostOverflow: 0,
      lostRefused: 0,
      shedResting: 0,
    });
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_REST_MIN_MS + 1_000);
    expect(h.sent.map((r) => (r as { hand_id: string }).hand_id)).toEqual([HAND, HAND, HAND2]);
    expect(horseDecisionRecordsTally()).toMatchObject({
      handsWritten: 2,
      handsWrittenLate: 2,
      held: 0,
      resting: false,
    });
  });

  it('holds past its per-minute ceiling and past its open-write ceiling, and loses nothing', async () => {
    for (let i = 0; i < HORSE_DECISION_RECORDS_PER_MINUTE_MAX + 5; i++)
      await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER);
    expect(h.sent.length).toBe(HORSE_DECISION_RECORDS_PER_MINUTE_MAX);
    expect(horseDecisionRecordsTally()).toMatchObject({
      heldPerMinute: 5,
      held: 5,
      shedPerMinute: 0,
      lostOverflow: 0,
    });
    resetHorseDecisionRecordsWriterForTest();
    h.sent = [];
    h.mode = 'hang';
    const open = [];
    for (let i = 0; i < HORSE_DECISION_RECORDS_IN_FLIGHT_MAX + 3; i++)
      open.push(writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER));
    expect(horseDecisionRecordsTally()).toMatchObject({
      heldInFlight: 3,
      held: 3,
      shedInFlight: 0,
    });
    expect(h.sent.length).toBe(HORSE_DECISION_RECORDS_IN_FLIGHT_MAX);
    await Promise.all(open);
    // every write that hung is held again for the retry; none is lost
    expect(horseDecisionRecordsTally()).toMatchObject({
      held: HORSE_DECISION_RECORDS_IN_FLIGHT_MAX + 3,
      lostOverflow: 0,
      lostRefused: 0,
    });
  }, 15_000);

  /* MEASURED (hand_history, seven days to 2026-12-17 06:00 CST): the busiest 60 seconds held 229 hands and the
     busiest clock minute 226 (December 16, 8 PM hour). At the ceiling of 100 in force December 14 to 17 that minute
     kept 100 records. */
  it('keeps every hand of the busiest measured minute, with headroom', async () => {
    const BUSIEST_MEASURED_60_SECONDS = 229;
    expect(HORSE_DECISION_RECORDS_PER_MINUTE_MAX).toBeGreaterThanOrEqual(
      Math.ceil(BUSIEST_MEASURED_60_SECONDS * 1.25)
    );
    for (let i = 0; i < BUSIEST_MEASURED_60_SECONDS; i++)
      await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER);
    expect(h.sent.length).toBe(BUSIEST_MEASURED_60_SECONDS);
    expect(horseDecisionRecordsTally()).toMatchObject({
      handsWritten: BUSIEST_MEASURED_60_SECONDS,
      held: 0,
      heldPerMinute: 0,
      lostOverflow: 0,
      lostRefused: 0,
      lostSpill: 0,
    });
  }, 15_000);

  it('counts a write that timed out apart from the other failures', async () => {
    h.mode = 'error';
    await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER);
    expect(horseDecisionRecordsTally()).toMatchObject({ writesFailed: 1, writesTimedOut: 0 });
    resetHorseDecisionRecordsWriterForTest();
    h.mode = 'hang';
    expect(await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER)).toBe(0);
    expect(horseDecisionRecordsTally()).toMatchObject({ writesFailed: 1, writesTimedOut: 1 });
    expect(horseDecisionRecordsTally().lastError).toMatch(/^timeout/);
  }, 15_000);

  it('writes nothing for a hand with no Horse record or an unknown roster', async () => {
    expect(await writeHorseDecisionRecords(HAND, META, [], ROSTER)).toBe(0);
    expect(await writeHorseDecisionRecords(HAND, META, RECORDS, undefined)).toBe(0);
    expect(await writeHorseDecisionRecords(HAND, META, [RECORDS[1]], ROSTER)).toBe(0);
    expect(h.sent).toEqual([]);
  });
});

// EVERY LOST RECORD IS COUNTED WHERE AN ALARM READS IT (2026-12-17). On December 16 the per-minute ceiling shed about
// 4,470 evening hands and only the /health tally knew. Since 2026-12-18 a ceiling or a rest HOLDS the hand; what is
// still a loss (overflow, a row the database refuses, an unreadable spill segment) moves the alarm's counter
// (poker_horse_decision_records_lost_total{cause}) together with the tally.
describe('a lost record is counted where the alarm reads it', () => {
  const lost = (cause: string) => horseDecisionRecordsLostTotal.get({ cause });
  it('a row the database refuses is lost alone, counted by its cause, and nothing rests', async () => {
    const before = lost('write_failed');
    h.mode = 'refuse';
    expect(await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER)).toBe(0);
    expect(lost('write_failed') - before).toBe(1);
    expect(horseDecisionRecordsTally()).toMatchObject({
      lostRefused: 1,
      writesFailed: 1,
      restSteps: 0,
      held: 0,
      resting: false,
    });
    h.mode = 'ok';
    expect(await writeHorseDecisionRecords(HAND2, META, RECORDS, ROSTER)).toBe(1);
  });

  it('a hand that waits for a ceiling or a rest moves no loss counter', async () => {
    const before = [
      'overflow',
      'write_failed',
      'spill_failed',
      'per_minute',
      'in_flight',
      'resting',
    ].map(lost);
    vi.useFakeTimers({
      now: Date.UTC(2026, 11, 16, 2, 0, 0),
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    for (let i = 0; i < HORSE_DECISION_RECORDS_PER_MINUTE_MAX + 5; i++)
      await writeHorseDecisionRecords(
        `${HAND.slice(0, -4)}${String(i).padStart(4, '0')}`,
        META,
        RECORDS,
        ROSTER
      );
    vi.setSystemTime(Date.UTC(2026, 11, 16, 2, 5, 0));
    h.mode = 'error';
    await writeHorseDecisionRecords(HAND, META, RECORDS, ROSTER);
    await writeHorseDecisionRecords(HAND2, META, RECORDS, ROSTER);
    expect(
      ['overflow', 'write_failed', 'spill_failed', 'per_minute', 'in_flight', 'resting'].map(lost)
    ).toEqual(before);
    expect(horseDecisionRecordsTally()).toMatchObject({
      lostOverflow: 0,
      lostRefused: 0,
      lostSpill: 0,
    });
  });

  it('the writer counts a loss in one place only, and the alarms read that counter', () => {
    const src = readFileSync(new URL('./HorseDecisionRecords.ts', import.meta.url), 'utf8');
    // every tally field of a loss is moved only inside noteLost
    for (const f of ['lostOverflow', 'lostRefused', 'lostSpill'])
      expect(src.match(new RegExp(`tally\\.${f} \\+= `, 'g'))).toHaveLength(1);
    // the legacy shed fields are never moved again
    expect(src).not.toMatch(/tally\.shed\w+ \+= /);
    expect(src.match(/horseDecisionRecordsLostTotal\.inc\(hands, \{ cause \}\)/g)).toHaveLength(1);
    // each cause exists at 0 from the first scrape, so the first lost hand is an increase
    expect(src.match(/horseDecisionRecordsLostTotal\.inc\(/g)).toHaveLength(2);
    expect(src).toContain('horseDecisionRecordsLostTotal.inc(0, { cause });');
    for (const cause of ['overflow', 'write_failed', 'spill_failed'])
      expect(lost(cause)).toBeGreaterThanOrEqual(0);
    const rules = readFileSync(
      new URL('../../../infra/monitoring/alert-rules.yml', import.meta.url),
      'utf8'
    );
    expect(rules).toContain('- alert: HorseBrainDecisionRecordsLost');
    expect(rules).toContain(
      'expr: sum by (cause) (increase(poker_horse_decision_records_lost_total[15m])) >= 10'
    );
    expect(rules).toContain('- alert: HorseBrainDecisionRecordsDropped');
    expect(rules).toContain(
      'expr: sum by (cause) (increase(poker_horse_decision_records_lost_total{cause=~"overflow|spill_failed"}[15m])) > 0'
    );
  });
});
