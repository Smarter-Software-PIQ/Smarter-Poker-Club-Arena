import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import KingsWeeklyRakeback from '../src/pages/KingsWeeklyRakeback';
import MeetingToTalk from '../src/pages/MeetingToTalk';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => undefined }));
afterEach(() => {
  cleanup();
  rpc.mockReset();
});

it('waits for the saved rate and sends a choice only for the displayed account and revision', async () => {
  const before = { eligible: true, enabled: false, rate: 0, verified: 0, revision: 'initial' };
  rpc.mockResolvedValueOnce({ data: before });
  render(
    <MemoryRouter>
      <KingsWeeklyRakeback userId="member" />
    </MemoryRouter>
  );
  const toggle = await screen.findByRole('switch');
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(rpc).toHaveBeenCalledTimes(1);
  const saved = { ...before, enabled: true, rate: 0.1, revision: 'saved' };
  rpc.mockResolvedValueOnce({ data: saved });
  await act(async () => {
    fireEvent.click(toggle);
    fireEvent.click(toggle);
  });
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenLastCalledWith('fn_kings_weekly_rakeback', {
    p_account: 'member',
    p_enabled: true,
    p_revision: 'initial',
  });
  expect(screen.getByRole('status').textContent).toContain('10%');
  rpc.mockRejectedValueOnce(new Error('interrupted'));
  fireEvent.click(toggle);
  const check = await screen.findByText('Check Again');
  rpc.mockResolvedValueOnce({ data: { ...before, rate: 0.25 } });
  fireEvent.click(check);
  await screen.findByRole('switch');
  expect(rpc).toHaveBeenLastCalledWith('fn_kings_weekly_rakeback', {
    p_account: 'member',
    p_enabled: null,
    p_revision: null,
  });
  expect(screen.getByRole('status').textContent).toContain('25%');
});

it('requires an available time and handles a lost slot without confirming a booking', async () => {
  const first = '2026-12-30T16:00:00Z';
  const later = '2026-12-30T16:15:00Z';
  rpc
    .mockResolvedValueOnce({ data: { invited: true, slots: [first, later] } })
    .mockResolvedValueOnce({ data: { invited: true, slots: [later], taken: true } })
    .mockResolvedValueOnce({ data: { invited: true, booked: later } });
  render(<MeetingToTalk userId="agent" />);
  const select = await screen.findByRole('combobox');
  const book = screen.getByRole('button');
  expect(book.hasAttribute('disabled')).toBe(true);
  fireEvent.change(select, { target: { value: first } });
  fireEvent.click(book);
  await screen.findByRole('alert');
  expect(book.hasAttribute('disabled')).toBe(true);
  fireEvent.change(select, { target: { value: later } });
  fireEvent.click(book);
  await screen.findByText(/Booked For/);
  expect(screen.getByRole('status').textContent).toContain('10:15 AM');
  expect(rpc).toHaveBeenLastCalledWith('fn_kings_meeting_to_talk', {
    p_account: 'agent',
    p_slot: later,
  });
});
