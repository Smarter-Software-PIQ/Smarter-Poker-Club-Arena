import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTournamentAddOnBreak } from '../../src/hooks/useTournamentAddOnBreak';
import TournamentBreakScreen from '../../src/components/table/TournamentBreakScreen';

const fx = vi.hoisted(() => ({
  row: {} as any,
  listener: null as null | (() => void),
  stop: vi.fn(),
  now: 1_000_000,
  error: null as any,
  hold: null as Promise<void> | null,
}));
vi.mock('../../src/utils/serverClock', () => ({ serverNow: () => fx.now }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: (_id: string, cb: () => void) => {
    fx.listener = cb;
    return fx.stop;
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          const result = { data: { ...fx.row }, error: fx.error };
          await fx.hold;
          return result;
        },
      };
      return chain;
    },
  },
}));
vi.mock('../../src/services/readTournamentStandings', () => ({
  readTournamentStandings: async () => ({ data: [], error: null }),
}));
function Witness({ id = 'event' }: { id?: string }) {
  const notice = useTournamentAddOnBreak(id);
  return <output>{notice ? `${notice.cost}/${notice.chips}/${notice.endsAtMs}` : 'None'}</output>;
}
beforeEach(() => {
  vi.useFakeTimers();
  fx.now = 1_000_000;
  fx.error = null;
  fx.hold = null;
  fx.stop.mockClear();
  fx.row = {
    status: 'RUNNING',
    current_level: 8,
    late_reg_levels: 8,
    add_on_available: true,
    addon_from_start: false,
    addon_period_triggered: true,
    addon_period_started_at: new Date(fx.now).toISOString(),
    addon_period_ends_at: new Date(fx.now + 60_000).toISOString(),
    prize_pool_finalized: false,
    addon_cost: 15,
    addon_chips: 20000,
  };
});
afterEach(() => vi.useRealTimers());
const flush = async () => {
  await act(async () => {});
};
describe('the same read says when the add-on break is next (2026-12-27)', () => {
  it('tells the table in the last level before entry closes, with the price, and never after', async () => {
    const next = vi.fn();
    function Table() {
      useTournamentAddOnBreak('event', next);
      return null;
    }
    Object.assign(fx.row, {
      current_level: 6,
      addon_period_triggered: false,
      addon_period_started_at: null,
      addon_period_ends_at: null,
    });
    render(<Table />);
    await flush();
    expect(next).not.toHaveBeenCalled();
    fx.row.current_level = 7;
    await act(async () => fx.listener!());
    expect(next).toHaveBeenCalledWith({ tournamentId: 'event', cost: 15, chips: 20000 });
    next.mockClear();
    fx.row.current_level = 8;
    await act(async () => fx.listener!());
    expect(next).not.toHaveBeenCalled();
  });

  it('the table page is wired to it', () => {
    const page = readFileSync(resolve(__dirname, '../../src/pages/TablePage.tsx'), 'utf8');
    expect(page).toContain('(offer) => addOnIsNextRef.current?.(offer)');
    expect(page).toContain('addOnIsNextRef.current = useAddOnHeadsUp({');
  });
});

