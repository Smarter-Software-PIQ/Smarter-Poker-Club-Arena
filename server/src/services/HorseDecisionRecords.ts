/**
 * EVERY HORSE DECISION KEEPS ITS RECORD, WRITTEN AFTER THE HAND (2026-12-13, PLO lead-20 worker evidence20;
 * engine/HorseDecisionRecord.ts). Insert only into public.ca_horse_decision_records, one row per committed hand,
 * fire-and-forget after the hand's own commit like the per-hand option receipts and their pointers
 * (HorseHandReceipts.ts, HorseHandReceiptDecisions.ts): the hand save never waits for it, and a failed, refused,
 * timed out or held write is never thrown and touches nothing else. A replayed hand inserts nothing twice (primary
 * key hand_id). Horse seats only (the roster decides; an unknown roster writes nothing). No card and no person id
 * can reach a row.
 *
 * A HAND'S RECORD IS HELD, NOT SHED (2026-12-18, PLO lead-23 worker writer23). Until this date a hand that met the
 * per-minute ceiling, the open-write ceiling or the rest after a failed write lost its record. On December 17
 * (engine 4c50e537) 351 of 38,809 hands lost it in two episodes, 7:45:07 to 7:49:13 PM (222) and 8:22:05 to
 * 8:23:12 PM (129): the database answered slowly for a few minutes, three writes (then one) passed the 5 s timeout,
 * each failure doubled the rest (60, 120, 240 s) and every hand played during the rest was dropped untried. Now:
 *
 *   ONE STALL, ONE REST STEP. A failure steps the rest (60 s, doubling to 600 s) only when its write was sent after
 *   the last step. Writes that were open together when the database stalled are one stall and one step. After a
 *   rest ONE write goes out alone; the next goes only when that one succeeded.
 *
 *   HELD IN ORDER. A row that cannot be sent now (resting, or either ceiling) waits in an in-memory queue, oldest
 *   first; past HORSE_DECISION_RECORDS_HOLD_HEAD_MAX rows the newest are paged out to local disk
 *   (HorseDecisionRecordsSpill.ts, asynchronous calls only) and read back in order. A failed write's row goes back
 *   to the front. Nothing is ever chosen by who sat in the hand: the hold reads a row's arrival order and nothing
 *   else about it.
 *
 *   WRITTEN LATE WITH ITS OWN TIME. A held row is the row built when the hand ended: played_at is the hand's own
 *   time whenever the row lands; recorded_at (the table's default) is when it landed.
 *
 *   WITHIN THE SAME DATABASE BUDGET. At most HORSE_DECISION_RECORDS_IN_FLIGHT_MAX writes are open and at most
 *   HORSE_DECISION_RECORDS_PER_MINUTE_MAX rows are sent per minute by one engine process, live and late together;
 *   while a backlog drains at most HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX writes are open.
 *
 *   A ROW IS LOST ONLY (a) `overflow`: the memory hold and the disk spill are both full, and then it is the
 *   arriving, newest hand that is not held (age only); (b) `write_failed`: the database answered and refused that
 *   row itself (a data error, or HORSE_DECISION_RECORDS_REFUSALS_MAX refusals); (c) `spill_failed`: a paged-out
 *   segment could not be read back. Each is counted in noteLost, the one place a loss is counted: the /health tally
 *   and poker_horse_decision_records_lost_total{cause} move together, and the alerts HorseBrainDecisionRecordsLost
 *   and HorseBrainDecisionRecordsDropped read that counter.
 *
 * The tally is horseDecisionRecordsTally(), published on the engine's /health as `horseDecisionRecords`. A reader
 * that counts rows against hands must wait for `held` 0, or count only hands older than `oldestHeldPlayedAt`: a
 * held hand is not a lost hand.
 */
import { supabase } from './supabase/client.js';
import { runInBackgroundDbLane } from './supabase/backgroundDatabaseBulkhead.js';
import { bindToProcessRoot } from './supabase/dataActorContext.js';
import { reportThrottled } from './errorReporter.js';
import { horseDecisionRecordsLostTotal } from '../observability/engineInstruments.js';
import { horseHandReceiptFailureText } from './HorseHandReceipts.js';
import {
  HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS,
  HorseDecisionRecordsSpill,
  horseDecisionRecordsSpillDirectory,
} from './HorseDecisionRecordsSpill.js';
import {
  HORSE_DECISION_RECORDS_TABLE,
  horseDecisionRecordRow,
  type HorseDecisionRecordRow,
  type PendingHorseDecisionRecord,
} from '../engine/HorseDecisionRecord.js';

