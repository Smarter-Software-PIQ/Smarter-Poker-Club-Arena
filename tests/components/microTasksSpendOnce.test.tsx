import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

// Every press sends its own request id, so the server cannot tell a second tap from a second purchase.
const spend = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/microTasksPlayer', () => ({
  readMicroTasksLeaderboard: async () => ({ rows: [], optOut: false, status: 'empty', error: '' }),
  readMicroTasksChipMilestones: async () => ({ milestones: [], status: 'empty', error: '' }),
  readMicroTasksComeback: async () => ({ nudge: null, optOut: false, status: 'empty', error: '' }),
  readMicroTasksSpendOptions: async () => ({
    options: [{ id: 'chips-1', title: 'Chips', diamonds: 500, chips: 5 }],
    status: 'ready',
    error: '',
  }),
  spendMicroTasksDiamonds: spend,
  claimMicroTasksChipMilestone: vi.fn(),
  setMicroTasksComebackOptOut: vi.fn(),
  setMicroTasksLeaderboardPrivacy: vi.fn(),
}));

import MicroTasksPlayerPanel from '../../src/components/lobby/MicroTasksPlayerPanel';

it('a double tap spends the Diamonds once', async () => {
  let finish: (answer: { ok: boolean; error: string }) => void = () => {};
  spend.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  render(<MicroTasksPlayerPanel userId="player-1" />);
  const button = await screen.findByRole('button', { name: 'Spend 500 Diamonds' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(spend).toHaveBeenCalledTimes(1);
  finish({ ok: true, error: '' });
  await waitFor(() => expect(screen.getByText('Your Diamonds Were Spent.')).toBeInTheDocument());
});
