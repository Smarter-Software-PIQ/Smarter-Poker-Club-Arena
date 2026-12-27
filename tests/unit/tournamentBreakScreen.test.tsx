import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TournamentBreakScreen from '../../src/components/table/TournamentBreakScreen';

const clock = vi.hoisted(() => ({ now: 1_000_000, actual: false }));
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: () => {},
}));
vi.mock('../../src/utils/serverClock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/serverClock')>();
  return { ...actual, serverNow: () => (clock.actual ? actual.serverNow() : clock.now) };
});
import { recordServerTime, __resetServerClock } from '../../src/utils/serverClock';
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
const reads = vi.hoisted(() => ({ result: new Promise(() => {}) as Promise<unknown> }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'abortSignal']) query[method] = () => query;
      query.maybeSingle = query.limit = () => reads.result;
      return query;
    },
  },
}));

vi.mock('../../src/services/readTournamentStandings', () => ({
  readTournamentStandings: () => reads.result,
}));
const standings = vi.hoisted(() => ({ listener: null as null | (() => void) }));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: (_id: string, cb: () => void) => {
    standings.listener = cb;
    return () => {};
  },
}));

const props = {
  isVisible: true,
  breakTimeRemaining: 241,
  tournamentName: 'Prime Time Main Event (NLH) - Table 14',
  currentLevel: 24,
  nextLevel: { level: 25, smallBlind: 10000, bigBlind: 20000, ante: 20000 },
  playersRemaining: 8,
  totalPlayers: 8,
  averageStack: 292500,
  prizePool: 5166,
  topPlayers: [{ playerId: '1', playerName: 'FISH', stack: 910719, rank: 1 }],
};