export { HORSE_DECISION_RECORDS_TABLE };
export const HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS = 5_000;
export const HORSE_DECISION_RECORDS_IN_FLIGHT_MAX = 32;
/**
 * A RUNAWAY GUARD ABOVE THE BUSIEST MEASURED MINUTE, NOT A STORAGE BUDGET (lane lead-21, 2026-12-17).
 *
 * It was 100 from December 14 to 17, sized on the DAILY average (44,437 hands a day is 31 a minute). Hands are not
 * played evenly: measured on hand_history for the seven days to 2026-12-17 06:00 CST (365,325 hands, 52,189 a day),
 * the busiest 60 seconds held 229 hands, 226 in one clock minute, and the 8 PM hour averages 124 a minute. So the
 * ceiling shed records in the hours people play: on December 16 the 8 PM hour kept 5,426 rows of 8,362 hands (65%)
 * and the 9 PM hour 5,177 of 6,713 (77%), about 4,470 hands unrecorded, and it clipped the busiest minutes of eight
 * other hours of the day (7,915 of the week's five-second marks had more than 100 hands in the minute before them).
 *
 * 300 is 1.3 times the busiest measured 60 seconds: no minute of those seven days would have waited. Storage is
 * bounded by the ONE 30-day retention every hand has (never by losing rows, and never differently for a hand with a
 * person): a stored hand is 1,175 bytes with its index (146 MB for 124,454 rows), so today's volume is 61 MB a day
 * and 1.84 GB held. The ceiling itself, if every minute of 30 days ran at it, is 432,000 hands and 508 MB a day,
 * 15.2 GB held; should the table ever need to be smaller, shorten the retention for every hand. Since 2026-12-18 a
 * row past the ceiling waits for the next minute (held, in order); it is no longer shed.
 */
export const HORSE_DECISION_RECORDS_PER_MINUTE_MAX = 300;
export const HORSE_DECISION_RECORDS_REST_MIN_MS = 60_000;
export const HORSE_DECISION_RECORDS_REST_MAX_MS = 600_000;
/**
 * While a backlog drains (rows that waited out a rest), at most this many writes are open: an eighth of the
 * open-write ceiling, so a database that has just answered again is handed the backlog four small inserts at a
 * time, never 32, and never more than the same 300 rows a minute.
 */
export const HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX = 4;
/**
 * THE HOLD'S BOUNDS, FROM MEASUREMENT (hand_history, engine 4c50e537, 2026-12-17 4 PM to 2026-12-18 4 AM: 38,841
 * hands, busiest clock minute 219 at 8:30 PM, busiest four minutes 834).
 *
 * HEAD 2,048 rows in memory, oldest first: 9.3 minutes of the busiest minute, so the longest stall seen (4 minutes
 * 6 seconds, at most 876 hands at that rate) never reaches the disk. TAIL up to 2,048 more rows in memory (the
 * newest, being cut into segments for the disk, or kept when the disk refuses): with no usable disk the hold is
 * 4,096 rows, 18.7 minutes of the busiest minute. A stored hand averages 1,158 bytes (8.2 decisions); the per-hand
 * maximum is 400 decisions, so memory is also bounded by decisions held (98,304, about 14 MB as JSON) and a few
 * very large rows cannot pass it.
 *
 * SPILL 32,768 rows and 64 MB on local disk, in segments of 128 rows (about 150 KB, well under a millisecond to
 * serialise). Head, spill and tail together hold 36,864 hands: every hand of the two busiest hours of the busiest
 * measured day (8 PM and 9 PM on December 16: 9,024 + 7,643 = 16,667) twice over, or 2 hours 48 minutes of the
 * busiest minute. At the drain ceiling a full hold empties in about two hours of an otherwise idle writer.
 */
export const HORSE_DECISION_RECORDS_HOLD_HEAD_MAX = 2_048;
export const HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX = 4_096;
export const HORSE_DECISION_RECORDS_HOLD_MEMORY_DECISIONS_MAX = 98_304;
export const HORSE_DECISION_RECORDS_SPILL_ROWS_MAX = 32_768;
export const HORSE_DECISION_RECORDS_SPILL_BYTES_MAX = 64 * 1024 * 1024;
export const HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS = 128;
/** After the disk refuses a segment it is not asked again for this long (the rows stay in memory). */
export const HORSE_DECISION_RECORDS_SPILL_RETRY_MS = 60_000;
/**
 * A row the database has ANSWERED with an error this many times is given up (a timeout or a network failure is not
 * an answer and never counts): one row the database will never take cannot hold every later hand behind it.
 */
export const HORSE_DECISION_RECORDS_REFUSALS_MAX = 3;

type LostCause = 'overflow' | 'write_failed' | 'spill_failed';

