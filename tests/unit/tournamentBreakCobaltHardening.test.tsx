import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TournamentBreakScreen from '../../src/components/table/TournamentBreakScreen';

const state = vi.hoisted(() => ({
  rows: [] as Array<{
    id: string;
    user_id: string;
    listed: { id: string };
    username: string;
    chips: number;
    status: string;
    add_on?: boolean;
  }>,
  total: 36,
  level: 4,
  structure: [
    { smallBlind: 25, bigBlind: 50 },
    { smallBlind: 50, bigBlind: 100 },
    { smallBlind: 100, bigBlind: 200 },
    { smallBlind: 150, bigBlind: 300 },
    { smallBlind: 200, bigBlind: 400, ante: 40 },
  ] as unknown,
  onAddOn: vi.fn(),
}));

vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: () => {},
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: () => () => {},
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const query: any = {
        select: () => query,
        abortSignal: () => query,
        eq: () => query,
        order: () => query,
        gt: () => query,
        in: () => query,
        limit: () => query,
        maybeSingle: async () => ({
          data: {
            current_level: state.level,
            blind_level_state: null,
            blind_structure: state.structure,
            prize_pool: 5000,
            current_players: state.total,
          },
          error: null,
        }),
        then: (resolve: any, reject: any) =>
          Promise.resolve({ data: state.rows, count: state.rows.length, error: null }).then(
            resolve,
            reject
          ),
      };
      return query;
    },
  },
}));

