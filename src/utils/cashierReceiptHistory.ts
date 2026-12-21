const LEDGER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function cashierLedgerUuid(value: unknown): string | undefined {
  return typeof value === 'string' && LEDGER_UUID.test(value) ? value.toLowerCase() : undefined;
}

/** Translate an exact successful ticket receipt to its transaction reference. */
export function cashierTicketTransactionId(
  data: unknown,
  ticketKey: string,
  promoTicket = false
): string | undefined {
  if (!data || typeof data !== 'object' || !('tickets' in data) || !Array.isArray(data.tickets))
    return undefined;
  const matches = data.tickets.filter(
    (row) => row && typeof row === 'object' && row.ticket_key === ticketKey
  );
  if (matches.length !== 1 || matches[0].receipt?.success !== true) return undefined;
  const receipt = matches[0].receipt;
  if (!cashierLedgerUuid(receipt.ticket_id)) return undefined;
  if (promoTicket !== (receipt.source === 'promo_wallet')) return undefined;
  return cashierLedgerUuid(receipt.transaction_id);
}
