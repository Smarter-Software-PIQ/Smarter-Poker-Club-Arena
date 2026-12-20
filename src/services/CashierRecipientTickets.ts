import { supabase } from '../lib/supabase';

export type TicketStatus = 'issued' | 'redeemed' | 'cancelled';
export type TicketBalance = Record<TicketStatus, number> & { user_id: string; value: string };
export interface RecipientTicket {
  id: string;
  value: string;
  status: TicketStatus;
  issued_at: string;
  closed_at: string | null;
  entry_only: boolean;
  targeted: boolean;
  event_name: string | null;
  promo: boolean;
}

const amount = (v: unknown) => typeof v === 'string' && /^\d+(\.\d+)?$/.test(v);
const date = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const PAGE = 20;

export async function readRecipientTickets(
  clubId: string,
  ids: string[],
  status: TicketStatus | null = null,
  after: string | null = null
) {
  const { data, error } = await supabase.rpc('fn_cashier_recipient_tickets', {
    p_club_id: clubId,
    p_user_ids: ids,
    p_status: status,
    p_after: after,
  });
  if (error) throw error;
  const balances: TicketBalance[] = data?.balances;
  const tickets: RecipientTicket[] = data?.tickets;
  const expected = new Set(ids);
  if (
    !Array.isArray(balances) ||
    !Array.isArray(tickets) ||
    balances.some(
      (b) =>
        !b ||
        !expected.delete(b.user_id) ||
        !amount(b.value) ||
        ![b.issued, b.redeemed, b.cancelled].every((n) => Number.isSafeInteger(n) && n >= 0)
    ) ||
    expected.size ||
    tickets.length > (status ? PAGE + 1 : 0) ||
    (status && !after && tickets.length !== Math.min(PAGE + 1, balances[0][status])) ||
    tickets.some(
      (t) =>
        !t ||
        typeof t.id !== 'string' ||
        !t.id ||
        t.status !== status ||
        !amount(t.value) ||
        !date(t.issued_at) ||
        (t.closed_at !== null && !date(t.closed_at)) ||
        (t.event_name !== null && typeof t.event_name !== 'string') ||
        ![t.promo, t.entry_only, t.targeted].every((flag) => typeof flag === 'boolean')
    ) ||
    new Set(tickets.map((t) => t.id)).size !== tickets.length
  ) {
    throw new Error('Incomplete Cashier Ticket Inventory');
  }
  return { balances, tickets: tickets.slice(0, PAGE), more: tickets.length > PAGE };
}
