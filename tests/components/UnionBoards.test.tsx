import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ points: vi.fn(), newPlayers: vi.fn(), weeklyPlay: vi.fn() }));
vi.mock('../../src/services/unionBoardsService', () => ({ unionBoardsService: api }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import { UnionBoards } from '../../src/components/leaderboard/UnionBoards';
import { playBeforeAndAfter } from '../../src/utils/playBeforeAndAfter';

const show = (canManage: boolean) =>
  render(
    <MemoryRouter>
      <UnionBoards unionId="union-one" canManage={canManage} />
    </MemoryRouter>
  );
const week = (start: string, players: number, hands: number, since: boolean, current = false) => ({
  club_id: 'kings',
  club_name: 'KINGS CLUB',
  week_start: `${start}T00:00:00Z`,
  active_players: players,
  hands,
  since_prizes: since,
  is_current: current,
});

describe('UnionBoards', () => {
  beforeEach(() => {
    api.points.mockReset().mockResolvedValue([
      {
        user_id: 'a',
        display_name: 'Ace',
        avatar_url: null,
        points: 1143,
        scoring_finishes: 10,
        wins: 1,
        best_place: 1,
        rank: 1,
        is_me: false,
        round_start: '2026-12-27T00:00:00Z',
        round_end: '2027-01-03T00:00:00Z',
      },
    ]);
    api.newPlayers.mockReset().mockResolvedValue([]);
    api.weeklyPlay.mockReset().mockResolvedValue([]);
  });

  it('reads nothing until a board is opened, then shows points, the rule and Chicago time', async () => {
    show(false);
    expect(api.points).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tournament Points' }));
    await screen.findByText('1,143');
    expect(
      screen.getByText('Saturday, Dec 26 At 6:00 PM To Saturday, Jan 2 At 6:00 PM, Chicago Time.')
    ).toBeTruthy();
    expect(screen.getByText('No Prizes Are Paid On This Board.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Last Week' }));
    await screen.findByText('1,143');
    expect(api.points).toHaveBeenLastCalledWith('union-one', 'weekly', -1);
  });

  it('speaks of the club when the boards are a standalone club’s own', async () => {
    render(
      <MemoryRouter>
        <UnionBoards unionId="club-one" canManage scope="club" />
      </MemoryRouter>
    );
    expect(screen.getByLabelText('More Club Boards').textContent).toContain('Weekly Play');
    fireEvent.click(screen.getByRole('button', { name: 'New Players' }));
    await screen.findByText(
      'Players In Their First 30 Days In The Club, Ranked By Hands Dealt Since They Joined.'
    );
    expect(api.newPlayers).toHaveBeenCalledWith('club-one');
    expect(screen.queryByText(/Union/)).toBeNull();
  });

  it('offers weekly play to managers only', async () => {
    const { unmount } = show(false);
    expect(screen.queryByRole('button', { name: 'Weekly Play' })).toBeNull();
    unmount();
    api.weeklyPlay.mockResolvedValue([week('2026-12-20', 207, 32301, false)]);
    show(true);
    fireEvent.click(screen.getByRole('button', { name: 'Weekly Play' }));
    await screen.findByText('32,301');
    expect(screen.getAllByText('Not Yet')).toHaveLength(2);
  });

  it('says a board failed and retries it', async () => {
    api.newPlayers.mockRejectedValueOnce(new Error('down'));
    show(false);
    fireEvent.click(screen.getByRole('button', { name: 'New Players' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('No New Players Have Been Dealt A Hand Yet.');
  });

  it('averages finished weeks only, four before against every week since', () => {
    const [kings] = playBeforeAndAfter([
      week('2027-01-17', 999, 99999, true, true),
      week('2027-01-10', 30, 300, true),
      week('2027-01-03', 10, 100, true),
      week('2026-12-27', 8, 80, false),
      week('2026-12-20', 6, 60, false),
      week('2026-12-13', 4, 40, false),
      week('2026-12-06', 2, 20, false),
      week('2026-11-29', 500, 5000, false),
    ]);
    expect([kings.playersBefore, kings.playersAfter, kings.handsBefore, kings.handsAfter]).toEqual([
      5, 20, 50, 200,
    ]);
  });
});