const tally = {
  handsWritten: 0,
  decisionsWritten: 0,
  /** Of handsWritten, the hands whose row waited (a rest, a ceiling or a failed first try) before it landed. */
  handsWrittenLate: 0,
  /** Write attempts that failed. Since 2026-12-18 a failed attempt is retried: it is not a lost hand. */
  writesFailed: 0,
  /** Of writesFailed, the writes that gave up at HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS. */
  writesTimedOut: 0,
  /** How many times the rest was stepped: one per database stall, however many writes failed in it. */
  restSteps: 0,
  /** Hands that had to wait, by why they could not be sent on arrival. */
  heldResting: 0,
  heldPerMinute: 0,
  heldInFlight: 0,
  heldBehind: 0,
  /** The most hands held at once since this process started. */
  heldPeak: 0,
  /**
   * Horse decisions of written hands that the row could not keep (its cut marker, horseDecisionRecordsThatFit: past
   * the 400th, or past the table's 65,536-byte check). The hand itself is written; these decisions are not in it.
   */
  decisionsCut: 0,
  /** Hands LOST, by cause. The only fields that count a hand with no record. */
  lostOverflow: 0,
  lostRefused: 0,
  lostSpill: 0,
  /** Rows a later engine process adopted from this one's spill (theirs to write; not lost). */
  spillRowsTaken: 0,
  /** Rows this process adopted from an earlier process's spill. */
  spillRowsAdopted: 0,
  /**
   * Always 0 since 2026-12-18, kept so a reader of the December 17 fields does not break: these three causes now
   * hold the hand (heldInFlight, heldPerMinute, heldResting) instead of shedding it.
   */
  shedInFlight: 0,
  shedPerMinute: 0,
  shedResting: 0,
  lastError: null as string | null,
};
/** The one place a lost record is counted: the /health tally and the alarm's counter move together. */
function noteLost(cause: LostCause, hands = 1): void {
  if (hands <= 0) return;
  if (cause === 'overflow') tally.lostOverflow += hands;
  else if (cause === 'write_failed') tally.lostRefused += hands;
  else tally.lostSpill += hands;
  try {
    horseDecisionRecordsLostTotal.inc(hands, { cause });
  } catch {
    /* counting a lost record never throws */
  }
}
try {
  // The series exist at 0 from the first scrape, so the first lost hand is an increase the alerts can see.
  for (const cause of ['overflow', 'write_failed', 'spill_failed'] as const)
    horseDecisionRecordsLostTotal.inc(0, { cause });
} catch {
  /* a metric never stops the engine from starting */
}

interface Held {
  /** Arrival order in this process: the only thing the hold ever sorts or drops by. */
  seq: number;
  row: HorseDecisionRecordRow;
  /** Times the database answered this row with an error. */
  refusals: number;
  /** True once the row has waited for any reason. */
  late: boolean;
  /** Set after a multi-row batch hits a 4xx data refusal so each row is retried individually. */
  singleRowRetry?: boolean;
  /** The write that is open for this row, while one is. It never rejects. */
  sending?: Promise<number>;
}

export const HORSE_DECISION_RECORDS_SURGE_BATCH_ROWS = 16;
export const HORSE_DECISION_RECORDS_OFF_PEAK_BATCH_ROWS = 32;
export const HORSE_DECISION_RECORDS_SURGE_IN_FLIGHT_MAX = 1;
export const HORSE_DECISION_RECORDS_PRIME_TIME_IN_FLIGHT_MAX = 2;
export const HORSE_DECISION_RECORDS_SURGE_MIN_GAP_MS = 1_000;
export const HORSE_DECISION_RECORDS_PRIME_TIME_MIN_GAP_MS = 250;
export const HORSE_DECISION_RECORDS_OCCUPANCY_STEP_UP_RATIO = 0.75;

const chicagoHourMinuteFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
});
let cachedChicagoMinuteBucket = -1;
let cachedChicagoHour = 0;
let cachedChicagoMinute = 0;

function readChicagoClock(nowMs: number): { hour: number; minute: number } {
  const bucket = Math.floor(nowMs / 60_000);
  if (bucket !== cachedChicagoMinuteBucket) {
    let hour = 0;
    let minute = 0;
    for (const part of chicagoHourMinuteFormatter.formatToParts(new Date(nowMs))) {
      if (part.type === 'hour') hour = Number(part.value) % 24;
      else if (part.type === 'minute') minute = Number(part.value);
    }
    cachedChicagoMinuteBucket = bucket;
    cachedChicagoHour = Number.isFinite(hour) ? hour : 0;
    cachedChicagoMinute = Number.isFinite(minute) ? minute : 0;
  }
  return { hour: cachedChicagoHour, minute: cachedChicagoMinute };
}

export interface HorseDecisionRecordsFlushProfile {
  window: 'surge_boundary' | 'prime_time' | 'off_peak' | 'high_occupancy_step_up';
  maxInFlight: number;
  batchMaxRows: number;
  minDispatchGapMs: number;
  coalesceMs: number;
}

const mkFlushProfile = (
  window: HorseDecisionRecordsFlushProfile['window'],
  maxInFlight: number,
  batchMaxRows: number,
  minDispatchGapMs = 0,
  coalesceMs = 0
): HorseDecisionRecordsFlushProfile => ({
  window,
  maxInFlight,
  batchMaxRows,
  minDispatchGapMs,
  coalesceMs,
});

