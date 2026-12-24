/**
 * WHICH DECISION A RECEIPT CHANGED, WRITTEN AFTER THE HAND (2026-12-11, PLO lead-18 worker guard-v2;
 * engine/HorseHandOptionReceipts.ts noteHandOptionReceiptPointers). Insert only into
 * public.ca_horse_hand_receipt_decisions, fire-and-forget after the hand's own commit like the per-hand option
 * receipts (HorseHandReceipts.ts): the hand save never waits for it, and a failed or refused write (the table not
 * installed yet, a timeout) is never thrown and never touches the receipt rows, which keep their own table and
 * writer. A replayed hand inserts nothing twice (primary key hand_id, action_ordinal, receipt). The tally is on
 * horseHandReceiptPointersTally() for /health readers. No card, amount or person id can reach a row.
 */
import { supabase } from './supabase/client.js';
import { runInBackgroundDbLane } from './supabase/backgroundDatabaseBulkhead.js';
import { bindToProcessRoot } from './supabase/dataActorContext.js';
import { reportThrottled } from './errorReporter.js';
import { horseHandReceiptFailureText } from './HorseHandReceipts.js';
import {
  horseHandReceiptPointerRows,
  type HandOptionReceiptPointer,
} from '../engine/HorseHandOptionReceipts.js';

export const HORSE_HAND_RECEIPT_POINTERS_TABLE = 'ca_horse_hand_receipt_decisions';
export const HORSE_HAND_RECEIPT_POINTERS_WRITE_TIMEOUT_MS = 5_000;

const tally = {
  handsAttempted: 0,
  rowsWritten: 0,
  writesFailed: 0,
  lastError: null as string | null,
};
export function horseHandReceiptPointersTally(): Readonly<typeof tally> {
  return { ...tally };
}

/** Writes one hand's pointer rows; resolves to how many were sent (0 on nothing to write or any failure). Never rejects. */
export async function writeHorseHandReceiptPointers(
  handId: string,
  pointers: readonly HandOptionReceiptPointer[] | null | undefined
): Promise<number> {
  try {
    const rows = horseHandReceiptPointerRows(handId, pointers);
    if (rows.length === 0) return 0;
    tally.handsAttempted += 1;
    const { error } = await bindToProcessRoot(() =>
      runInBackgroundDbLane('horse_hand_receipt_pointers', () =>
        supabase
          .from(HORSE_HAND_RECEIPT_POINTERS_TABLE)
          .upsert(rows, { onConflict: 'hand_id,action_ordinal,receipt', ignoreDuplicates: true })
          .abortSignal(AbortSignal.timeout(HORSE_HAND_RECEIPT_POINTERS_WRITE_TIMEOUT_MS))
      )
    )();
    if (error) throw error;
    tally.rowsWritten += rows.length;
    return rows.length;
  } catch (error) {
    try {
      tally.writesFailed += 1;
      tally.lastError = horseHandReceiptFailureText(error);
      reportThrottled(
        'HorseHandReceiptPointers.write_failed',
        `hand option receipt pointers not written: ${tally.lastError}`
      );
    } catch {
      /* reporting a lost pointer never throws */
    }
    return 0;
  }
}