const baseProps = {
  isVisible: true,
  tournamentId: 'cobalt-break-1',
  heroUserId: 'hero-1',
  tournamentName: 'Evening Deep Stack',
  breakTimeRemaining: 300,
  nextLevel: { level: 5, smallBlind: 200, bigBlind: 400, ante: 40 },
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T18:00:00.000Z'));
  state.onAddOn.mockReset();
  state.rows = [
    {
      id: '0001',
      user_id: 'hero-1',
      listed: { id: 'hero-1' },
      username: 'HeroPlayer',
      chips: 18500,
      status: 'playing',
      add_on: false,
    },
    {
      id: '0002',
      user_id: 'u-2',
      listed: { id: 'u-2' },
      username: 'LeaderOne',
      chips: 42000,
      status: 'playing',
      add_on: true,
    },
  ];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Cobalt TournamentBreakScreen behavior and hardening', () => {
  it('mounts Cobalt chrome, brand, close artwork, header artwork, and status bar across states', async () => {
    const { container, rerender } = render(
      <TournamentBreakScreen {...baseProps} phase="counting_down" />
    );
    await flush();
    expect(container.querySelector('.break-screen.tournament-cobalt')).not.toBeNull();
    expect(container.querySelector('.tournament-cobalt__chrome--break')).not.toBeNull();
    expect(container.querySelector('.tournament-cobalt__brand')).not.toBeNull();
    expect(container.querySelector('.tournament-cobalt__close-art')).not.toBeNull();
    expect(container.querySelector('.tournament-cobalt__header-art')).not.toBeNull();
    expect(container.querySelector('.tournament-cobalt__chrome--status')).not.toBeNull();

    rerender(
      <TournamentBreakScreen
        {...baseProps}
        phase="counting_down"
        addOnNotice={{ cost: 35, chips: 20000, asset: 'chips' }}
        onAddOn={state.onAddOn}
      />
    );
    await flush();
    expect(container.querySelector('.tournament-cobalt__chrome--silver')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Add On Now' })).toBeEnabled();

    rerender(
      <TournamentBreakScreen
        {...baseProps}
        phase="last_hand"
        heroHandLive
        addOnNotice={{ cost: 35, chips: 20000, asset: 'chips' }}
      />
    );
    await flush();
    expect(
      container.querySelector('.break-screen__minimized--notice.tournament-cobalt')
    ).not.toBeNull();
  });

  it('never unmounts for a single frame when phase transitions from last_hand to counting_down', async () => {
    const { rerender } = render(
      <TournamentBreakScreen
        {...baseProps}
        phase="last_hand"
        breakEndsAtMs={undefined}
        breakTimeRemaining={300}
      />
    );
    await flush();
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Immediately upon flipping to counting_down, synchronous wall-clock math
    // keeps the dialog mounted with 5:00 instead of flashing displayTime === 0.
    rerender(
      <TournamentBreakScreen
        {...baseProps}
        phase="counting_down"
        breakEndsAtMs={undefined}
        breakTimeRemaining={300}
      />
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('timer')).toHaveTextContent('5:00');
  });

  it('subtracts real elapsed time on visibility restore instead of resetting fallback countdown to 5:00', async () => {
    render(
      <TournamentBreakScreen
        {...baseProps}
        phase="counting_down"
        breakEndsAtMs={undefined}
        breakTimeRemaining={300}
      />
    );
    await flush();
    expect(screen.getByRole('timer')).toHaveTextContent('5:00');

    // Simulate background tab throttling for 90 seconds, then waking back up.
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => {
      vi.advanceTimersByTime(90_000);
    });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByRole('timer')).toHaveTextContent('3:30');
  });

  it('minimizes on global Escape, respects an overlying aria-modal dialog, and restores focus', async () => {
    render(<TournamentBreakScreen {...baseProps} phase="counting_down" />);
    await flush();

    // While a modal dialog (e.g. AddOnModal) sits above the break screen,
    // Escape must NOT minimize the break screen underneath.
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Tournament Break' })).toBeTruthy();
    modal.remove();

    // Once no modal overlays it, Escape from anywhere minimizes and focuses the reopen button.
    fireEvent.keyDown(window, { key: 'Escape' });
    const reopen = screen.getByRole('button', { name: 'Open Break Screen' });
    expect(reopen).toBeTruthy();
    expect(document.activeElement).toBe(reopen);

    // Reopening focuses the close button; clicking Close minimizes and focuses reopen again.
    fireEvent.click(reopen);
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(closeBtn);
    fireEvent.click(closeBtn);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open Break Screen' }));
  });

  it('assigns unique aria-labelledby IDs when multiple break screens mount in tile view', async () => {
    render(
      <>
        <TournamentBreakScreen {...baseProps} tournamentId="t-a" />
        <TournamentBreakScreen {...baseProps} tournamentId="t-b" />
      </>
    );
    await flush();
    const dialogs = screen.getAllByRole('dialog');
    expect(dialogs).toHaveLength(2);
    const idA = dialogs[0].getAttribute('aria-labelledby');
    const idB = dialogs[1].getAttribute('aria-labelledby');
    expect(idA).toBeTruthy();
    expect(idB).toBeTruthy();
    expect(idA).not.toBe(idB);
  });

  it('replaces clickable Add On buttons with a confirmed status bar once hero added on or is spectating', async () => {
    state.rows[0].add_on = true;
    const { rerender } = render(
      <TournamentBreakScreen
        {...baseProps}
        phase="counting_down"
        addOnNotice={{ cost: 35, chips: 20000, asset: 'chips' }}
        onAddOn={state.onAddOn}
      />
    );
    await flush();
    expect(screen.queryByRole('button', { name: 'Add On Now' })).toBeNull();
    expect(screen.getByText('Add-On Confirmed (+20,000 Chips)')).toBeTruthy();
    expect(screen.getByLabelText('Players Who Took Add-On')).toHaveTextContent('2');

    // Minimized state also suppresses the redundant Add On CTA while keeping the live tally.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('button', { name: 'Add On' })).toBeNull();

    // Spectator (not seated in active standings) also sees status instead of an actionable CTA.
    rerender(
      <TournamentBreakScreen
        {...baseProps}
        heroUserId="rail-spectator"
        phase="counting_down"
        addOnNotice={{ cost: 35, chips: 20000, asset: 'chips' }}
        onAddOn={state.onAddOn}
      />
    );
    await flush();
    expect(screen.queryByRole('button', { name: 'Add On Now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add On' })).toBeNull();
  });

  it('clears stale share message when transitioning to a different tournament break', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    const { rerender } = render(<TournamentBreakScreen {...baseProps} phase="counting_down" />);
    await flush();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy Tournament Link' }));
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Tournament Link Copied');

    rerender(
      <TournamentBreakScreen {...baseProps} tournamentId="cobalt-break-2" phase="counting_down" />
    );
    await flush();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
