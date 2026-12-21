import { describe, expect, it } from 'vitest';
import {
  cashierLedgerUuid,
  cashierTicketTransactionId,
} from '../../src/utils/cashierReceiptHistory';

const id = 'ae459d94-77ca-488c-8a3a-0a23114962b9';
const ticket = 'ddc36f38-83a5-450e-936c-24910965b42d';
const key = 'ticket-key';

describe('cashier receipt history', () => {
  it('uses the server transaction UUID for a confirmed exact ticket key', () => {
    const data = {
      tickets: [
        {
          ticket_key: key,
          receipt: { success: true, ticket_id: ticket, transaction_id: id.toUpperCase() },
        },
      ],
    };
    expect(cashierTicketTransactionId(data, key)).toBe(id);
    expect(cashierTicketTransactionId(data, 'other-key')).toBeUndefined();
    expect(
      cashierTicketTransactionId({ tickets: [...data.tickets, ...data.tickets] }, key)
    ).toBeUndefined();
  });

  it('never substitutes a ticket UUID or an operation reference for a ledger UUID', () => {
    expect(cashierLedgerUuid('attempt-1')).toBeUndefined();
    expect(
      cashierTicketTransactionId(
        { tickets: [{ ticket_key: key, receipt: { success: true, ticket_id: ticket } }] },
        key
      )
    ).toBeUndefined();
    expect(
      cashierTicketTransactionId(
        { tickets: [{ ticket_key: key, receipt: { success: false, transaction_id: id } }] },
        key
      )
    ).toBeUndefined();
    expect(
      cashierTicketTransactionId(
        { tickets: [{ ticket_key: key, receipt: { success: true, transaction_id: 'bad' } }] },
        key
      )
    ).toBeUndefined();
  });
});

it('only maps promo history to its exact wallet, ticket and transaction', () => {
  const receipt = { success: true, ticket_id: ticket, transaction_id: id, source: 'promo_wallet' };
  const lookup = (row: unknown) =>
    cashierTicketTransactionId({ tickets: [{ ticket_key: key, receipt: row }] }, key, true);
  expect(lookup(receipt)).toBe(id);
  expect(lookup({ ...receipt, source: 'player_wallet' })).toBeUndefined();
  expect(lookup({ ...receipt, source: undefined })).toBeUndefined();
  expect(lookup({ ...receipt, ticket_id: null })).toBeUndefined();
});
