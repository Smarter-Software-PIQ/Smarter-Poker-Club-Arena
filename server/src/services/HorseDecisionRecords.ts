/**
 * EVERY HORSE DECISION KEEPS ITS RECORD, WRITTEN AFTER THE HAND (2026-12-13, PLO lead-20 worker evidence20;
 * engine/HorseDecisionRecord.ts). Insert only into public.ca_horse_decision_records, one row per committed hand,
 * fire-and-forget after the hand's own commit like the per-hand option receipts and their pointers
 * (HorseHandReceipts.ts, HorseHandReceiptDecisions.ts): the hand save never waits for it, and a failed, refused, timed
 * out or shed write (the table not installed yet, a timeout, the ceiling) is never thrown and touches nothing else.
 * A replayed hand inserts nothing twice (primary key hand_id). Horse seats only (the roster decides; an unknown
 * roster writes nothing). No card and no person id can reach a row.
 *
 * BOUNDED. At most HORSE_DECISION_RECORDS_IN_FLIGHT_MAX writes are open at once and at most
 * HORSE_DECISION_RECORDS_PER_MINUTE_MAX rows are sent per minute by one engine process; past either, the hand's record
 * is shed and counted. After a failed write the writer rests (one minute, doubling to ten) so a missing table or a
 * struggling database is not asked again for every hand. The tally (kept, shed by cause, failed, timed out) is
 * horseDecisionRecordsTally(), published on the engine's /health as `horseDecisionRecords`.
 *
 * EVERY LOST RECORD IS COUNTED WHERE AN ALARM READS IT (2026-12-17, harden21). Each shed or failed hand also
 * increments poker_horse_decision_records_lost_total{cause} on /metrics (noteLost below, the one place a loss is
 * counted), which the alert HorseBrainDecisionRecordsLost reads. A tally on /health alone is a guard with no reader
 * (CLAUDE.md 10.86 rule 3): that is how the December 16 evening shed went unseen.
 */
import { supabase } from './supabase/client.js';
import { reportThrottled } from './errorReporter.js';
import { horseDecisionRecordsLostTotal } from '../observability/engineInstruments.js';
import { horseHandReceiptFailureText } from './HorseHandReceipts.js';
import {
  HORSE_DECISION_RECORDS_TABLE,
  horseDecisionRecordRow,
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
 * 300 is 1.3 times the busiest measured 60 seconds: no minute of those seven days would have shed. Storage is bounded
 * by the ONE 30-day retention every hand has (never by shedding, and never differently for a hand with a person): a
 * stored hand is 1,175 bytes with its index (146 MB for 124,454 rows), so today's volume is 61 MB a day and 1.84 GB
 * held. The ceiling itself, if every minute of 30 days ran at it, is 432,000 hands and 508 MB a day, 15.2 GB held;
 * should the table ever need to be smaller, shorten the retention for every hand. Past the ceiling records are shed
 * and counted (shedPerMinute, on /health as horseDecisionRecords), never queued.
 */
export const HORSE_DECISION_RECORDS_PER_MINUTE_MAX = 300;
export const HORSE_DECISION_RECORDS_REST_MIN_MS = 60_000;
export const HORSE_DECISION_RECORDS_REST_MAX_MS = 600_000;

const tally = {
  handsWritten: 0,
  decisionsWritten: 0,
  writesFailed: 0,
  /** Of writesFailed, the writes that gave up at HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS. */
  writesTimedOut: 0,
  shedInFlight: 0,
  shedPerMinute: 0,
  shedResting: 0,
  lastError: null as string | null,
};
/** The one place a lost record is counted: the /health tally and the alarm's counter move together. */
function noteLost(cause: 'per_minute' | 'in_flight' | 'resting' | 'write_failed'): void {
  if (cause === 'per_minute') tally.shedPerMinute += 1;
  else if (cause === 'in_flight') tally.shedInFlight += 1;
  else if (cause === 'resting') tally.shedResting += 1;
  else tally.writesFailed += 1;
  try {
    horseDecisionRecordsLostTotal.inc(1, { cause });
  } catch {
    /* counting a lost record never throws */
  }
}

let inFlight = 0;
let minuteStartedAt = 0;
let minuteRows = 0;
let restUntil = 0;
let restMs = 0;

export function horseDecisionRecordsTally(): Readonly<typeof tally> {
  return { ...tally };
}

/** Tests only: put the writer back to a fresh process. */
export function resetHorseDecisionRecordsWriterForTest(): void {
  tally.handsWritten = 0;
  tally.decisionsWritten = 0;
  tally.writesFailed = 0;
  tally.writesTimedOut = 0;
  tally.shedInFlight = 0;
  tally.shedPerMinute = 0;
  tally.shedResting = 0;
  tally.lastError = null;
  inFlight = 0;
  minuteStartedAt = 0;
  minuteRows = 0;
  restUntil = 0;
  restMs = 0;
}

/**
 * Writes one hand's record row; resolves to how many decisions were sent (0 on nothing to write, a shed write or any
 * failure). Never rejects, never throws synchronously.
 */
export async function writeHorseDecisionRecords(
  handId: string,
  meta: Parameters<typeof horseDecisionRecordRow>[1],
  records: readonly PendingHorseDecisionRecord[] | null | undefined,
  roster: ReadonlyArray<{ userId: string; isHorse: boolean }> | null | undefined
): Promise<number> {
  let opened = false;
  try {
    const row = horseDecisionRecordRow(handId, meta, records, roster);
    if (row === null) return 0;
    const now = Date.now();
    if (now < restUntil) {
      noteLost('resting');
      return 0;
    }
    if (now - minuteStartedAt >= 60_000) {
      minuteStartedAt = now;
      minuteRows = 0;
    }
    if (minuteRows >= HORSE_DECISION_RECORDS_PER_MINUTE_MAX) {
      noteLost('per_minute');
      return 0;
    }
    if (inFlight >= HORSE_DECISION_RECORDS_IN_FLIGHT_MAX) {
      noteLost('in_flight');
      return 0;
    }
    minuteRows += 1;
    inFlight += 1;
    opened = true;
    const { error } = await supabase
      .from(HORSE_DECISION_RECORDS_TABLE)
      .upsert(row, { onConflict: 'hand_id', ignoreDuplicates: true })
      .abortSignal(AbortSignal.timeout(HORSE_DECISION_RECORDS_WRITE_TIMEOUT_MS));
    if (error) throw error;
    tally.handsWritten += 1;
    tally.decisionsWritten += row.decisions.length;
    restMs = 0;
    return row.decisions.length;
  } catch (error) {
    try {
      noteLost('write_failed');
      restMs =
        restMs === 0
          ? HORSE_DECISION_RECORDS_REST_MIN_MS
          : Math.min(restMs * 2, HORSE_DECISION_RECORDS_REST_MAX_MS);
      restUntil = Date.now() + restMs;
      tally.lastError = horseHandReceiptFailureText(error);
      if (tally.lastError.startsWith('timeout')) tally.writesTimedOut += 1;
      reportThrottled(
        'HorseDecisionRecords.write_failed',
        `horse decision records not written: ${tally.lastError}`
      );
    } catch {
      /* reporting a lost record never throws */
    }
    return 0;
  } finally {
    if (opened) inFlight = Math.max(0, inFlight - 1);
  }
}
