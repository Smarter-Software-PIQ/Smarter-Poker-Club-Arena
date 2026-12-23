import { recoveryCanonical } from '../../src/services/CashierDurableRecovery';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import CashierPendingOperations, {
  SETTLED_AFTER_MS,
} from '../../src/components/wallet/CashierPendingOperations';
import {
  reserveCashierWalletOperation,
  readCashierWalletOperations,
  releaseCashierWalletOperationInFlight,
} from '../../src/services/CashierWalletRecovery';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: mocks }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/clubIdResolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUIDStrict: async (id: string) => id,
}));

// Model the durable server journal, including exact intent and compare-and-ack.
const durableRows = new Map<string, Record<string, any>>();
function recoveryReply(name: string, args: Record<string, any>) {
  if (!name.startsWith('fn_cashier_browser_recovery_')) return undefined;
  const scope = `${args.p_actor_id}:${args.p_club_id}:${args.p_kind}:`;
  const key = scope + args.p_intent_key;
  const row = durableRows.get(key);
  const identity = (value: Record<string, any>) => value.operationId ?? value.submissionId;
  const intent = (value: Record<string, any>, identifiers = false) => {
    const {
      failures: _failures,
      createdAt: _created,
      operationId,
      submissionId,
      opIds,
      ...rest
    } = value;
    return recoveryCanonical(identifiers ? { ...rest, operationId, submissionId, opIds } : rest);
  };
  let data: unknown;
  switch (name.split('_').at(-1)) {
    case 'send': {
      const match = [...durableRows].find(
        ([key, saved]) =>
          key.startsWith(scope) &&
          identity(saved) === args.p_identity &&
          (saved.operationId || Object.values(saved.opIds)[0]) === args.p_operation_id
      );
      data = !!match;
      if (match) durableRows.delete(match[0]);
      break;
    }
    case 'read':
      data = [...durableRows]
        .filter(([key]) => key.startsWith(scope))
        .map(([, value]) => structuredClone(value));
      break;
    case 'reserve':
      if (row && intent(row) !== intent(args.p_envelope))
        throw new Error('Recovery Intent Mismatch');
      if (!row) durableRows.set(key, structuredClone(args.p_envelope));
      data = structuredClone(durableRows.get(key));
      break;
    case 'update':
      data =
        !!row &&
        identity(row) === args.p_identity &&
        intent(row, true) === intent(args.p_envelope, true) &&
        args.p_envelope.failures.every((failure: any) =>
          row.failures.some((original: any) => original.userId === failure.userId)
        );
      if (data) durableRows.set(key, structuredClone(args.p_envelope));
      break;
    case 'ack':
      data = !!row && identity(row) === args.p_identity;
      if (data) durableRows.delete(key);
      break;
    default:
      throw new Error('Unexpected Recovery RPC');
  }
  return Promise.resolve({ data, error: null });
}

let receiptReply: any;
const defaultRpc = (name: string, args: Record<string, any>) =>
  recoveryReply(name, args) ?? Promise.resolve(receiptReply);
const user = '11111111-1111-4111-8111-111111111111';
const club = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
beforeEach(() => {
  localStorage.clear();
  durableRows.clear();
  receiptReply = { data: { operations: [] }, error: null };
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(defaultRpc);
  vi.clearAllMocks();
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
});
async function reserve() {
  return (await reserveCashierWalletOperation(user, club, 'fn_agent_wallet_send', {
    p_amount: 25,
  }))!;
}
const receiptCalls = () =>
  mocks.rpc.mock.calls.filter(([name]) => name === 'fn_cashier_recovery_receipts');
const moneyCalls = () =>
  mocks.rpc.mock.calls
    .filter(([name]) => !name.startsWith('fn_cashier_browser_recovery_'))
    .map(([name]) => name);
/** Age a reservation in both journals, as if it was made long ago. */
function age(operationId: string, by = SETTLED_AFTER_MS + 1) {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    const row = JSON.parse(localStorage.getItem(key) || 'null');
    if (row?.operationId === operationId)
      localStorage.setItem(key, JSON.stringify({ ...row, createdAt: row.createdAt - by }));
  }
  for (const [key, row] of durableRows)
    if (row.operationId === operationId)
      durableRows.set(key, { ...row, createdAt: row.createdAt - by });
}
/** A finished request is no longer on the wire in this tab. */
async function settle(row: Awaited<ReturnType<typeof reserve>>) {
  releaseCashierWalletOperationInFlight(row.operationId);
  mocks.rpc.mockClear();
}