beforeEach(() => {
  vi.useFakeTimers();
  clock.now = 1_000_000;
  clock.actual = false;
  __resetServerClock();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the tournament break card', () => {
  it('carries the current break artwork through minimize, live changes and reopen', () => {
    const view = render(<TournamentBreakScreen {...props} />);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-break-art', 'clock');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const mini = () => screen.getByRole('button', { name: 'Open Break Screen' });
    expect(mini()).toHaveAttribute('data-break-art', 'clock');
    view.rerender(<TournamentBreakScreen {...props} extendedForDailyUpdate />);
    expect(mini()).toHaveAttribute('data-break-art', 'extended');
    view.rerender(
      <TournamentBreakScreen
        {...props}
        extendedForDailyUpdate
        addOnNotice={{ cost: 100, chips: 10000, asset: 'chips' }}
      />
    );
    // A new add-on window opens expanded, even if the last break was minimized.
    expect(screen.getByRole('dialog')).toHaveAttribute('data-break-art', 'addon');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mini()).toHaveAttribute('data-break-art', 'addon');
    fireEvent.click(mini());
    expect(screen.getByRole('dialog')).toHaveAttribute('data-break-art', 'addon');
  });

  it('keeps the phase and next blinds primary while player details open on demand', () => {
    const view = render(<TournamentBreakScreen {...props} phase="last_hand" />);
    const details = document.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByRole('timer')).toBeVisible();
    expect(screen.getByText('Next: Level 25')).toBeVisible();
    expect(screen.getByText('10,000 / 20,000')).toBeVisible();
    expect(screen.getByRole('timer').closest('details')).toBeNull();
    expect(screen.getByRole('region', { name: 'Chip Leaders' })).not.toBeVisible();
    fireEvent.click(screen.getByText('Player Stats & Chip Leaders'));
    expect(details).toHaveAttribute('open');
    expect(screen.getByRole('region', { name: 'Chip Leaders' })).toBeVisible();
    view.rerender(
      <TournamentBreakScreen
        {...props}
        phase="last_hand"
        addOnNotice={{ cost: 1, chips: 3000, asset: 'chips' }}
      />
    );
    expect(screen.getByRole('timer')).toHaveTextContent('Last Hand');
    expect(screen.getByText('Next: Level 25')).toBeVisible();
    expect(screen.getByLabelText('Add-On Details')).toBeVisible();
  });

  it('does not inflate the actual add-on countdown after a delayed clock-frame burst', () => {
    clock.actual = true;
    const origin = Date.now();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - origin);
    recordServerTime(origin);
    vi.advanceTimersByTime(60_001);
    for (let i = 0; i < 6; i++) recordServerTime(Date.now() - 8000);
    render(
      <TournamentBreakScreen
        {...props}
        breakEndsAtMs={Date.now() + 44_000}
        addOnNotice={{ cost: 25, chips: 15000, asset: 'chips' }}
      />
    );
    expect(screen.getByRole('timer')).toHaveTextContent('0:44');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole('timer')).toHaveTextContent('0:43');
  });

  it('shares the canonical tournament link and prevents duplicate share sheets', async () => {
    let finish!: () => void;
    const share = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    vi.stubGlobal('navigator', { share });
    render(<TournamentBreakScreen {...props} tournamentId="share-event" />);
    const button = screen.getByRole('button', { name: 'Share Tournament' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith({
      title: props.tournamentName,
      url: expect.stringMatching(/\/t\/share-event$/),
    });
    await act(async () => finish());
  });

  it('copies a link without Web Share, and reports clipboard failure honestly', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<TournamentBreakScreen {...props} tournamentId="share-event" />);
    // No share sheet: the button is worded for what the tap does (2026-11-15).
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Copy Tournament Link' }))
    );
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/t\/share-event$/));
    expect(screen.getByRole('alert')).toHaveTextContent('Tournament Link Copied');
    writeText.mockRejectedValue(new Error('Denied'));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Copy Tournament Link' }))
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could Not Share Tournament');
  });

  it('treats dismissing the share sheet as cancellation', async () => {
    vi.stubGlobal('navigator', {
      share: vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError')),
    });
    render(<TournamentBreakScreen {...props} tournamentId="share-event" />);
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Share Tournament' }))
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('uses the server clock and removes the expired popup without declaring play resumed', () => {
    render(<TournamentBreakScreen {...props} breakEndsAtMs={clock.now + 241000} />);
    expect(screen.getByRole('timer')).toHaveTextContent('4:01');
    act(() => {
      clock.now += 240000;
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('0:01');
    act(() => {
      clock.now += 5000;
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Play Resumed')).toBeNull();
  });

  it('keeps the waiting state distinct from the timed break', () => {
    // Dan 2026-11-01: "Last Hand" belongs to the add-on window alone; a plain
    // break waits on the field once this table's own hand is done.
    const view = render(<TournamentBreakScreen {...props} phase="last_hand" />);
    expect(screen.getByRole('timer')).toHaveTextContent('Waiting');
    expect(screen.getByRole('status')).toHaveTextContent('Break Starts When Every Table Finishes');
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByRole('timer')).not.toHaveTextContent('0:00');
    view.rerender(
      <TournamentBreakScreen {...props} phase="counting_down" breakTimeRemaining={300} />
    );
    expect(screen.getByRole('timer')).toHaveTextContent('5:00');
  });

  it("shows only the small waiting chip while this table's own hand is live (Dan 2026-11-01)", () => {
    const view = render(<TournamentBreakScreen {...props} phase="last_hand" heroHandLive />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Will Start When All Tables Finish Their Current Hand'
    );
    // The moment this table's hand completes, the full card appears.
    view.rerender(<TournamentBreakScreen {...props} phase="last_hand" heroHandLive={false} />);
    expect(screen.getByRole('dialog')).toBeVisible();
    // And a running countdown always shows the full card: the engine has
    // already parked every table by then.
    view.rerender(
      <TournamentBreakScreen
        {...props}
        phase="counting_down"
        heroHandLive
        breakTimeRemaining={300}
      />
    );
    expect(screen.getByRole('timer')).toHaveTextContent('5:00');
  });

  it('the add-on card carries an Add On button that opens the offer (Dan 2026-11-01)', () => {
    const onAddOn = vi.fn();
    const view = render(
      <TournamentBreakScreen
        {...props}
        phase="last_hand"
        addOnNotice={{ cost: 50, chips: 30000, asset: 'chips' }}
        onAddOn={onAddOn}
      />
    );
    // During the last-hand window the purchase window does not exist yet.
    const waitingBtn = screen.getByRole('button', {
      name: 'Add-On Opens When Every Table Finishes',
    });
    expect(waitingBtn).toBeDisabled();
    expect(screen.getByRole('timer')).toHaveTextContent('Last Hand');
    view.rerender(
      <TournamentBreakScreen
        {...props}
        phase="counting_down"
        breakTimeRemaining={60}
        addOnNotice={{ cost: 50, chips: 30000, asset: 'chips' }}
        onAddOn={onAddOn}
      />
    );
    const btn = screen.getByRole('button', { name: 'Add On Now' });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onAddOn).toHaveBeenCalledTimes(1);
  });

  it('keeps an Add On button under the minimized clock during the add-on period (Dan 2026-11-02)', () => {
    const table = document.createElement('div');
    document.body.append(table);
    const onAddOn = vi.fn();
    const view = render(
      <TournamentBreakScreen
        {...props}
        tableAnchorRef={{ current: table }}
        phase="counting_down"
        breakTimeRemaining={60}
        addOnNotice={{ cost: 50, chips: 30000, asset: 'chips' }}
        onAddOn={onAddOn}
      />
    );
    // Closing the card must never leave the player without a way to add on.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const clock = within(table).getByRole('button', { name: 'Open Break Screen' });
    const addOn = within(table).getByRole('button', { name: 'Add On' });
    expect(addOn.closest('.break-screen__minimized-stack')).toBe(
      clock.closest('.break-screen__minimized-stack')
    );
    fireEvent.click(addOn);
    expect(onAddOn).toHaveBeenCalledTimes(1);
    // A plain break's minimized clock carries no Add On button.
    view.rerender(
      <TournamentBreakScreen
        {...props}
        tableAnchorRef={{ current: table }}
        phase="counting_down"
        onAddOn={onAddOn}
      />
    );
    expect(within(table).queryByRole('button', { name: 'Add On' })).toBeNull();
    view.unmount();
    table.remove();
  });

  it('minimizes through Close, View Table and Escape, and reopens without blocking the table', () => {
    render(<TournamentBreakScreen {...props} />);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Break Screen' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View Table' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Break Screen' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), {
      key: 'Escape',
    });
    expect(screen.getByRole('button', { name: 'Open Break Screen' })).toBeVisible();
  });

  it('waits for the field without inventing a countdown or progress', () => {
    render(<TournamentBreakScreen {...props} phase="last_hand" tablesFinishing={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const card = screen.getByRole('button', { name: 'Open Break Screen' });
    expect(card).toHaveTextContent('Waiting');
    expect(card).toHaveTextContent('1 Table Left');
    expect(card.querySelector('progress')).toBeNull();
  });

  it('keeps each minimized clock inside its owning table and reopens the same screen', () => {
    const table = document.createElement('div');
    const otherTable = document.createElement('div');
    document.body.append(table, otherTable);
    const view = render(<TournamentBreakScreen {...props} tableAnchorRef={{ current: table }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const clockButton = within(table).getByRole('button', { name: 'Open Break Screen' });
    expect(clockButton).toHaveClass('break-screen__minimized--on-table');
    expect(within(otherTable).queryByRole('button')).toBeNull();
    expect(clockButton).toHaveTextContent('4:01');
    expect(clockButton).toHaveClass('break-screen__clock-card');
    expect(clockButton.querySelector('progress')).toHaveAttribute('value', '241');
    fireEvent.click(clockButton);
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(within(table).queryByRole('button')).toBeNull();
    view.unmount();
    table.remove();
    otherTable.remove();
  });

  it('keeps real field figures and hero standings, with exact amounts behind compact values', () => {
    render(
      <TournamentBreakScreen
        {...props}
        myPlayer={{ ...props.topPlayers[0], isCurrentUser: true }}
      />
    );
    expect(screen.getByText('292,500')).toHaveAttribute('title', '292,500');
    expect(screen.getByText('5,166')).toHaveAttribute('title', '5,166');
    fireEvent.click(screen.getByText('Player Stats & Chip Leaders'));
    const leaders = screen.getByRole('region', { name: 'Chip Leaders' });
    expect(within(leaders).getByText('FISH')).toBeVisible();
    expect(within(leaders).getByText('910,719')).toHaveAttribute('title', '910,719');
    expect(screen.getByRole('group', { name: 'Your Status' })).toBeVisible();
  });

  it('does not invent zeros while a tournament read is pending or has failed', async () => {
    reads.result = new Promise(() => {});
    const view = render(
      <TournamentBreakScreen
        isVisible
        breakTimeRemaining={300}
        tournamentName="Event"
        nextLevel={props.nextLevel}
        tournamentId="pending"
      />
    );
    fireEvent.click(screen.getByText('Player Stats & Chip Leaders'));
    expect(screen.getByText('Loading Standings')).toBeVisible();
    expect(screen.getAllByText('...')).toHaveLength(4);
    expect(document.querySelector('.break-screen__blind-value')).toHaveTextContent('...');
    reads.result = Promise.resolve({ data: null, error: { message: 'Unavailable' } });
    await act(async () =>
      view.rerender(
        <TournamentBreakScreen
          isVisible
          breakTimeRemaining={300}
          tournamentName="Event"
          nextLevel={props.nextLevel}
          tournamentId="failed"
        />
      )
    );
    expect(screen.getByText('Standings Unavailable')).toBeVisible();
    expect(screen.getAllByText('N/A')).toHaveLength(4);
    expect(document.querySelector('.break-screen__blind-value')).toHaveTextContent('N/A');
  });

  it('renders a real empty field without fake leader rows and renders nothing when hidden', () => {
    const view = render(<TournamentBreakScreen {...props} topPlayers={[]} />);
    fireEvent.click(screen.getByText('Player Stats & Chip Leaders'));
    expect(screen.getByText('Standings Update During The Break')).toBeVisible();
    view.rerender(<TournamentBreakScreen {...props} isVisible={false} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

it('removes the minimized popup when the break expires', () => {
  render(<TournamentBreakScreen {...props} breakEndsAtMs={clock.now + 1000} />);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('button', { name: 'Open Break Screen' })).toBeVisible();
  act(() => {
    clock.now += 1000;
    vi.advanceTimersByTime(1000);
  });
  expect(screen.queryByRole('button', { name: 'Open Break Screen' })).toBeNull();
});

describe('the closed popup keeps the real-time add-on tally on the table (Dan 2026-11-11)', () => {
  const field = (addOns: number) => ({
    data: Array.from({ length: 5 }, (_, i) => ({
      id: `row-${i}`,
      user_id: `p${i}`,
      username: `Player ${i}`,
      chips: 10000 + i,
      status: 'playing',
      add_on: i < addOns,
    })),
    error: null,
  });

  it('keeps the live tally and server deadline when minimized and reopened', async () => {
    reads.result = Promise.resolve(field(2));
    const table = document.createElement('div');
    document.body.append(table);
    const view = render(
      <TournamentBreakScreen
        {...props}
        tournamentId="addon-event"
        tableAnchorRef={{ current: table }}
        phase="counting_down"
        breakTimeRemaining={42}
        breakEndsAtMs={clock.now + 42000}
        addOnNotice={{ cost: 35, chips: 15000, asset: 'chips' }}
        onAddOn={() => {}}
      />
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    const clockButton = within(table).getByRole('button', { name: 'Open Break Screen' });
    expect(clockButton).toHaveTextContent('Add-On Closes In 0:42');
    expect(clockButton).toHaveTextContent('Add-Ons Taken: 2');
    // The countdown stays live while minimized.
    act(() => {
      clock.now += 1000;
      vi.advanceTimersByTime(1000);
    });
    expect(clockButton).toHaveTextContent('Add-On Closes In 0:41');
    const progress = clockButton.querySelector('progress');
    expect(progress).toHaveAttribute('max', '42');
    expect(progress).toHaveAttribute('value', '41');
    // A committed purchase reaches the closed popup without reopening it.
    reads.result = Promise.resolve(field(3));
    await act(async () => standings.listener!());
    expect(clockButton).toHaveTextContent('Add-Ons Taken: 3');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(clockButton);
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.getByRole('timer')).toHaveTextContent('0:41');
    expect(screen.getByLabelText('Players Who Took Add-On')).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: 'Add On Now' })).toBeEnabled();
    expect(within(table).queryByRole('button', { name: 'Open Break Screen' })).toBeNull();
    view.unmount();
    table.remove();
  });

  it('carries the tally on the last-hand waiting chip as well', async () => {
    reads.result = Promise.resolve(field(1));
    const view = render(
      <TournamentBreakScreen
        {...props}
        tournamentId="addon-event"
        phase="last_hand"
        heroHandLive
        addOnNotice={{ cost: 35, chips: 15000, asset: 'chips' }}
      />
    );
    await act(async () => {});
    const chip = screen.getByRole('status');
    expect(chip).toHaveTextContent('Will Start When All Tables Finish Their Current Hand');
    expect(chip).toHaveTextContent('Add-Ons Taken: 1');
    // A plain break's waiting chip carries no tally.
    view.rerender(<TournamentBreakScreen {...props} phase="last_hand" heroHandLive />);
    expect(screen.getByRole('status')).not.toHaveTextContent('Add-Ons Taken');
    view.unmount();
  });
});
