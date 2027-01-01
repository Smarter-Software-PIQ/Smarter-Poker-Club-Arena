import { cashierLedgerUuid } from './cashierReceiptHistory';
import { parseTradeAmount, sumChips } from './cashierAmount';
import { PLATFORM_FROZEN_MESSAGE } from './platformFrozen';
import { cutFixed } from './format';

export type CashierBatchOutcome =
  | 'Confirmed'
  | 'Refused'
  | 'Outcome Needs Verification'
  | 'Not Submitted'
  | 'Receipt Unavailable';
export interface CashierBatchReceiptRow {
  userId: string;
  name: string;
  amount: number;
  destination: string;
  outcome: CashierBatchOutcome;
  reference: string;
  transactionId?: string;
  ticketKey?: string;
  destinationWallet?: 'agent_wallet' | 'player_wallet' | 'promo_wallet';
}

/** Retain original receipts and replace only recipients from this same batch retry. */
export function mergeCashierBatchReceiptRows(
  previous: CashierBatchReceiptRow[],
  current: CashierBatchReceiptRow[]
): CashierBatchReceiptRow[] {
  const replaced = new Set(current.map((row) => row.userId));
  return [...previous.filter((row) => !replaced.has(row.userId)), ...current];
}

/** Validate the entire visible intent before any chunk may move money. */
export function cashierBatchAmounts(
  ids: string[],
  uniform: string,
  overrides: Record<string, string>
) {
  const amounts: Record<string, number> = {};
  for (const id of ids) {
    const parsed = parseTradeAmount(overrides[id] ?? uniform);
    if (!parsed.ok) return { ok: false as const, userId: id, error: parsed.error };
    if (parsed.value > 1e9)
      return { ok: false as const, userId: id, error: 'That Amount Is Too Large' };
    amounts[id] = parsed.value;
  }
  return { ok: true as const, amounts, total: sumChips(Object.values(amounts)) };
}

/** SQLSTATE the ticket table raises past an owner's daily ticket limit (20261211012558). */
export const TICKET_LIMIT_SQLSTATE = 'CATL1';
export const TICKET_LIMIT_MESSAGE =
  'Daily Ticket Limit Reached. No Chips Were Moved. The Club Owner Sets This Limit';

/** Match exactly one acknowledgement per requested recipient; ambiguity stays unknown. */
export function cashierBatchAcknowledgement(
  results: unknown[],
  userId: string,
  promoTicket = false
): {
  outcome: CashierBatchOutcome;
  reference?: string;
  transactionId?: string;
  message?: string;
} {
  const matches = results.filter(
    (row) => row && typeof row === 'object' && (row as Record<string, unknown>).user_id === userId
  );
  if (matches.length !== 1) return { outcome: 'Outcome Needs Verification' };
  const row = matches[0] as Record<string, unknown>;
  // A fresh issue returns the ticket UUID. A replay can also carry a ledger UUID.
  if (
    promoTicket &&
    row.success === true &&
    (row.source !== 'promo_wallet' ||
      !cashierLedgerUuid(row.ticket_id) ||
      (row.transaction_id !== undefined && !cashierLedgerUuid(row.transaction_id)))
  )
    return { outcome: 'Outcome Needs Verification' };
  if (row.success === true)
    return {
      outcome: 'Confirmed',
      ...(typeof row.transaction_id === 'string' ? { transactionId: row.transaction_id } : {}),
      reference:
        typeof row.transaction_id === 'string'
          ? row.transaction_id
          : typeof row.ticket_id === 'string'
            ? row.ticket_id
            : undefined,
    };
  if (row.success === false)
    return {
      outcome: 'Refused',
      // fn_cashier_batch_transfer reports a maintenance-break refusal as
      // "Transfer Failed" with error_code 55006 (2026-10-16): name the break.
      // A ticket past the owner's daily limit is refused by the ticket table's
      // own guard with SQLSTATE CATL1 (20261211012558); the batch reports it
      // as "Transfer Failed", so name the limit instead.
      message:
        row.error_code === '55006' || row.reason === 'platform_frozen'
          ? PLATFORM_FROZEN_MESSAGE
          : row.error_code === TICKET_LIMIT_SQLSTATE
            ? TICKET_LIMIT_MESSAGE
            : typeof row.error === 'string'
              ? row.error
              : 'Transfer Was Refused',
    };
  return { outcome: 'Outcome Needs Verification' };
}

export function cashierBatchReceiptText(
  rows: CashierBatchReceiptRow[],
  batchId: string,
  club: string
): string {
  return [
    'Smarter Poker Cashier Batch Receipt',
    `Club: ${club}`,
    `Batch: ${batchId}`,
    ...rows.map(
      (row) =>
        `${row.name}: ${cutFixed(row.amount, 2)} Chips | ${row.destination} | ${row.outcome} | Reference: ${row.reference}`
    ),
    `Confirmed Total: ${cutFixed(sumChips(rows.filter((row) => row.outcome === 'Confirmed').map((row) => row.amount)), 2)} Chips`,
    ...(rows.some((row) => row.outcome === 'Outcome Needs Verification')
      ? ['Verify Pending Outcomes Before Resuming This Transfer.']
      : []),
  ].join('\n');
}
