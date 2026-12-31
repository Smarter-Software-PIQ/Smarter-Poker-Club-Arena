import { afterEach, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  RewardCenter,
  TrophyRoom,
  PublicTrophies,
} from '../../src/components/member-rewards/RewardCenter';
import type { Pilot, Catalog } from '../../src/components/member-rewards/memberRewards';

const api = vi.hoisted(() => ({ member: 'a1234567-1234-1234-1234-123456789123', call: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: api.member }, access_token: 'fixture' } },
      }),
    },
    // Reminder settings are a separate request, covered by their own test.
    rpc: (name: string, args: unknown) => ({
      setHeader: () =>
        name === 'sp_reward_return_v1' ? Promise.resolve({ data: null }) : api.call(args),
    }),
  },
}));
afterEach(() => {
  cleanup();
  api.call.mockReset();
});
const status = {
  level: 2,
  xp: 120,
  badges: [{ id: 'first', name: 'First Win', pin: false }],
  stats: { best: 8, checkins: 5, missions: 1, trophies: 1, month: 10, diamonds: 35 },
  prefs: {},
};
const page = () => (
  <MemoryRouter initialEntries={['/bonuses?club=alpha']}>
    <div className="mr-arena">
      <RewardCenter
        member={api.member}
        pilot={{ owned: [], lane: 'arena', day: 1, claimed: false } as unknown as Pilot}
        catalog={{ index: [], arena: [] } as Catalog}
        refresh={vi.fn()}
      />
    </div>
  </MemoryRouter>
);
it('reads the signed-in account and reflects verified accessibility changes', async () => {
  api.call
    .mockResolvedValueOnce({ data: status })
    .mockResolvedValueOnce({ data: { ...status, prefs: { large: true } } });
  const { container } = render(page());
  fireEvent.click(await screen.findByText('Progress'));
  expect(
    screen.getByText('Two Pair At Level 5 · 80 XP To Your Next Level.', { exact: false })
  ).toBeTruthy();
  fireEvent.click(screen.getByText('Settings'));
  fireEvent.click(screen.getByLabelText('Larger Text'));
  await waitFor(() => expect(container.querySelector('.mr-arena.rc-large')).toBeTruthy());
  expect(api.call).toHaveBeenLastCalledWith({
    p_member: api.member,
    p_action: 'save',
    p_input: { key: 'large', value: true },
    p_target: null,
  });
});
it('does not display a successful save on a lost reply', async () => {
  api.call.mockResolvedValueOnce({ data: status }).mockRejectedValueOnce(new Error('network'));
  render(<TrophyRoom member={api.member} revision={1} />);
  fireEvent.click(await screen.findByText(/Trophy Room/));
  fireEvent.click(screen.getByText('First Win'));
  await screen.findByRole('alert');
  expect(screen.getByText('First Win').getAttribute('aria-pressed')).toBe('false');
});
it('fails closed on private profiles and ignores a stale account', async () => {
  api.call.mockResolvedValue({ data: {} });
  const view = render(<PublicTrophies member={api.member} target={api.member} />);
  await waitFor(() => expect(api.call).toHaveBeenCalledTimes(1));
  view.rerender(
    <PublicTrophies member="b1234567-1234-1234-1234-123456789123" target={api.member} />
  );
  expect(view.container.textContent).toBe('');
  expect(api.call).toHaveBeenCalledTimes(1);
});
it('keeps receipt source filters scoped to the selected member', async () => {
  api.call
    .mockResolvedValueOnce({ data: status })
    .mockResolvedValueOnce({ data: { receipts: [] } })
    .mockResolvedValueOnce({
      data: {
        receipts: [
          {
            date: '2026-12-30',
            lane: 'missions',
            ordinal: 4,
            diamonds: 0,
            reason: 'issuer_unavailable',
            items: [],
          },
        ],
      },
    });
  render(page());
  fireEvent.click(await screen.findByText('History'));
  await screen.findByText('No Receipts Yet');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'missions' } });
  await screen.findByText(/2026-12-30/);
  expect(screen.getByText(/issuer unavailable/)).toBeTruthy();
  expect(api.call).toHaveBeenLastCalledWith(
    expect.objectContaining({ p_action: 'archive', p_input: { lane: 'missions', offset: 0 } })
  );
});