it('renders nothing: no verification notice and no Check Original Receipts button', async () => {
  const row = await reserve();
  await settle(row);
  const view = render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() => expect(receiptCalls()).toHaveLength(1));
  expect(view.container.innerHTML).toBe('');
});
it('retires an owned key on its success receipt through the read-only door', async () => {
  const row = await reserve();
  await settle(row);
  await reserveCashierWalletOperation(other, club, 'fn_agent_wallet_send', { p_amount: 25 });
  receiptReply = {
    data: { operations: [{ operation_id: row.operationId, receipt: { success: true } }] },
    error: null,
  };
  render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() => expect(readCashierWalletOperations(user, club)).toHaveLength(0));
  expect(mocks.rpc).toHaveBeenCalledWith('fn_cashier_recovery_receipts', {
    p_club_id: club,
    p_operation_ids: [row.operationId],
    p_ticket_keys: [],
  });
  expect(readCashierWalletOperations(other, club)).toHaveLength(1);
  expect(moneyCalls()).toEqual(['fn_cashier_recovery_receipts']);
});
it('retires a key with no receipt once it is older than the settle window', async () => {
  const row = await reserve();
  await settle(row);
  age(row.operationId);
  render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() => expect(readCashierWalletOperations(user, club)).toHaveLength(0));
  expect(durableRows.size).toBe(0);
  expect(moneyCalls()).toEqual(['fn_cashier_recovery_receipts']);
});
it('keeps a young key with no receipt, so a retry still replays its original result', async () => {
  const row = await reserve();
  await settle(row);
  render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() => expect(receiptCalls()).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 0));
  expect(readCashierWalletOperations(user, club)).toHaveLength(1);
});
it('never touches a key this tab still has on the wire, however old', async () => {
  const row = await reserve();
  age(row.operationId);
  render(<CashierPendingOperations userId={user} clubId={club} />);
  await new Promise((r) => setTimeout(r, 20));
  expect(receiptCalls()).toHaveLength(0);
  expect(readCashierWalletOperations(user, club)).toHaveLength(1);
  // Once the wire request finishes and releases its guard, the next visibility
  // sweep retires the aged key cleanly.
  releaseCashierWalletOperationInFlight(row.operationId);
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(readCashierWalletOperations(user, club)).toHaveLength(0));
  expect(durableRows.size).toBe(0);
});
it('keeps every key when the receipt read fails and sends no money request', async () => {
  const row = await reserve();
  await settle(row);
  age(row.operationId);
  receiptReply = { data: null, error: { code: '42501' } };
  render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() => expect(receiptCalls()).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 0));
  expect(readCashierWalletOperations(user, club)).toHaveLength(1);
  expect(moneyCalls()).toEqual(['fn_cashier_recovery_receipts']);
});
it('drops a detached account response instead of retiring keys after the account changed', async () => {
  const row = await reserve();
  await settle(row);
  age(row.operationId);
  let finish!: (value: unknown) => void;
  mocks.rpc.mockImplementation((name, args) =>
    name === 'fn_cashier_recovery_receipts'
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : defaultRpc(name, args)
  );
  const view = render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() => expect(receiptCalls()).toHaveLength(1));
  view.rerender(<CashierPendingOperations userId={other} clubId={club} />);
  const { act } = await import('@testing-library/react');
  await act(async () => finish({ data: { operations: [] }, error: null }));
  expect(readCashierWalletOperations(user, club)).toHaveLength(1);
});

it('keeps both wallet journals when the server cannot lock the aged send', async () => {
  const row = await reserve();
  await settle(row);
  age(row.operationId);
  mocks.rpc.mockImplementation((name, args) =>
    name === 'fn_cashier_browser_recovery_close_send'
      ? Promise.resolve({ data: false, error: null })
      : defaultRpc(name, args)
  );
  render(<CashierPendingOperations userId={user} clubId={club} />);
  await waitFor(() =>
    expect(mocks.rpc).toHaveBeenCalledWith(
      'fn_cashier_browser_recovery_close_send',
      expect.objectContaining({ p_operation_id: row.operationId, p_reason: 'aged' })
    )
  );
  expect(durableRows.size).toBe(1);
  expect(readCashierWalletOperations(user, club)).toHaveLength(1);
  expect(moneyCalls()).toEqual(['fn_cashier_recovery_receipts']);
});
