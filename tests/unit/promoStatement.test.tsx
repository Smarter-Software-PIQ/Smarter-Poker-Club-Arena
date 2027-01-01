import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PromoStatement } from '../../src/components/club/PromoStatement';
import {
  parseStatement,
  collectStatement,
  type StatementRequest,
  statementCsv,
  statementFields,
} from '../../src/services/PromoStatementService';
const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'viewer' } }) }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const request = { section: 'grants' as const, page: 0, asOf: null };
const props = {
  clubId: 'a0000000-0000-4000-8000-000000000003',
  userId: 'a0000000-0000-4000-8000-000000000002',
  revision: 1,
};
const row = {
  kind: 'agent_promo',
  at: '2026-12-29T00:00:00Z',
  amount: 10,
  target: 40,
  multiplier: 4,
  remaining: null,
  issuer: '=formula()',
};
const page = {
  ...request,
  success: true,
  as_of: row.at,
  more: false,
  audit: false,
  withdrawals: true,
  rows: [row],
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('refuses wrong sections, private information and malformed money', () => {
  expect(() => parseStatement({ ...page, section: 'fees' }, request)).toThrow();
  expect(() =>
    parseStatement({ ...page, rows: [{ ...row, reason: 'Private' }] }, request)
  ).toThrow();
  expect(() => parseStatement({ ...page, rows: [{ ...row, target: null }] }, request)).toThrow();
  expect(statementFields(row, 'grants')).toContainEqual(['Remaining', 'Not Recorded']);
  expect(statementCsv(parseStatement(page, request), props.clubId, props.userId)).toContain(
    "'=formula()"
  );
});
it('requires an explicit click, limits staff controls and removes the previous account on a switch', async () => {
  state.rpc.mockReturnValue({
    setHeader: () => ({ abortSignal: () => Promise.resolve({ data: page, error: null }) }),
  });
  const view = render(<PromoStatement {...props} />);
  expect(state.rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('View Promo History'));
  await waitFor(() => expect(screen.getByText('Page CSV')).toBeTruthy());
  expect(state.rpc).toHaveBeenCalledTimes(1);
  expect(state.rpc).toHaveBeenCalledWith(
    'fn_ca_promo_statement',
    expect.objectContaining({ p_club_id: props.clubId, p_user_id: props.userId })
  );
  expect(screen.queryByText('Override Audit')).toBeNull();
  view.rerender(<PromoStatement {...props} userId={props.clubId} />);
  expect(screen.queryByText('Page CSV')).toBeNull();
  expect(screen.getByText('View Promo History')).toBeTruthy();
});
it('uses a single server cutoff for the combined statement, with no private audit notes', async () => {
  const read = vi.fn(async (input: StatementRequest) => ({
    ...page,
    section: input.section,
    audit: true,
    page: input.page,
    more: input.section === 'grants' && input.page === 0,
  }));
  const pages = await collectStatement(read, null, new AbortController().signal);
  expect(pages.map((p) => p.section)).toEqual([
    'grants',
    'grants',
    'activity',
    'fees',
    'withdrawals',
  ]);
  expect(read.mock.calls.slice(1).every(([input]) => input.asOf === row.at)).toBe(true);
  const csv = statementCsv(pages, props.clubId, props.userId);
  expect(csv).toContain('Fee History');
  expect(csv).not.toContain('Override Audit');
});
it('never exports partial results on a scope change or cancellation', async () => {
  const signal = new AbortController();
  const read = vi.fn(async (input: StatementRequest) => ({
    ...page,
    section: input.section,
    audit: input.section === 'fees',
  }));
  await expect(collectStatement(read, null, signal.signal)).rejects.toThrow('Scope Changed');
  signal.abort();
  await expect(collectStatement(read, null, signal.signal)).rejects.toThrow('Cancelled');
});
