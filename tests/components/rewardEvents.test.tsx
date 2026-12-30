import { projection } from '../../src/components/member-rewards/rewardProjection';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RewardAdmin, {
  RewardEvents,
  RewardIssue,
} from '../../src/components/member-rewards/RewardEvents';

const api = vi.hoisted(() => ({ respond: vi.fn(), headers: vi.fn() }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUIDStrict: async (s: string) =>
    s === 'club' ? 'club-id' : Promise.reject(new Error('Unknown club')),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'owner' }, access_token: 'fixture' } },
      }),
    },
    rpc: (name: string, params: unknown) => ({
      setHeader: (key: string, value: string) => {
        api.headers(key, value);
        return Promise.resolve({ data: api.respond(name, params), error: null });
      },
    }),
  },
}));
const terms = {
  version: 4,
  free: 600,
  vip: 1200,
  freeLimit: 600,
  vipLimit: 1200,
  mission: 5,
  missionVip: 10,
};
const event = {
  id: 'event',
  title: 'Winter',
  brand: 'River Club',
  label: 'Crown Frame',
  active: true,
  revision: 1,
  starts: '2026-12-10',
  ends: '2026-12-31',
  goal: 2,
  lane: 'missions',
  progress: 2,
  issued: 0,
  budget: 10,
  claimed: false,
  available: true,
};
const board = { today: '2026-12-15', events: [event], cases: [], terms };
beforeEach(() => {
  api.respond.mockReset();
  api.headers.mockReset();
});
afterEach(cleanup);
it('claims only by event ID, then reloads inventory without resending grants', async () => {
  api.respond
    .mockReturnValueOnce(board)
    .mockReturnValueOnce({ id: event.id })
    .mockReturnValueOnce({ ...board, events: [{ ...event, claimed: true }] });
  const refresh = vi.fn();
  render(<RewardEvents member="owner" clubId="club" onChange={refresh} />);
  const claim = await screen.findByRole('button', { name: 'Claim Crown Frame' });
  fireEvent.click(claim);
  await screen.findByText('Collected');
  expect(api.respond.mock.calls[1]).toEqual([
    'sp_reward_events_v1',
    { p_action: 'claim', p_input: { club: 'club-id', id: 'event' } },
  ]);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(api.headers).toHaveBeenCalledWith('Authorization', 'Bearer fixture');
});
it('does not use a stale session to report or load another member', async () => {
  render(<RewardEvents member="someone-else" onChange={vi.fn()} />);
  await screen.findByText(/Unable To Confirm/);
  expect(api.respond).not.toHaveBeenCalled();
});
it('reports the signed-in receipt without accepting a wallet or a target account', async () => {
  api.respond.mockReturnValueOnce({ id: 'case-id' });
  render(<RewardIssue member="owner" lane="missions" date="2026-12-15" />);
  fireEvent.click(screen.getByText('Report A Problem'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Missing cosmetic' } });
  fireEvent.click(screen.getByText('Send To Support'));
  await screen.findByText(/Report Recorded/);
  expect(api.respond.mock.calls[0]).toEqual([
    'sp_reward_events_v1',
    {
      p_action: 'report',
      p_input: { lane: 'missions', date: '2026-12-15', reason: 'Missing cosmetic' },
    },
  ]);
});
it('projects issuance from current terms and rejects invalid member counts', () => {
  expect(projection(terms, 10, 2)).toBe(8400);
  expect(projection({ ...terms, free: 450 }, 10, 2)).toBe(6900);
  expect(projection(terms, 0.5, 2)).toBeNull();
  expect(projection(terms, 10, -1)).toBeNull();
});
it('publishes only the revision shown to the reviewer', async () => {
  api.respond
    .mockReturnValueOnce({ ...board, events: [{ ...event, active: false }] })
    .mockReturnValueOnce({ id: event.id })
    .mockReturnValueOnce(board);
  render(<RewardAdmin />);
  fireEvent.click(await screen.findByText('Publish Drop'));
  await waitFor(() =>
    expect(api.respond.mock.calls[1]).toEqual([
      'sp_reward_events_v1',
      { p_action: 'toggle', p_input: { club: null, id: 'event', revision: 1 } },
    ])
  );
  await screen.findByText('Pause Drop');
});

it('does not turn an unknown club into global management', async () => {
  render(<RewardEvents member="owner" clubId="unknown" onChange={vi.fn()} />);
  await screen.findByText(/Unable To Confirm/);
  expect(api.respond).not.toHaveBeenCalled();
});
