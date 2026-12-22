/**
 * THE WALLET LEDGER NEVER SKIPS A PAGE (2026-12-22). Load More moved a page
 * counter on the tap, before the page arrived, so one failed read left the next
 * tap a page ahead and fifty movements silently missing. Every balance event
 * also threw away the pages already loaded.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  user: { id: 'fixture-a' },
  ranges: [] as Array<[number, number]>,
  answers: [] as Array<{ data: unknown; error: unknown }>,
  refresh: () => {},
  toast: { error: vi.fn() },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: m.user }) }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => m.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/usePlayerPreference', async () => {
  const { useState } = await import('react');
  return { usePlayerPreference: (_name: string, initial: string) => useState(initial) };
});
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: (_events: string[], refresh: () => void) => {
    m.refresh = refresh;
  },
}));
vi.mock('../../src/hooks/useStaggerAnimation', () => ({
  useStaggerAnimation: () => ({ style: () => ({}) }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const q: any = { select: () => q, eq: () => q, order: () => q };
      q.range = (from: number, to: number) => {
        m.ranges.push([from, to]);
        return q;
      };
      q.then = (done: (value: unknown) => void) => Promise.resolve(m.answers.shift()).then(done);
      return q;
    },
  },
}));

import TransactionHistory from '../../src/components/wallet/TransactionHistory';

const page = (...ids: string[]) => ({
  data: ids.map((id) => ({
    id,
    description: `Move ${id}`,
    type: 'credit',
    category: 'deposit',
    amount: 1,
    balance_after: 1,
    created_at: '2026-12-21T12:00:00Z',
  })),
  error: null,
});
const down = { data: null, error: { message: 'down' } };
const shown = () => screen.queryAllByText(/^Move /).map((node) => node.textContent);

beforeEach(() => {
  m.ranges.length = 0;
  m.answers.length = 0;
});
afterEach(cleanup);

async function loadTwoPages() {
  m.answers.push(page('A', 'B'), page('C', 'D'));
  render(<TransactionHistory walletId="fixture-a" limit={2} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load More' }));
  await screen.findByText('Move D');
}

it('asks for the same page again after a Load More fails', async () => {
  m.answers.push(page('A', 'B'), down, page('C', 'D'));
  render(<TransactionHistory walletId="fixture-a" limit={2} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load More' }));
  await screen.findByText('Could Not Refresh. Tap To Retry');
  fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
  await screen.findByText('Move D');
  expect(m.ranges).toEqual([
    [0, 1],
    [2, 3],
    [2, 3],
  ]);
  expect(shown()).toEqual(['Move A', 'Move B', 'Move C', 'Move D']);
});

it('a balance event joins the new movement and keeps the loaded pages', async () => {
  await loadTwoPages();
  m.answers.push(page('N', 'A'));
  await act(async () => m.refresh());
  expect(shown()).toEqual(['Move N', 'Move A', 'Move B', 'Move C', 'Move D']);
  m.answers.push(page('E'));
  fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
  await screen.findByText('Move E');
  expect(m.ranges.at(-1)).toEqual([5, 6]);
});

it('reads from the top when more arrived than one page, never leaving a gap', async () => {
  await loadTwoPages();
  m.answers.push(page('Y', 'Z'));
  await act(async () => m.refresh());
  expect(shown()).toEqual(['Move Y', 'Move Z']);
  expect(screen.getByRole('button', { name: 'Load More' })).toBeTruthy();
});

it('a filter that could not be read never stands over the old rows', async () => {
  m.answers.push(page('A'), down);
  render(<TransactionHistory walletId="fixture-a" limit={2} />);
  await screen.findByText('Move A');
  fireEvent.change(screen.getByLabelText('Filter Transactions'), { target: { value: 'debit' } });
  await waitFor(() => expect(screen.getByText('Failed To Load Transactions')).toBeTruthy());
  expect(shown()).toEqual([]);
});
