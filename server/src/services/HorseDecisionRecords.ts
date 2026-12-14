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
 * struggling database is not asked again for every hand. The tally is on horseDecisionRecordsTally() for /health.
 */
import { supabase } from './supabase/client.js';
import { reportThrottled } from './errorReporter.js';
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
 * 100 hands a minute is 144,000 a day: about 3.2 times the 44,437 hands of the 24 hours to 2026-12-13 21:45 CST. Every
 * hand is kept 30 days, so at the measured ~1.3 KB a stored hand this caps the table at about 190 MB a day and 5.6 GB
 * held, whatever the volume. Past it, records are shed and counted (shedPerMinute), never queued.
 */
export const HORSE_DECISION_RECORDS_PER_MINUTE_MAX = 100;
export const HORSE_DECISION_RECORDS_REST_MIN_MS = 60_000;
export const HORSE_DECISION_RECORDS_REST_MAX_MS = 600_000;

const tally = {
  handsWritten: 0,
  decisionsWritten: 0,
  writesFailed: 0,
  shedInFlight: 0,
  shedPerMinute: 0,
  shedResting: 0,
  lastError: null as string | null,
};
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
      tally.shedResting += 1;
      return 0;
    }
    if (now - minuteStartedAt >= 60_000) {
      minuteStartedAt = now;
      minuteRows = 0;
    }
    if (minuteRows >= HORSE_DECISION_RECORDS_PER_MINUTE_MAX) {
      tally.shedPerMinute += 1;
      return 0;
    }
    if (inFlight >= HORSE_DECISION_RECORDS_IN_FLIGHT_MAX) {
      tally.shedInFlight += 1;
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
      tally.writesFailed += 1;
      restMs =
        restMs === 0
          ? HORSE_DECISION_RECORDS_REST_MIN_MS
          : Math.min(restMs * 2, HORSE_DECISION_RECORDS_REST_MAX_MS);
      restUntil = Date.now() + restMs;
      tally.lastError = horseHandReceiptFailureText(error);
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