export function horseDecisionRecordsFlushProfile(
  nowMs: number,
  occupancyRatio: number
): HorseDecisionRecordsFlushProfile {
  if (occupancyRatio > HORSE_DECISION_RECORDS_OCCUPANCY_STEP_UP_RATIO) {
    return mkFlushProfile(
      'high_occupancy_step_up',
      HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX,
      HORSE_DECISION_RECORDS_OFF_PEAK_BATCH_ROWS
    );
  }
  const { hour, minute } = readChicagoClock(nowMs);
  const mins = hour * 60 + minute;
  if (minute >= 54 || minute <= 10) {
    return mkFlushProfile(
      'surge_boundary',
      HORSE_DECISION_RECORDS_SURGE_IN_FLIGHT_MAX,
      HORSE_DECISION_RECORDS_SURGE_BATCH_ROWS,
      HORSE_DECISION_RECORDS_SURGE_MIN_GAP_MS,
      200
    );
  }
  if (mins >= 19 * 60 + 45 && mins <= 22 * 60 + 30) {
    return mkFlushProfile(
      'prime_time',
      HORSE_DECISION_RECORDS_PRIME_TIME_IN_FLIGHT_MAX,
      HORSE_DECISION_RECORDS_SURGE_BATCH_ROWS,
      HORSE_DECISION_RECORDS_PRIME_TIME_MIN_GAP_MS,
      100
    );
  }
  return mkFlushProfile(
    'off_peak',
    HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX,
    HORSE_DECISION_RECORDS_OFF_PEAK_BATCH_ROWS,
    50,
    50
  );
}

/** Oldest rows, in memory, in arrival order; `headAt` is the next to send. */
let head: Held[] = [];
let headAt = 0;
/** Newest rows, in memory, while older rows are on disk or being written there. */
let tail: Held[] = [];
/** Rows of segments handed to the disk and not yet confirmed there (still in memory). */
let writingRows = 0;
/** Rows of the segment being read back from disk (off the disk's count, not yet in the head). */
let readingRows = 0;
let memoryDecisions = 0;
let seq = 0;
let inFlight = 0;
let minuteStartedAt = 0;
let minuteRows = 0;
let restUntil = 0;
let restMs = 0;
/** Counts rest steps. A write remembers the count it was sent under; only a failure under the current count steps. */
let stall = 0;
/** True from a rest step until the hold is empty: the drain's lower open-write ceiling applies. */
let draining = false;
let wake: ReturnType<typeof setTimeout> | null = null;
let wakeAt = 0;
let spill: HorseDecisionRecordsSpill<HorseDecisionRecordRow> | null = null;
let spillDirectory: string | null = null;
let spillBusy = false;
let spillRefusedUntil = 0;
/** Arrival numbers of this process's paged-out rows, one list per segment, in the spill's own order. */
let spilledSeqs: number[][] = [];
/** Rows adopted from an earlier process are older than every row of this one: they count up from far below zero. */
let adoptedSeq = -1e12;
let adoption: Promise<void> | null = null;
/** When to ask the disk for leftovers a second time; 0 once asked (or never due). */
let adoptAgainAt = 0;
/** Bumped by the test reset so a disk call that finishes after it touches nothing. */
let generation = 0;
let primeTimePacingEnabled = true;
let lastBatchDispatchedAt = 0;
let oldestHeadWaitStartedAt = 0;
let shuttingDown = false;
let activeWrites: Promise<number>[] = [];

function trackActiveWrite(p: Promise<number>): void {
  activeWrites.push(p);
  void p.finally(() => {
    const idx = activeWrites.indexOf(p);
    if (idx !== -1) void activeWrites.splice(idx, 1);
  });
}

export function isHorseDecisionRecordsPrimeTimePacingEnabled(): boolean {
  return primeTimePacingEnabled;
}

function headRows(): number {
  return head.length - headAt;
}
function memoryRows(): number {
  return headRows() + tail.length + writingRows;
}
function heldRows(): number {
  return memoryRows() + readingRows + (spill?.rows ?? 0);
}
function theSpill(): HorseDecisionRecordsSpill<HorseDecisionRecordRow> {
  return (spill ??= new HorseDecisionRecordsSpill<HorseDecisionRecordRow>({
    directory: spillDirectory ?? horseDecisionRecordsSpillDirectory(),
    maxRows: HORSE_DECISION_RECORDS_SPILL_ROWS_MAX,
    maxBytes: HORSE_DECISION_RECORDS_SPILL_BYTES_MAX,
  }));
}

export function horseDecisionRecordsTally(): Readonly<
  typeof tally & {
    held: number;
    heldInMemory: number;
    heldOnDisk: number;
    /** True while a segment is being written to or read from the disk. */
    spillBusy: boolean;
    oldestHeldPlayedAt: string | null;
    resting: boolean;
    spillError: string | null;
  }
