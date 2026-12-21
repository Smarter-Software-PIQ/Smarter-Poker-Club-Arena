/**
 * A HAND'S DECISION RECORD IS HELD, NOT SHED (2026-12-18, PLO lead-23 worker writer23; HorseDecisionRecords.ts).
 *
 * WHAT HAPPENED. Engine 4c50e537, December 17: 351 of 38,809 hands with a Horse decision have no record, in two
 * episodes, 7:45:07 to 7:49:13 PM (222 hands) and 8:22:05 to 8:23:12 PM (129). The database answered every REST call
 * slowly for a few minutes (median 85 ms -> 357 to 948 ms; the record insert 105 ms -> 460 to 1,000 ms and then past
 * the writer's 5 s timeout). Three inserts open together timed out, each doubled the rest (60 -> 120 -> 240 s), and
 * every hand that ended during the rest was dropped untried.
 *
 * Every test below fails on that writer:
 *   - writes that fail together are ONE stall and ONE rest step;
 *   - a four-minute database stall at the busiest measured rate of that evening loses no record;
 *   - what was held is written oldest first, and each row is the row a healthy writer would have sent, with the
 *     hand's own time;
 *   - past the memory bound the newest rows are paged to local disk and come back in order;
 *   - a hand is lost only when memory and disk are both full, the lost hand is the arriving one whoever sat in it,
 *     and it is counted where the alarm reads it;
 *   - a restarted process adopts and replays what its predecessor left on disk.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  /** ok: answers after latencyMs. stall: never answers, the write gives up at its timeout. */
  mode: 'ok' as 'ok' | 'stall',
  latencyMs: 100,
  started: [] as Array<{ hand_id: string }>,
  landed: [] as Array<{ hand_id: string }>,
  open: 0,
  maxOpen: 0,
  timeoutMs: 5_000,
}));

vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: () => ({
      upsert: (row: { hand_id: string }) => ({
        abortSignal: async () => {
          db.started.push(row);
          db.open += 1;
          db.maxOpen = Math.max(db.maxOpen, db.open);
          try {
            if (db.mode === 'stall') {
              // The writer's own timeout, on the test's clock: the request is given up after 5 s.
              await new Promise((_, reject) =>
                setTimeout(
                  () =>
                    reject(
                      Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })
                    ),
                  db.timeoutMs
                )
              );
            }
            await new Promise((resolve) => setTimeout(resolve, db.latencyMs));
            db.landed.push(row);
            return { error: null };
          } finally {
            db.open -= 1;
          }
        },
      }),
    }),
  },
}));
vi.mock('./errorReporter.js', () => ({ reportThrottled: vi.fn(), reportError: vi.fn() }));

import {
  HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX,
  HORSE_DECISION_RECORDS_HOLD_HEAD_MAX,
  HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX,
  HORSE_DECISION_RECORDS_IN_FLIGHT_MAX,
  HORSE_DECISION_RECORDS_PER_MINUTE_MAX,
  HORSE_DECISION_RECORDS_REST_MIN_MS,
  HORSE_DECISION_RECORDS_SPILL_ROWS_MAX,
  HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS,
  HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS,
  horseDecisionRecordsTally,
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from './HorseDecisionRecords.js';
import { HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS } from './HorseDecisionRecordsSpill.js';
import {
  horseDecisionRecordRow,
  type PendingHorseDecisionRecord,
} from '../engine/HorseDecisionRecord.js';
import { horseDecisionRecordsLostTotal } from '../observability/engineInstruments.js';

/** MEASURED (hand_history, engine 4c50e537, 2026-12-17 4 PM to 2026-12-18 4 AM, 38,841 hands): the busiest clock
 * minute held 219 hands (8:30 PM) and the busiest four minutes 834. */
const DEC_17_BUSIEST_MINUTE = 219;
const T0 = Date.UTC(2026, 11, 18, 1, 44, 0);
const ROSTER = [
  { userId: 'h1', isHorse: true },
  { userId: 'h2', isHorse: true },
  { userId: 'p1', isHorse: false },
];
const realImmediate = setImmediate;
const handId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Hand n: its own time, its own decisions; every third hand has a person seated. */
function hand(n: number) {
  const meta = {
    playedAt: new Date(T0 - 3_600_000 + n * 1_000).toISOString(),
    hasHuman: n % 3 === 0,
    tournament: n % 2 === 0,
    gameVariant: n % 5 === 0 ? 'plo5' : 'nlh',
    bigBlind: 2 + (n % 4),
  };
  const records: PendingHorseDecisionRecord[] = [
    { userId: 'h1', entry: { o: 3 + (n % 7), s: 1, a: n % 2 ? 'call' : 'fold', r: 'reference' } },
    { userId: 'p1', entry: { o: 4, s: 3, a: 'raise', r: 'reference' } },
    { userId: 'h2', entry: { o: 11 + (n % 5), s: 2, a: 'check', r: 'reference' } },
  ];
  return { id: handId(n), meta, records };
}
const offer = (n: number) => {
  const h = hand(n);
  return writeHorseDecisionRecords(h.id, h.meta, h.records, ROSTER);
};
const expectedRow = (n: number) => {
  const h = hand(n);
  return horseDecisionRecordRow(h.id, h.meta, h.records, ROSTER);
};
/** Lets real disk calls finish (the clock under test is fake; the disk is real). */
async function settleDisk(until: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 200_000; i++) {
    if (until()) return;
    await new Promise<void>((resolve) => realImmediate(resolve));
  }
  throw new Error(`the disk did not settle: ${label}`);
}
const lost = (cause: string) => horseDecisionRecordsLostTotal.get({ cause });
const LOST_CAUSES = ['overflow', 'write_failed', 'spill_failed'];

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'hdr-hold-'));
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  resetHorseDecisionRecordsWriterForTest(join(scratch, 'spill'));
  Object.assign(db, { mode: 'ok', latencyMs: 100, started: [], landed: [], open: 0, maxOpen: 0 });
});
afterEach(() => {
  resetHorseDecisionRecordsWriterForTest();
  vi.useRealTimers();
  rmSync(scratch, { recursive: true, force: true });
});

