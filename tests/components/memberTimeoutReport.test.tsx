import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberTimeoutReport as Report } from '../../src/services/MemberTimeoutService';

const read = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/MemberTimeoutService', async (original) => ({
  ...(await original<typeof import('../../src/services/MemberTimeoutService')>()),
  default: { getMemberTimeouts: read },
}));

import MemberTimeoutReport from '../../src/components/club/MemberTimeoutReport';

function report(rows: number): Report {
  return {
    days: 14,
    lateTaps: [],
    timeouts: Array.from({ length: rows }, (_, index) => ({
      at: '2026-12-09T16:00:00Z',
      handNumber: index + 1,
      tournamentName: 'Daily Tournament',
      tableName: null,
      holeCards: 'Kh Kd',
      handClass: null,
      street: 'preflop',
      action: 'fold',
      toCall: 100,
      beatSeconds: null,
      reason: 'timeout',
      lateByMs: null,
    })),
  };
}

beforeEach(() => read.mockReset());
afterEach(cleanup);

describe('timeout history keyboard access', () => {
  it('Tab reaches the named history after the range controls without adding a stop to every row', async () => {
    read.mockResolvedValue(report(40));
    const user = userEvent.setup();
    render(<MemberTimeoutReport clubId="club" userId="player" />);
    const history = await screen.findByRole('list');
    screen.getByRole('button', { name: 'Timeouts 30 Days' }).focus();
    await user.tab();

    expect(history).toHaveFocus();
    expect(history).toHaveAccessibleName('Timeout History');
    expect(screen.getAllByRole('listitem')).toHaveLength(40);
    expect(history.querySelectorAll('[tabindex]')).toHaveLength(0);
    await user.tab();
    expect(history).not.toHaveFocus();
  });

  it('an empty report does not add an empty scroll stop', async () => {
    read.mockResolvedValue(report(0));
    render(<MemberTimeoutReport clubId="club" userId="player" />);
    await screen.findByText('No Timeouts In The Last 14 Days.');
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('a denied report remains hidden instead of exposing a named history', async () => {
    read.mockResolvedValue(null);
    const view = render(<MemberTimeoutReport clubId="club" userId="player" />);
    await waitFor(() => expect(view.container).toBeEmptyDOMElement());
    expect(screen.queryByRole('list')).toBeNull();
  });
});