> {
  const oldest =
    head[headAt]?.row.played_at ?? spill?.oldestPlayedAt ?? tail[0]?.row.played_at ?? null;
  return {
    ...tally,
    held: heldRows(),
    heldInMemory: memoryRows(),
    heldOnDisk: (spill?.rows ?? 0) + readingRows,
    spillBusy,
    oldestHeldPlayedAt: typeof oldest === 'string' ? oldest : null,
    resting: Date.now() < restUntil,
    spillError: spill?.lastError ?? null,
  };
}

/** Tests only: put the writer back to a fresh process. `spillDirectoryForTest` is where this test's spill lives. */
export function resetHorseDecisionRecordsWriterForTest(
  spillDirectoryForTest?: string,
  options?: { primeTimePacing?: boolean }
): void {
  for (const key of Object.keys(tally) as Array<keyof typeof tally>)
    if (key === 'lastError') tally.lastError = null;
    else tally[key] = 0;
  head = [];
  headAt = 0;
  tail = [];
  writingRows = 0;
  readingRows = 0;
  memoryDecisions = 0;
  seq = 0;
  inFlight = 0;
  minuteStartedAt = 0;
  minuteRows = 0;
  restUntil = 0;
  restMs = 0;
  stall = 0;
  draining = false;
  if (wake !== null) clearTimeout(wake);
  wake = null;
  wakeAt = 0;
  spill = null;
  spillDirectory = spillDirectoryForTest ?? null;
  spillBusy = false;
  spillRefusedUntil = 0;
  spilledSeqs = [];
  adoptedSeq = -1e12;
  // A test that names no directory adopts nothing (it must not read another test's leftovers).
  adoption = spillDirectoryForTest === undefined ? Promise.resolve() : null;
  adoptAgainAt = 0;
  primeTimePacingEnabled = options?.primeTimePacing === true;
  lastBatchDispatchedAt = 0;
  oldestHeadWaitStartedAt = 0;
  shuttingDown = false;
  activeWrites = [];
  cachedChicagoMinuteBucket = -1;
  generation += 1;
}

function arm(delayMs: number): void {
  const at = Date.now() + Math.max(1, delayMs);
  if (wake !== null) {
    if (wakeAt <= at) return;
    clearTimeout(wake);
  }
  wakeAt = at;
  wake = setTimeout(
    () => {
      wake = null;
      pump();
    },
    Math.max(1, delayMs)
  );
  // The hold never keeps a stopping process alive.
  (wake as { unref?: () => void }).unref?.();
}

function accept(item: Held): void {
  memoryDecisions += item.row.decisions.length;
  // Arrival order is kept: once anything newer than the head is on disk, on its way there or in the tail, an
  // arriving row joins the tail.
  if (
    tail.length === 0 &&
    writingRows === 0 &&
    (spill?.rows ?? 0) === 0 &&
    headRows() < HORSE_DECISION_RECORDS_HOLD_HEAD_MAX
  )
    head.push(item);
  else tail.push(item);
}

/** A failed write's row goes back in front of every newer row. */
function putBack(item: Held): void {
  memoryDecisions += item.row.decisions.length;
  item.late = true;
  item.sending = undefined;
  let at = headAt;
  while (at < head.length && head[at].seq < item.seq) at += 1;
  head.splice(at, 0, item);
}

function takeOldest(): Held {
  const item = head[headAt];
  headAt += 1;
  if (headAt >= 1_024 && headAt * 2 >= head.length) {
    head = head.slice(headAt);
    headAt = 0;
  }
  memoryDecisions -= item.row.decisions.length;
  return item;
}

/**
 * A disk move whose completion threw (it cannot: the spill never rejects and the completions only count and queue)
 * still ends: the one-move-at-a-time flag is released, so the hold can never be stuck behind it.
 */
function diskMoveEnded(mine: number): void {
  if (mine !== generation) return;
  spillBusy = false;
  readingRows = 0;
}

