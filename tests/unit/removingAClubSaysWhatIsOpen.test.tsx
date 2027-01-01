import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const blockers = vi.fn();
vi.mock('../../src/services/UnionOpsService', () => ({
  UnionOpsService: { getClubExitBlockers: () => blockers(), expelClub: vi.fn() },
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
import UnionClubGovernance from '../../src/components/union/UnionClubGovernance';

const quiet = {
  players_seated_in_union_games: 0,
  live_tournament_entries: 0,
  unsettled_rake_this_period: 0,
  agent_credit_outstanding: 0,
  rake_recorded_this_week: false,
  last_week_not_closed: false,
  can_force: true,
  clear_to_exit: true,
};
const open = async (state: object) => {
  blockers.mockResolvedValue({ ...quiet, ...state });
  render(<UnionClubGovernance unionId="u" clubId="c" clubName="Test Club" />);
  fireEvent.click(screen.getByText('Remove From Union'));
  await screen.findByText('Remove Test Club');
};

describe('removing a club from a union', () => {
  beforeEach(() => blockers.mockReset());

  it('never offers to force a club out of an open week, and says when it can leave', async () => {
    await open({ last_week_not_closed: true, can_force: false, clear_to_exit: false });
    expect(screen.queryByText('Force Remove')).toBeNull();
    expect(screen.getByText('Not Closed')).toBeTruthy();
    expect(screen.getByText(/The Week Turns Monday At 12:00 AM Pacific/)).toBeTruthy();
  });

  it('offers it for agent credit alone', async () => {
    await open({ agent_credit_outstanding: 75, clear_to_exit: false });
    expect(screen.getByText('Force Remove')).toBeTruthy();
  });

  it('removes a quiet club without it', async () => {
    await open({});
    expect(screen.queryByText('Force Remove')).toBeNull();
    expect(screen.getByText('Clear To Exit.')).toBeTruthy();
  });
});