describe('writes that fail together are one stall', () => {
  it('three writes that time out together step the rest ONCE (60 s), not three times (240 s)', async () => {
    db.mode = 'stall';
    void offer(1);
    void offer(2);
    void offer(3);
    expect(db.open).toBe(3);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    expect(horseDecisionRecordsTally()).toMatchObject({
      writesFailed: 3,
      writesTimedOut: 3,
      restSteps: 1,
      held: 3,
      resting: true,
    });
    // the database answers again; the rest ends 60 s after the FIRST failure
    db.mode = 'ok';
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_REST_MIN_MS - 1_000);
    expect(db.landed).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(db.landed.map((r) => r.hand_id)).toEqual([1, 2, 3].map(handId));
    expect(horseDecisionRecordsTally()).toMatchObject({
      handsWritten: 3,
      handsWrittenLate: 3,
      held: 0,
      resting: false,
      restSteps: 1,
    });
    for (const cause of LOST_CAUSES) expect(lost(cause)).toBe(0);
  });

  it('after a rest ONE write goes out alone, and a second stall is a second step (120 s)', async () => {
    db.mode = 'stall';
    for (let n = 1; n <= 10; n++) void offer(n);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    expect(horseDecisionRecordsTally().restSteps).toBe(1);
    db.maxOpen = 0;
    // still stalled when the rest ends: exactly one write is tried, alone
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_REST_MIN_MS);
    expect(db.open).toBe(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    expect(db.maxOpen).toBe(1);
    expect(horseDecisionRecordsTally()).toMatchObject({ restSteps: 2, held: 10 });
    db.mode = 'ok';
    await vi.advanceTimersByTimeAsync(2 * HORSE_DECISION_RECORDS_REST_MIN_MS - 1_000);
    expect(db.landed).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(db.landed.map((r) => r.hand_id)).toEqual(
      Array.from({ length: 10 }, (_, i) => handId(i + 1))
    );
    // the drain never opened more than its own ceiling
    expect(db.maxOpen).toBeLessThanOrEqual(HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX);
  });
});