/** Moves rows between memory and disk. One disk call at a time; never awaited by a hand. */
function moveRows(): void {
  if (spillBusy) return;
  const mine = generation;
  const now = Date.now();
  // Bring the oldest rows back first when the head has run down: from the disk, or from the tail when nothing
  // older is on disk or on its way there.
  if (headRows() <= HORSE_DECISION_RECORDS_IN_FLIGHT_MAX) {
    if ((spill?.rows ?? 0) > 0) {
      spillBusy = true;
      const onDisk = theSpill().rows;
      const reading = theSpill().readOldest();
      readingRows = onDisk - theSpill().rows;
      void reading
        .then((read) => {
          if (mine !== generation) return;
          spillBusy = false;
          readingRows = 0;
          if (read) {
            noteLost('spill_failed', read.lost);
            tally.spillRowsTaken += read.taken;
            const seqs = read.adopted ? null : (spilledSeqs.shift() ?? null);
            read.rows.forEach((row, at) => {
              if (!row || typeof row.hand_id !== 'string' || !Array.isArray(row.decisions)) {
                noteLost('spill_failed');
                return;
              }
              // Older than anything in memory behind the head: they join the head, in the order they were written,
              // under the arrival numbers they were paged out with.
              memoryDecisions += row.decisions.length;
              head.push({ seq: seqs?.[at] ?? ++adoptedSeq, row, refusals: 0, late: true });
            });
          }
          pump();
        })
        .catch(() => diskMoveEnded(mine));
      return;
    }
    if (writingRows === 0 && tail.length > 0) {
      // Nothing older is on disk: the tail is next in line and goes straight to the head.
      const room = HORSE_DECISION_RECORDS_HOLD_HEAD_MAX - headRows();
      for (const item of tail.splice(0, room)) head.push(item);
    }
  }
  // Page the oldest of the tail out, a full segment at a time (older rows are ahead of it: a full head or the disk).
  if (
    tail.length >= HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS &&
    now >= spillRefusedUntil &&
    theSpill().hasRoomFor(HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS)
  ) {
    const segment = tail.splice(0, HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS);
    writingRows += segment.length;
    spillBusy = true;
    void theSpill()
      .write(segment.map((item) => item.row))
      .then((written) => {
        if (mine !== generation) return;
        spillBusy = false;
        writingRows -= segment.length;
        if (written) {
          for (const item of segment) memoryDecisions -= item.row.decisions.length;
          spilledSeqs.push(segment.map((item) => item.seq));
        } else {
          // The disk refused: the rows stay in memory, in order, and the disk is left alone for a while.
          tail.unshift(...segment);
          spillRefusedUntil = Date.now() + HORSE_DECISION_RECORDS_SPILL_RETRY_MS;
        }
        pump();
      })
      .catch(() => diskMoveEnded(mine));
  }
}

async function sendBatch(batch: Held[]): Promise<number> {
  const sentUnder = stall;
  const mine = generation;
  const row = batch.length === 1 ? batch[0]!.row : batch.map((entry) => entry.row);
  try {
    const { error } = await bindToProcessRoot(() =>
      runInBackgroundDbLane('horse_decision_records', () =>
        supabase
          .from(HORSE_DECISION_RECORDS_TABLE)
          .upsert(row, { onConflict: 'hand_id', ignoreDuplicates: true })
          .abortSignal(AbortSignal.timeout(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS))
      )
    )();
    if (error) throw error;
    if (mine !== generation) return 0;
    let totalDecisions = 0;
    for (const item of batch) {
      tally.handsWritten += 1;
      for (const d of item.row.decisions)
        if ('cut' in d) tally.decisionsCut += d.cut;
        else tally.decisionsWritten += 1;
      if (item.late) tally.handsWrittenLate += 1;
      totalDecisions += item.row.decisions.length;
    }
    // The database answered a write sent after the last rest step: the stall is over.
    if (sentUnder === stall) {
      restMs = 0;
      restUntil = 0;
    }
    return batch.length === 1 ? totalDecisions : batch[0]!.row.decisions.length;
  } catch (error) {
    if (mine !== generation) return 0;
    try {
      tally.writesFailed += 1;
      const text = horseHandReceiptFailureText(error);
      tally.lastError = text;
      const timedOut = text.startsWith('timeout');
      if (timedOut) tally.writesTimedOut += 1;
      const answered = !timedOut && !text.startsWith('network');
      // SQLSTATE class 22 (data exception) and 23 (integrity constraint): the database is answering and will never
      // take the offending row. On a multi-row batch, split back into single-row retries so valid siblings still land.
      const dataRefusal = /^refused:2[23]/.test(text);
      if (dataRefusal && batch.length > 1) {
        for (let idx = batch.length - 1; idx >= 0; idx -= 1) {
          const entry = batch[idx]!;
          entry.singleRowRetry = true;
          putBack(entry);
        }
      } else {
        for (let idx = batch.length - 1; idx >= 0; idx -= 1) {
          const entry = batch[idx]!;
          if (answered) entry.refusals += 1;
          if (dataRefusal || entry.refusals >= HORSE_DECISION_RECORDS_REFUSALS_MAX)
            noteLost('write_failed');
          else putBack(entry);
        }
      }
      if (!dataRefusal && sentUnder === stall) {
        // ONE STALL, ONE REST STEP: writes sent before this step and failing after it do not step again.
        stall += 1;
        tally.restSteps += 1;
        restMs =
          restMs === 0
            ? HORSE_DECISION_RECORDS_REST_MIN_MS
            : Math.min(restMs * 2, HORSE_DECISION_RECORDS_REST_MAX_MS);
        restUntil = Date.now() + restMs;
        draining = true;
      }
      reportThrottled(
        'HorseDecisionRecords.write_failed',
        `horse decision records not written: ${text}`
      );
    } catch {
      /* reporting a failed write never throws */
    }
    return 0;
  } finally {
    if (mine === generation) {
      inFlight = Math.max(0, inFlight - 1);
      pump();
    }
  }
}