describe('every player receives the public add-on break notice', () => {
  it('announces the last hand before any add-on deadline exists, then uses the saved full minute', async () => {
    fx.row.addon_period_triggered = false;
    fx.row.addon_period_started_at = null;
    fx.row.addon_period_ends_at = null;
    render(<Witness />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/null');
    fx.now += 70_000;
    fx.row.addon_period_triggered = true;
    fx.row.addon_period_started_at = new Date(fx.now).toISOString();
    fx.row.addon_period_ends_at = new Date(fx.now + 60_000).toISOString();
    await act(async () => fx.listener!());
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1130000');
  });
  it('publishes the actual minute even when another phase read is pending', async () => {
    let release!: () => void;
    fx.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(<Witness />);
    await flush();
    fx.hold = new Promise<void>(() => {});
    await act(async () => {
      fx.listener!();
      fx.listener!();
      release();
    });
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1060000');
  });
  it('names the add-on last hand without claiming all tables are already paused', () => {
    render(
      <TournamentBreakScreen
        isVisible
        breakTimeRemaining={60}
        phase="last_hand"
        breakEndsAtMs={null}
        tournamentName="Event"
        nextLevel={{ level: 3, smallBlind: 50, bigBlind: 100 }}
        addOnNotice={{ cost: 15, chips: 20000 }}
      />
    );
    expect(screen.getByText('Finishing Current Hands')).toBeVisible();
    expect(screen.getByText('The Add-On Starts When All Tables Finish')).toBeVisible();
    expect(screen.queryByText('All Tables Paused')).toBeNull();
    expect(screen.queryByText('Add-On Closes In')).toBeNull();
    expect(screen.getByRole('timer')).toHaveTextContent('Last Hand');
  });
  it('reads price, grant and deadline without any player purchase eligibility check', async () => {
    const view = render(<Witness />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1060000');
    view.unmount();
    expect(fx.stop).toHaveBeenCalledOnce();
  });
  it('refuses an elapsed-clock window while late-entry levels are unfinished', async () => {
    fx.row.current_level = 3;
    render(<Witness />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('None');
    fx.row.current_level = 8;
    await act(async () => fx.listener!());
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1060000');
  });
  it('uses the same legacy cost and chip fallback as the purchase owner', async () => {
    fx.row.addon_cost = null;
    fx.row.addon_chips = null;
    fx.row.buy_in_amount = 25;
    fx.row.starting_chips = 10000;
    render(<Witness />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('25/10000/1060000');
  });
  it('never claims the early Free Buy entitlement is a paused break', async () => {
    fx.row.addon_from_start = true;
    fx.row.addon_period_ends_at = new Date(fx.now + 3600000).toISOString();
    render(<Witness />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('None');
    fx.row.addon_period_started_at = null;
    fx.row.addon_period_ends_at = null;
    await act(async () => fx.listener!());
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/null');
    fx.row.addon_period_started_at = new Date(fx.now).toISOString();
    fx.row.addon_period_ends_at = new Date(fx.now + 60000).toISOString();
    await act(async () => fx.listener!());
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1060000');
  });
  it('shows the final minute of an overlapping regular break and expires on its durable deadline', async () => {
    fx.row.addon_period_ends_at = new Date(fx.now + 300000).toISOString();
    render(<Witness />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('None');
    await act(async () => {
      fx.now += 240000;
      vi.advanceTimersByTime(240000);
    });
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1300000');
    await act(async () => {
      fx.now += 60000;
      vi.advanceTimersByTime(60000);
    });
    expect(screen.getByRole('status')).toHaveTextContent('None');
  });
  it('removes finalized offers and never paints another tournament on a switch', async () => {
    const view = render(<Witness />);
    await flush();
    fx.row.prize_pool_finalized = true;
    await act(async () => fx.listener!());
    expect(screen.getByRole('status')).toHaveTextContent('None');
    view.rerender(<Witness id="other" />);
    expect(screen.getByRole('status')).toHaveTextContent('None');
  });
  it('does not resurrect an unreadable future window and recovers on the next event', async () => {
    fx.row.addon_period_ends_at = new Date(fx.now + 300000).toISOString();
    render(<Witness />);
    await flush();
    fx.error = new Error('Read failed');
    await act(async () => fx.listener!());
    await act(async () => {
      fx.now += 240000;
      vi.advanceTimersByTime(240000);
    });
    expect(screen.getByRole('status')).toHaveTextContent('None');
    fx.error = null;
    fx.hold = null;
    await act(async () => fx.listener!());
    expect(screen.getByRole('status')).toHaveTextContent('15/20000/1300000');
  });
  it('opens a new add-on notice even if the previous break was minimized', async () => {
    const props = {
      isVisible: true,
      breakTimeRemaining: 60,
      tournamentName: 'Event',
      nextLevel: { level: 3, smallBlind: 50, bigBlind: 100 },
      breakEndsAtMs: fx.now + 60000,
    };
    const view = render(<TournamentBreakScreen {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(
      <TournamentBreakScreen {...props} addOnNotice={{ cost: 15, chips: 20000, asset: 'chips' }} />
    );
    // A notice needs a stable phase identity independent of its deadline prop.
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.getByText('Add-On Closes In')).toBeVisible();
    expect(screen.getByText('All Tables Paused')).toBeVisible();
    expect(screen.getByText('15')).toBeVisible();
    expect(screen.getByText('20,000')).toHaveAttribute('title', '20,000');
    view.rerender(<TournamentBreakScreen {...props} addOnNotice={{ cost: 15, chips: 20000 }} />);
    expect(screen.getByText('Total Cost')).toBeVisible();
    expect(screen.queryByText('Chips Total')).toBeNull();
  });
});