describe('a database stall loses no record', () => {
  it('four minutes with no answer at the busiest December 17 rate: every hand is written, in order, inside the same budget', async () => {
    const STALL_FROM_S = 60;
    const STALL_SECONDS = 240;
    const PLAY_SECONDS = 15 * 60;
    let offered = 0;
    let owed = 0;
    let secondsHeld = 0;
    const sentPerMinute = new Map<number, number>();
    let counted = 0;
    let drainMaxOpen = 0;
    for (let second = 0; second < 60 * 60; second++) {
      db.mode = second >= STALL_FROM_S && second < STALL_FROM_S + STALL_SECONDS ? 'stall' : 'ok';
      if (second < PLAY_SECONDS) {
        owed += DEC_17_BUSIEST_MINUTE;
        while (owed >= 60) {
          owed -= 60;
          void offer(++offered);
        }
      }
      if (second === STALL_FROM_S + STALL_SECONDS) db.maxOpen = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      const minute = Math.floor(second / 60);
      sentPerMinute.set(minute, (sentPerMinute.get(minute) ?? 0) + db.started.length - counted);
      counted = db.started.length;
      const t = horseDecisionRecordsTally();
      if (t.held > 0) {
        secondsHeld += 1;
        if (second > STALL_FROM_S + STALL_SECONDS) drainMaxOpen = Math.max(drainMaxOpen, db.open);
      }
      if (second >= PLAY_SECONDS && t.held === 0 && db.open === 0) break;
    }
    const t = horseDecisionRecordsTally();
    expect(offered).toBe((PLAY_SECONDS * DEC_17_BUSIEST_MINUTE) / 60);
    // ZERO LOST: every hand offered landed exactly once, oldest first.
    expect(t).toMatchObject({ lostOverflow: 0, lostRefused: 0, lostSpill: 0, held: 0 });
    for (const cause of LOST_CAUSES) expect(lost(cause)).toBe(0);
    expect(db.landed.length).toBe(offered);
    expect(new Set(db.landed.map((r) => r.hand_id)).size).toBe(offered);
    expect(t.handsWritten).toBe(offered);
    // the hands of the stall were held (at least four minutes of them) and written late
    expect(t.heldPeak).toBeGreaterThanOrEqual(
      Math.floor((STALL_SECONDS * DEC_17_BUSIEST_MINUTE) / 60)
    );
    expect(t.handsWrittenLate).toBeGreaterThanOrEqual(t.heldPeak);
    // ... in memory: this stall never needed the disk
    expect(t.heldPeak).toBeLessThan(HORSE_DECISION_RECORDS_HOLD_HEAD_MAX);
    // one stall of four minutes is three steps (60 + 120 + 240 s cover it), never one per failed write
    expect(t.restSteps).toBe(3);
    // THE SAME DATABASE BUDGET: never more rows in a minute than the ceiling, live and late together ...
    for (const [, sent] of sentPerMinute)
      expect(sent).toBeLessThanOrEqual(HORSE_DECISION_RECORDS_PER_MINUTE_MAX);
    // ... and the backlog drained under its own lower open-write ceiling
    expect(drainMaxOpen).toBeGreaterThan(0);
    expect(drainMaxOpen).toBeLessThanOrEqual(HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX);
    expect(secondsHeld).toBeGreaterThan(STALL_SECONDS);
  }, 120_000);
});