function adoptLeftovers(): Promise<void> {
  const mine = generation;
  return theSpill()
    .adoptLeftovers()
    .then((rows) => {
      if (mine !== generation || rows === 0) return;
      tally.spillRowsAdopted += rows;
      draining = true;
      pump();
    })
    .catch(() => undefined);
}

/** Sends what may be sent now, oldest first. Synchronous up to each write's own first await; never throws. */
function pump(): void {
  try {
    for (;;) {
      if (headRows() === 0) {
        oldestHeadWaitStartedAt = 0;
        moveRows();
        if (headRows() === 0) break;
      }
      const now = Date.now();
      if (now < restUntil) {
        arm(restUntil - now);
        break;
      }
      const totalCapacity =
        HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX + HORSE_DECISION_RECORDS_SPILL_ROWS_MAX;
      const profile = primeTimePacingEnabled
        ? horseDecisionRecordsFlushProfile(now, totalCapacity > 0 ? heldRows() / totalCapacity : 0)
        : null;
      const ceiling =
        restMs > 0
          ? 1
          : !profile
            ? draining
              ? HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX
              : HORSE_DECISION_RECORDS_IN_FLIGHT_MAX
            : draining
              ? Math.min(profile.maxInFlight, HORSE_DECISION_RECORDS_DRAIN_IN_FLIGHT_MAX)
              : profile.maxInFlight;
      if (inFlight >= ceiling) break;
      if (now - minuteStartedAt >= 60_000) {
        minuteStartedAt = now;
        minuteRows = 0;
      }
      if (minuteRows >= HORSE_DECISION_RECORDS_PER_MINUTE_MAX) {
        arm(minuteStartedAt + 60_000 - now);
        break;
      }
      if (!profile) {
        const item = takeOldest();
        minuteRows += 1;
        inFlight += 1;
        const sending = sendBatch([item]);
        trackActiveWrite(sending);
        item.sending = sending;
        continue;
      }
      if (!shuttingDown && profile.minDispatchGapMs > 0 && lastBatchDispatchedAt > 0) {
        const sinceLast = now - lastBatchDispatchedAt;
        if (sinceLast < profile.minDispatchGapMs) {
          arm(profile.minDispatchGapMs - sinceLast);
          break;
        }
      }
      const nextHead = head[headAt];
      const forceSingle = restMs > 0 || nextHead?.singleRowRetry === true;
      const maxBatch = forceSingle
        ? 1
        : Math.min(profile.batchMaxRows, HORSE_DECISION_RECORDS_PER_MINUTE_MAX - minuteRows);
      if (
        !shuttingDown &&
        !forceSingle &&
        profile.coalesceMs > 0 &&
        headRows() < maxBatch &&
        (spill?.rows ?? 0) === 0 &&
        tail.length === 0
      ) {
        if (oldestHeadWaitStartedAt === 0) oldestHeadWaitStartedAt = now;
        const waited = now - oldestHeadWaitStartedAt;
        if (waited < profile.coalesceMs) {
          arm(profile.coalesceMs - waited);
          break;
        }
      }
      const batch: Held[] = [];
      while (batch.length < maxBatch && headRows() > 0) {
        if (batch.length > 0 && head[headAt]?.singleRowRetry === true) break;
        const item = takeOldest();
        item.singleRowRetry = undefined;
        batch.push(item);
        if (forceSingle) break;
      }
      if (batch.length === 0) break;
      oldestHeadWaitStartedAt = headRows() > 0 ? now : 0;
      lastBatchDispatchedAt = now;
      minuteRows += batch.length;
      inFlight += 1;
      const sending = sendBatch(batch);
      trackActiveWrite(sending);
      for (const entry of batch) {
        entry.sending = sending.then(() => entry.row.decisions.length);
      }
    }
    if (heldRows() === 0) {
      draining = false;
      oldestHeadWaitStartedAt = 0;
    } else moveRows();
  } catch {
    /* the hold never throws into a hand save */
  }
}

/**
 * Writes one hand's record row, or holds it to be written when the database can take it. Resolves to how many
 * decisions were written by a write started in this call (0 on nothing to write, a held hand, a lost hand or a
 * failed first try: the tally says which). Never rejects, never throws synchronously.
 */
