import { useEffect, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import { resolveClubUUIDStrict } from '../../utils/clubIdResolver';
import { reportError } from '../../utils/errorReporter';
import {
  clearCashierWalletOperation,
  isCashierWalletOperationInFlight,
  readCashierWalletRecoveryState,
  readDurableCashierWalletOperations,
  type CashierWalletOperation,
} from '../../services/CashierWalletRecovery';
import { isEntityId } from '../../utils/entityId';

/**
 * Silent receipt sweep for saved Cashier retry keys (Dan 2026-12-11: "REMOVE
 * ... '2 Wallet Operations Need Verification' ... AND REMOVE 'CHECK ORIGINAL
 * RECEIPTS'").
 *
 * The old panel asked the operator to press a button to look up receipts,
 * and a key whose request was refused stayed "unverified" for ever, because a
 * refusal commits its intent row with no receipt. Nothing an operator could
 * do cleared it. This sweep does the lookup itself and closes every key the
 * server has settled:
 *
 * - A success receipt means the chips moved: the key is retired.
 * - No receipt, and the reservation is older than SETTLED_AFTER_MS: nothing
 *   moved. Every Cashier money door writes its receipt in the same
 *   transaction as the chip movement (fn_cashier_exact_intent_finish inside
 *   the wrapper), and no request can stay open anywhere near that long, so a
 *   key with no receipt by then belongs to a request that rolled back or was
 *   refused. Retiring a key never moves chips.
 * - A key this tab still has on the wire is never touched, however old.
 * - Anything younger, or any read that fails, is kept for the next visit.
 *
 * It renders nothing. Interrupted transfers in the current session still raise
 * the Transfer Recovery alert where the operator can act on them.
 */
export const SETTLED_AFTER_MS = 30 * 60 * 1000;

export async function sweepCashierWalletOperations(
  clubId: string,
  operations: CashierWalletOperation[],
  now = Date.now(),
  live: () => boolean = () => true
): Promise<{ recorded: number; settled: number; kept: number }> {
  const result = { recorded: 0, settled: 0, kept: 0 };
  const candidates = operations.filter((row) => !isCashierWalletOperationInFlight(row.operationId));
  result.kept += operations.length - candidates.length;
  for (let offset = 0; offset < candidates.length; offset += 25) {
    if (!live()) return result;
    const chunk = candidates.slice(offset, offset + 25);
    const { data, error } = await supabase.rpc('fn_cashier_recovery_receipts', {
      p_club_id: clubId,
      p_operation_ids: chunk.map((row) => row.operationId),
      p_ticket_keys: [],
    });
    if (error) throw error;
    if (!data || !Array.isArray(data.operations)) throw new Error('Receipt Response Missing');
    for (const row of chunk) {
      if (!live() || isCashierWalletOperationInFlight(row.operationId)) {
        result.kept++;
        continue;
      }
      const recorded = data.operations.some(
        (receipt: { operation_id?: string; receipt?: { success?: boolean } }) =>
          receipt.operation_id === row.operationId && receipt.receipt?.success === true
      );
      if (recorded) {
        await clearCashierWalletOperation(row);
        result.recorded++;
      } else if (Number.isFinite(row.createdAt) && now - row.createdAt >= SETTLED_AFTER_MS) {
        await clearCashierWalletOperation(row);
        result.settled++;
      } else result.kept++;
    }
  }
  return result;
}

export default function CashierPendingOperations({
  userId,
  clubId: routeClubId,
}: {
  userId?: string;
  clubId: string | null;
}) {
  const running = useRef(false);
  useEffect(() => {
    let live = true;
    async function sweep() {
      if (!userId || !routeClubId || running.current) return;
      running.current = true;
      try {
        const clubId = isEntityId(routeClubId)
          ? routeClubId
          : await resolveClubUUIDStrict(routeClubId);
        if (!live || !clubId) return;
        const local = readCashierWalletRecoveryState(userId, clubId).operations;
        const durable = await readDurableCashierWalletOperations(userId, clubId);
        if (!live) return;
        const operations = [
          ...new Map([...local, ...durable].map((row) => [row.operationId, row])).values(),
        ];
        if (operations.length)
          await sweepCashierWalletOperations(clubId, operations, Date.now(), () => live);
      } catch (error) {
        // Keys stay exactly as they were; the next visit tries again.
        reportError(error, 'CashierPendingOperations.Sweep');
      } finally {
        running.current = false;
      }
    }
    void sweep();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void sweep();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId, routeClubId]);
  return null;
}