describe('what was held is replayed in order, unchanged', () => {
  it("every held row is the row a healthy writer would have sent, with the hand's own time, oldest first", async () => {
    db.mode = 'stall';
    void offer(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    // sixty hands end while the writer rests, over 50 seconds
    for (let n = 2; n <= 61; n++) {
      void offer(n);
      if (n % 6 === 0) await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(horseDecisionRecordsTally()).toMatchObject({ held: 61, heldResting: 60 });
    expect(horseDecisionRecordsTally().oldestHeldPlayedAt).toBe(hand(1).meta.playedAt);
    db.mode = 'ok';
    db.started = [];
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_REST_MIN_MS);
    const expected = Array.from({ length: 61 }, (_, i) => expectedRow(i + 1));
    // sent oldest first ...
    expect(db.started).toEqual(expected);
    // ... every row landed, byte for byte the healthy row: played_at is the hand's time, not the time it landed
    expect([...db.landed].sort((a, b) => a.hand_id.localeCompare(b.hand_id))).toEqual(expected);
    expect(Date.now() - Date.parse(hand(61).meta.playedAt)).toBeGreaterThan(60_000);
    expect(horseDecisionRecordsTally()).toMatchObject({
      held: 0,
      handsWrittenLate: 61,
      oldestHeldPlayedAt: null,
    });
  });
});

describe('past the memory bound the hold pages to local disk', () => {
  it('rows beyond the head are written to disk in segments and come back in order with the same content', async () => {
    const HANDS =
      HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + 5 * HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS + 17;
    db.mode = 'stall';
    void offer(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    // the first hand is held again after its failed try; the rest arrive while the writer rests
    for (let n = 2; n <= HANDS; n++) void offer(n);
    await settleDisk(
      () =>
        horseDecisionRecordsTally().heldOnDisk === 5 * HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS,
      'five segments paged out'
    );
    expect(readdirSync(join(scratch, 'spill')).filter((f) => f.endsWith('.jsonl'))).toHaveLength(5);
    expect(horseDecisionRecordsTally().heldInMemory).toBe(
      HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + 17
    );
    expect(horseDecisionRecordsTally()).toMatchObject({
      held: HANDS,
      lostOverflow: 0,
      spillError: null,
    });
    db.mode = 'ok';
    db.started = [];
    for (let minute = 0; minute < 20 && horseDecisionRecordsTally().held > 0; minute++) {
      for (let s = 0; s < 60; s++) {
        await vi.advanceTimersByTimeAsync(1_000);
        await settleDisk(() => !horseDecisionRecordsTally().spillBusy, 'a segment read back');
      }
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(horseDecisionRecordsTally()).toMatchObject({
      held: 0,
      heldOnDisk: 0,
      lostSpill: 0,
      lostOverflow: 0,
    });
    expect(db.started.map((r) => r.hand_id)).toEqual(
      Array.from({ length: HANDS }, (_, i) => handId(i + 1))
    );
    expect(db.started[HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + 3]).toEqual(
      expectedRow(HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + 4)
    );
    expect(db.landed.length).toBe(HANDS);
    // nothing is left on disk
    expect(readdirSync(join(scratch, 'spill'))).toEqual([]);
  }, 120_000);

  it('a restarted process adopts what its predecessor left on disk and writes it first', async () => {
    const HANDS = HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS;
    db.mode = 'stall';
    void offer(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    for (let n = 2; n <= HANDS; n++) void offer(n);
    await settleDisk(
      () => horseDecisionRecordsTally().heldOnDisk === HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS,
      'one segment paged out'
    );
    // the process dies: what was in memory is gone, the segment is on disk
    resetHorseDecisionRecordsWriterForTest(join(scratch, 'spill'));
    Object.assign(db, { mode: 'ok', started: [], landed: [], open: 0 });
    // the segment's file time is the real clock's: the new process starts after the adoption age has passed
    vi.setSystemTime(
      performance.timeOrigin +
        performance.now() +
        HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS +
        5_000
    );
    void offer(900_001);
    await settleDisk(() => horseDecisionRecordsTally().spillRowsAdopted > 0, 'adoption');
    for (let s = 0; s < 90 && horseDecisionRecordsTally().held > 0; s++) {
      await vi.advanceTimersByTimeAsync(1_000);
      await settleDisk(() => !horseDecisionRecordsTally().spillBusy, 'a segment read back');
    }
    expect(horseDecisionRecordsTally()).toMatchObject({
      spillRowsAdopted: HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS,
      held: 0,
      lostSpill: 0,
    });
    const adopted = Array.from({ length: HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS }, (_, i) =>
      handId(HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + 1 + i)
    );
    expect(db.landed.map((r) => r.hand_id).sort()).toEqual([...adopted, handId(900_001)].sort());
    expect(db.started.slice(1).map((r) => r.hand_id)).toEqual(adopted);
    expect(readdirSync(join(scratch, 'spill'))).toEqual([]);
  }, 60_000);
});

describe('a segment too fresh to adopt on the first hand is adopted on a later one', () => {
  it('a process restarted within seconds leaves the fresh segment alone, then takes it once it is old enough', async () => {
    const HANDS = HORSE_DECISION_RECORDS_HOLD_HEAD_MAX + HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS;
    db.mode = 'stall';
    void offer(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    for (let n = 2; n <= HANDS; n++) void offer(n);
    await settleDisk(
      () => horseDecisionRecordsTally().heldOnDisk === HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS,
      'one segment paged out'
    );
    resetHorseDecisionRecordsWriterForTest(join(scratch, 'spill'));
    Object.assign(db, { mode: 'ok', started: [], landed: [], open: 0 });
    // the restart is immediate: the segment is seconds old, so its writer might still be alive
    vi.setSystemTime(performance.timeOrigin + performance.now() + 2_000);
    void offer(900_001);
    await vi.advanceTimersByTimeAsync(1_000);
    await settleDisk(() => readdirSync(join(scratch, 'spill')).length === 1, 'the first look');
    await new Promise<void>((resolve) => realImmediate(resolve));
    expect(horseDecisionRecordsTally()).toMatchObject({ spillRowsAdopted: 0, handsWritten: 1 });
    // the first hand after the adoption age has passed takes it
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS + 40_000);
    void offer(900_002);
    await settleDisk(() => horseDecisionRecordsTally().spillRowsAdopted > 0, 'the second look');
    for (let s = 0; s < 90 && horseDecisionRecordsTally().held > 0; s++) {
      await vi.advanceTimersByTimeAsync(1_000);
      await settleDisk(() => !horseDecisionRecordsTally().spillBusy, 'a segment read back');
    }
    expect(horseDecisionRecordsTally()).toMatchObject({
      spillRowsAdopted: HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS,
      handsWritten: HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS + 2,
      held: 0,
      lostSpill: 0,
    });
    expect(readdirSync(join(scratch, 'spill'))).toEqual([]);
  }, 60_000);
});

describe('a hand is lost only when memory and disk are both full, by age alone', () => {
  it('with no usable disk the hold is the memory bound; past it the ARRIVING hand is lost whoever sat in it, and counted', async () => {
    // a spill directory that cannot exist: its parent is a file
    writeFileSync(join(scratch, 'not-a-directory'), 'x');
    resetHorseDecisionRecordsWriterForTest(join(scratch, 'not-a-directory', 'spill'));
    const before = lost('overflow');
    const OVER = 103;
    const HANDS = HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX + OVER;
    db.mode = 'stall';
    void offer(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    for (let n = 2; n <= HANDS; n++) {
      void offer(n);
      if (n % 512 === 0) await settleDisk(() => true, 'turn');
    }
    await settleDisk(() => horseDecisionRecordsTally().spillError !== null, 'the disk refused');
    const t = horseDecisionRecordsTally();
    expect(t).toMatchObject({
      lostOverflow: OVER,
      heldInMemory: HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX,
      heldOnDisk: 0,
      lostRefused: 0,
      lostSpill: 0,
    });
    expect(t.spillError).toBe('ENOTDIR');
    expect(lost('overflow') - before).toBe(OVER);
    // BY AGE ALONE: the hands kept are exactly the first to arrive; the lost are the last. One hand in three had a
    // person seated, in both groups.
    db.mode = 'ok';
    db.started = [];
    // The writer tries the real filesystem again after each simulated
    // minute. Until its refusal returns, that segment cannot rejoin the
    // tail. Keep the same budget and let each disk operation answer before
    // advancing the fake clock. An empty queue can still have open writes.
    for (let s = 0; s < 20 * 60 && (horseDecisionRecordsTally().held > 0 || db.open > 0); s++) {
      await settleDisk(() => !horseDecisionRecordsTally().spillBusy, 'the disk refused a segment');
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(db.open).toBe(0);
    const kept = HANDS - OVER;
    expect(db.landed.map((r) => r.hand_id)).toEqual(
      Array.from({ length: kept }, (_, i) => handId(i + 1))
    );
    const person = (from: number, to: number) => {
      let n = 0;
      for (let i = from; i <= to; i++) if (hand(i).meta.hasHuman) n += 1;
      return n;
    };
    expect(person(1, kept)).toBeGreaterThan(1_000);
    expect(person(kept + 1, HANDS)).toBeGreaterThan(30);
    expect(horseDecisionRecordsTally()).toMatchObject({ held: 0, lostOverflow: OVER });
  }, 120_000);

  it('with the disk the hold is head + spill + tail; only then is a hand lost', async () => {
    const CAPACITY =
      HORSE_DECISION_RECORDS_HOLD_HEAD_MAX +
      HORSE_DECISION_RECORDS_SPILL_ROWS_MAX +
      (HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX - HORSE_DECISION_RECORDS_HOLD_HEAD_MAX);
    const OVER = 50;
    db.mode = 'stall';
    void offer(1);
    await vi.advanceTimersByTimeAsync(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS + 10);
    // the first hand is held again after its failed try; the rest arrive during the rest
    for (let n = 2; n <= CAPACITY + OVER; n++) {
      void offer(n);
      if (n % HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS === 0)
        await settleDisk(
          () =>
            horseDecisionRecordsTally().heldInMemory <
              HORSE_DECISION_RECORDS_HOLD_HEAD_MAX +
                2 * HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS ||
            horseDecisionRecordsTally().heldOnDisk === HORSE_DECISION_RECORDS_SPILL_ROWS_MAX,
          'paging out'
        );
    }
    const t = horseDecisionRecordsTally();
    expect(t.heldOnDisk).toBe(HORSE_DECISION_RECORDS_SPILL_ROWS_MAX);
    expect(t.heldInMemory).toBe(HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX);
    expect(t.held).toBe(CAPACITY);
    expect(t.lostOverflow).toBe(OVER);
    expect(CAPACITY).toBe(36_864);
    // 36,864 hands is more than two hours of the busiest December 17 minute
    expect(CAPACITY / DEC_17_BUSIEST_MINUTE).toBeGreaterThan(120);
    expect(HORSE_DECISION_RECORDS_IN_FLIGHT_MAX).toBe(32);
  }, 180_000);
});