export async function writeHorseDecisionRecords(
  handId: string,
  meta: Parameters<typeof horseDecisionRecordRow>[1],
  records: readonly PendingHorseDecisionRecord[] | null | undefined,
  roster: ReadonlyArray<{ userId: string; isHorse: boolean }> | null | undefined
): Promise<number> {
  try {
    const row = horseDecisionRecordRow(handId, meta, records, roster);
    if (row === null) return 0;
    if (adoption === null || (adoptAgainAt !== 0 && Date.now() >= adoptAgainAt)) {
      // Off the hand's path: rows an earlier process left on disk are replayed first. Asked on this process's first
      // hand and once more on the first hand after a segment that was too fresh to take then (its writer may have
      // been alive) is old enough. No timer: a process that saves no hand reads no directory.
      adoptAgainAt =
        adoption === null ? Date.now() + HORSE_DECISION_RECORDS_SPILL_ADOPT_MIN_AGE_MS + 30_000 : 0;
      adoption = adoptLeftovers();
    }
    if (
      memoryRows() >= HORSE_DECISION_RECORDS_HOLD_MEMORY_MAX ||
      memoryDecisions + row.decisions.length > HORSE_DECISION_RECORDS_HOLD_MEMORY_DECISIONS_MAX
    ) {
      // Memory is full, which means the disk is full or refusing too (moveRows pages out whenever it can). The
      // arriving hand is the one not held: by arrival order alone.
      noteLost('overflow');
      pump();
      return 0;
    }
    const now = Date.now();
    const item: Held = { seq: ++seq, row, refusals: 0, late: false };
    accept(item);
    pump();
    if (item.sending !== undefined) return await item.sending;
    item.late = true;
    if (now < restUntil || restMs > 0) tally.heldResting += 1;
    else if (minuteRows >= HORSE_DECISION_RECORDS_PER_MINUTE_MAX) tally.heldPerMinute += 1;
    else if (inFlight >= HORSE_DECISION_RECORDS_IN_FLIGHT_MAX) tally.heldInFlight += 1;
    else tally.heldBehind += 1;
    const held = heldRows();
    if (held > tally.heldPeak) tally.heldPeak = held;
    return 0;
  } catch {
    return 0;
  }
}

/**
 * Bounded graceful-shutdown flush (2026-12-29, SIGTERM cutover hardening): bypasses coalescing and dispatch-gap
 * timers so any 0-15 dirty in-memory rows are persisted immediately, awaits active writes within `timeoutMs`, and
 * spills any unsent in-memory rows to local disk so the next process adopts them instead of dropping them on exit.
 * Never throws.
 */
export async function flushHorseDecisionRecordsBeforeShutdown(
  timeoutMs = 2_000
): Promise<{ flushed: boolean; remainingInMemory: number; spilled: number; timedOut: boolean }> {
  const mine = generation;
  const capMs = Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : 2_000);
  const deadline = Date.now() + capMs;
  let spilled = 0;
  let timedOut = false;
  try {
    shuttingDown = true;
    if (wake !== null) {
      clearTimeout(wake);
      wake = null;
      wakeAt = 0;
    }
    pump();
    while (mine === generation) {
      const remainingMs = deadline - Date.now();
      const canSendMore =
        headRows() > 0 &&
        Date.now() >= restUntil &&
        minuteRows < HORSE_DECISION_RECORDS_PER_MINUTE_MAX;
      if (activeWrites.length === 0 && !canSendMore) break;
      if (remainingMs <= 0) {
        timedOut = true;
        break;
      }
      if (activeWrites.length === 0 && canSendMore) {
        pump();
        if (activeWrites.length === 0) break;
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      const pending = [...activeWrites];
      const settled = Promise.allSettled(pending).then(() => false);
      const expired = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), Math.max(1, remainingMs));
        (timer as { unref?: () => void }).unref?.();
      });
      try {
        const hitCap = await Promise.race([settled, expired]);
        if (hitCap) {
          timedOut = true;
          break;
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (mine === generation) pump();
    }
    // Zero-drop fallback: spill any rows still sitting in memory (e.g. DB resting, timed out, or per-minute cap)
    // to local disk so the successor process adopts them on boot.
    if (mine === generation && (headRows() > 0 || tail.length > 0)) {
      const unsent: Held[] = [];
      while (headRows() > 0) unsent.push(takeOldest());
      if (tail.length > 0) {
        for (const item of tail) memoryDecisions -= item.row.decisions.length;
        unsent.push(...tail.splice(0, tail.length));
      }
      for (let i = 0; i < unsent.length; i += HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS) {
        const chunk = unsent.slice(i, i + HORSE_DECISION_RECORDS_SPILL_SEGMENT_ROWS);
        const written = await theSpill().write(chunk.map((item) => item.row));
        if (mine !== generation) break;
        if (written) {
          spilled += chunk.length;
          spilledSeqs.push(chunk.map((item) => item.seq));
        } else {
          // Disk refused: put back in order so tally stays truthful.
          for (let j = chunk.length - 1; j >= 0; j -= 1) putBack(chunk[j]!);
          break;
        }
      }
    }
    return {
      flushed: memoryRows() === 0 && activeWrites.length === 0,
      remainingInMemory: memoryRows(),
      spilled,
      timedOut,
    };
  } catch {
    return {
      flushed: false,
      remainingInMemory: memoryRows(),
      spilled,
      timedOut,
    };
  } finally {
    if (mine === generation) shuttingDown = false;
  }
}
