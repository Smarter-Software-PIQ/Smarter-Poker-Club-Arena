import { supabase } from '../../src/lib/supabase';
import { tournamentService } from '../../src/services/TournamentService';
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type {
  NormalisedBlindLevel,
  TournamentTabProps,
} from '../../src/components/tournament/details/types';

const maintenance = vi.hoisted(() => ({
  health: vi.fn(),
  lobby: new Set<(value: unknown) => void>(),
  status: new Set<(value: string) => void>(),
}));
vi.mock('../../src/services/GameServerAPI', () => ({ getServerStatus: maintenance.health }));
vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: {
    onStatusChange: (callback: (value: string) => void) => {
      maintenance.status.add(callback);
      return () => maintenance.status.delete(callback);
    },
  },
}));
vi.mock('../../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToTournament: () => () => {},
    subscribeToLobby: ({ onMaintenance }: { onMaintenance: (value: unknown) => void }) => {
      maintenance.lobby.add(onMaintenance);
      return () => maintenance.lobby.delete(onMaintenance);
    },
  },
}));
vi.mock('../../src/utils/serverClock', () => ({ serverNow: () => Date.now() }));
beforeEach(() => {
  maintenance.health.mockReset().mockResolvedValue(null);
  maintenance.lobby.clear();
  maintenance.status.clear();
});

vi.mock('../../src/components/tournament/details/useSatellites', () => ({
  useSatellites: () => ({
    cards: [],
    registration: {},
    loading: false,
    error: null,
    retry: vi.fn(),
  }),
}));
// Keep the real level reader: a mocked answer cannot expose projection/alias
// disagreement between the overview, the current-blinds card and stack BBs.
const { busHandlers } = vi.hoisted(() => ({
  busHandlers: new Map<string, (payload: any) => void>(),
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: (name: string, handler: (payload: any) => void) => {
    busHandlers.set(name, handler);
  },
}));
vi.mock('../../src/components/tournament/details/useDownlineIds', () => ({
  useDownlineIds: () => ({ downlineIds: new Set(), carriesDownline: false }),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => ({ info: vi.fn() }) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/MysteryBountyService', () => ({
  activationStatusLine: () => '',
  formatCents: String,
  topBountyCents: () => 0,
}));
vi.mock('../../src/components/tournament/RegistrationApprovalsPanel', () => ({
  default: () => null,
}));
vi.mock('../../src/components/tournament/TournamentDealReview', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/TournamentLobbyCard', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/HandForHandBanner', () => ({
  HandForHandBanner: () => null,
}));

import DetailOverviewTab from '../../src/components/tournament/details/DetailOverviewTab';
import BlindsTab from '../../src/components/tournament/details/BlindsTab';
import RankingTab from '../../src/components/tournament/details/RankingTab';

afterEach(cleanup);
const level = (duration: number, bigBlind = 50, isBreak = false): NormalisedBlindLevel => ({
  level: 1,
  smallBlind: bigBlind / 2,
  bigBlind,
  ante: 0,
  duration,
  isBreak,
});

describe('live tournament tabs share the committed blind amounts', () => {
  const epoch = Date.parse('2026-09-17T18:11:00Z');
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(epoch);
    busHandlers.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function running(snapshot: unknown, index = 369): TournamentTabProps {
    const levels = Array.from({ length: 40 }, (_, i) => ({
      ...level(8, i === 39 ? 4_000_000 : 200),
      level: i + 1,
      ante: i === 39 ? 500_000 : 20,
    }));
    const input = props(10_000, levels);
    return {
      ...input,
      currentUserId: 'hero',
      tournament: Object.freeze({
        ...input.tournament,
        status: 'RUNNING',
        started_at: new Date(epoch - 86_400_000).toISOString(),
        level_started_at: new Date(epoch - 60_000).toISOString(),
        current_level: index,
        blind_level_state: snapshot,
        // Include both spellings with the old schedule values. Current amount
        // normalization must not leave the overview's snake aliases stale.
        blind_structure: levels.map((row) => ({
          ...row,
          duration: row.duration * 60,
          small_blind: row.smallBlind,
          big_blind: row.bigBlind,
        })),
      }) as TournamentTabProps['tournament'],
      entries: [
        {
          id: 'entry',
          user_id: 'hero',
          username: 'Player',
          avatar_url: null,
          status: 'playing',
          chips: 1_050_000,
        },
      ],
    };
  }

  it('keeps a database default flight number off ordinary events and shows recorded linked flights', () => {
    const input = running(undefined, 0);
    const base = {
      ...input.tournament,
      day_number: 1,
      total_days: 1,
      flight_number: 1,
      is_multi_day: false,
    };
    const view = render(<DetailOverviewTab {...input} tournament={base} />);
    const timeline = screen.getByText('Event Timeline').closest('details')!;
    expect(timeline).not.toHaveTextContent('Flight 1');
    view.rerender(
      <DetailOverviewTab
        {...input}
        tournament={{ ...base, parent_tournament_id: '00000000-0000-0000-0000-000000000003' }}
      />
    );
    expect(timeline).toHaveTextContent('Day 1A');
  });

  it('distinguishes scheduled and observed milestones, exposes personal state and routes only by explicit click', () => {
    const event = running({ index: 0, small_blind: 100, big_blind: 200, ante: 0 }, 0);
    const onOpenTab = vi.fn();
    const onOpenEvent = vi.fn();
    const parent = '00000000-0000-0000-0000-000000000002';
    const tournament = { ...event.tournament, parent_tournament_id: parent, flight_number: 2 };
    const { rerender } = render(
      <DetailOverviewTab
        {...event}
        tournament={tournament}
        onOpenTab={onOpenTab}
        onOpenEvent={onOpenEvent}
      />
    );
    const panel = screen.getByText('Event Timeline').closest('details')!;
    act(() => panel.querySelector('summary')!.click());
    expect(panel.textContent).toContain('Actual Start');
    expect(panel.textContent).toContain('Your Stack');
    expect(panel.textContent).toContain('Flight 2');
    expect(onOpenEvent).not.toHaveBeenCalled();
    act(() => within(panel).getByRole('button', { name: 'Parent Tournament' }).click());
    expect(onOpenEvent).toHaveBeenCalledWith(parent);
    act(() => within(panel).getByRole('button', { name: 'Your Ranking' }).click());
    expect(onOpenTab).toHaveBeenCalledWith('ranking');
    rerender(
      <DetailOverviewTab
        {...event}
        tournament={{ ...tournament, status: 'CANCELLED', parent_tournament_id: '../bad' }}
        onOpenEvent={onOpenEvent}
      />
    );
    expect(panel.textContent).not.toContain('Parent Tournament');
    expect(panel.textContent).not.toContain('Your Stack');
    expect(panel.textContent).toContain('Cancelled');
  });

  it('shows a settled winner, separate bounty and results controls without projecting a payout', () => {
    const event = running(null, 0);
    render(
      <DetailOverviewTab
        {...event}
        onOpenTab={vi.fn()}
        tournament={{
          ...event.tournament,
          status: 'COMPLETED',
          ended_at: new Date(epoch).toISOString(),
        }}
        entries={[
          { ...event.entries[0], status: 'winner', position: 1, prize: 45, bounty_winnings: 8 },
        ]}
      />
    );
    expect(screen.getByText('Final Standings')).toBeInTheDocument();
    expect(document.querySelector('.dov-podium__card--p1 img')).not.toBeNull();
    expect(document.querySelector('.dov-podium__card--p1')?.textContent).toContain('Bounties: 8');
    expect(screen.getByText('Event Timeline').closest('details')?.textContent).toContain(
      'Finish Time'
    );
  });

  it('reports current level progress to assistive technology', () => {
    render(
      <DetailOverviewTab {...running({ index: 0, small_blind: 100, big_blind: 200, ante: 0 }, 0)} />
    );
    const meter = screen.getByRole('progressbar', { name: 'Level Progress' });
    expect(meter).toHaveAttribute('aria-valuenow', '13');
    expect(meter).toHaveAttribute('aria-valuetext', '7:00 Remaining');
  });

  it('shows elapsed running time from actual start and ticks during breaks', async () => {
    const input = running({ index: 0, small_blind: 100, big_blind: 200, ante: 0 }, 0);
    render(
      <DetailOverviewTab
        {...input}
        tournament={{
          ...input.tournament,
          started_at: new Date(epoch - 6_800_000).toISOString(),
          on_break: true,
        }}
      />
    );
    const value = () => screen.getByText('Running Time').nextElementSibling?.textContent;
    expect(value()).toBe('1h 53m 20s');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(value()).toBe('1h 53m 21s');
  });

  it('uses the recorded end for completed duration and never invents a missing start', () => {
    const input = running(null, 0);
    const view = render(
      <DetailOverviewTab
        {...input}
        tournament={{
          ...input.tournament,
          status: 'COMPLETED',
          started_at: new Date(epoch - 6_800_000).toISOString(),
          ended_at: new Date(epoch).toISOString(),
        }}
      />
    );
    expect(screen.getByText('Running Time').nextElementSibling).toHaveTextContent('1h 53m 20s');
    view.rerender(
      <DetailOverviewTab {...input} tournament={{ ...input.tournament, started_at: null }} />
    );
    expect(screen.getByText('Running Time').nextElementSibling).toHaveTextContent('Unavailable');
  });

  /* Dan 2026-12-22, on a running add-on event reading "--:--": "the late reg
     ends clock doesn't count down or work". Its closing time is stamped only
     when the add-on window opens, after late registration. */
  it('counts an add-on event down to its close, then says what it is waiting for', async () => {
    const input = running({ index: 0, small_blind: 100, big_blind: 200, ante: 0 }, 0);
    const tournament = {
      ...input.tournament,
      // The column is text; the page hands it through unparsed.
      blind_structure: JSON.stringify(input.tournament!.blind_structure),
      add_on_available: true,
      addon_period_ends_at: null,
      late_reg_levels: 1,
      late_reg_mins: 0,
      started_at: new Date(epoch - 60_000).toISOString(),
    } as unknown as typeof input.tournament;
    const time = () => document.querySelector('.dov-hero__time')?.textContent;
    const view = render(<DetailOverviewTab {...input} tournament={tournament} />);
    // Seven minutes left in the last entry level, plus the add-on minute.
    expect(screen.getByText('Late Reg Ends In')).toBeInTheDocument();
    expect(time()).toBe('8:00');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(time()).toBe('7:59');

    const stamped = {
      ...tournament,
      current_level: 1,
      addon_period_started_at: new Date(epoch).toISOString(),
      addon_period_ends_at: new Date(epoch + 43_000).toISOString(),
    };
    view.rerender(<DetailOverviewTab {...input} tournament={stamped} />);
    expect(screen.getByText('Add-On Ends In')).toBeInTheDocument();
    expect(time()).toBe('0:42');

    // Hands still finishing past the estimate: open, with nothing to count.
    const draining = {
      ...tournament,
      current_level: 1,
      level_started_at: new Date(epoch - 300_000).toISOString(),
    };
    view.rerender(<DetailOverviewTab {...input} tournament={draining} />);
    expect(time()).toBe('Starting');
    expect(document.body.textContent).not.toContain('--:--');
  });

  it('counts down late registration rather than the current blind level', async () => {
    const input = running({ index: 0, small_blind: 100, big_blind: 200, ante: 0 }, 0);
    render(
      <DetailOverviewTab
        {...input}
        tournament={{
          ...input.tournament,
          late_reg_levels: 0,
          rebuy_levels: 0,
          late_reg_mins: 2,
          started_at: new Date(epoch).toISOString(),
        }}
      />
    );
    expect(screen.getByText('Late Reg Ends In')).toBeInTheDocument();
    expect(document.querySelector('.dov-hero__time')?.textContent).toBe('2:00');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(document.querySelector('.dov-hero__time')?.textContent).toBe('1:59');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(119000);
    });
    expect(screen.getByText('Registration Closed')).toBeInTheDocument();
    expect(screen.getByText('Late Reg').closest('.tl-stat')?.textContent).toBe('Late RegClosed');
  });

  it('closes the late-registration tile at the clock bound while levels remain', async () => {
    const input = running({ index: 0, small_blind: 100, big_blind: 200, ante: 0 }, 0);
    render(
      <DetailOverviewTab
        {...input}
        tournament={{
          ...input.tournament,
          late_reg_levels: 12,
          late_reg_mins: 1,
          started_at: new Date(epoch).toISOString(),
        }}
      />
    );
    expect(screen.getByText('Late Reg').closest('.tl-stat')?.textContent).toBe('Late RegLv 12');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.getByText('Late Reg').closest('.tl-stat')?.textContent).toBe('Late RegClosed');
  });

  const views = [
    { name: 'Overview', Component: DetailOverviewTab },
    { name: 'Blinds', Component: BlindsTab },
    { name: 'Ranking', Component: RankingTab },
  ];
  const snapshot = { index: 369, small_blind: 52_500, big_blind: 105_000, ante: 105_000 };

  function expectAmounts(name: string, container: HTMLElement, known: boolean) {
    if (name === 'Overview') {
      const hero = container.querySelector('.dov-hero')!;
      expect(within(hero as HTMLElement).getByText('Registration Closed')).toBeInTheDocument();
      /* 52,500 prints exactly (Dan 2026-11-13): chipsCompact is compactChips (src/utils/format.ts),
         the one compact formatter, which never rounds a figure UP to a number
         the player does not have (#ClubArenaConsole, 2026-09-04). */
      expect(hero.querySelector('.dov-blind__value')?.textContent).toBe(
        known ? '52,500 / 105,000' : '-'
      );
      if (known) expect(within(hero as HTMLElement).getByText('Ante 105,000')).toBeInTheDocument();
      else
        expect(
          within(hero as HTMLElement).getByText('Current Blinds Unavailable')
        ).toBeInTheDocument();
    } else if (name === 'Blinds') {
      const card = screen.getByRole('heading', { name: 'Current Level' }).closest('section')!;
      expect(within(card).getByText('Level 370')).toBeInTheDocument();
      if (known) {
        expect(card.querySelectorAll('.blinds-tab__blind-value')[0]?.textContent).toBe('52,500');
        expect(card.querySelectorAll('.blinds-tab__blind-value')[1]?.textContent).toBe('105,000');
        expect(card.querySelectorAll('.blinds-tab__blind-value')[2]?.textContent).toBe('105,000');
      } else expect(within(card).getByText('Current Blinds Unavailable')).toBeInTheDocument();
      expect(card.textContent).not.toContain('4,000,000');
      expect(within(card).getByText('7:00')).toBeInTheDocument();
    } else {
      expect(
        screen.getByText('Big Blinds').parentElement?.querySelector('.tl-num')?.textContent
      ).toBe(known ? '10' : '-');
      expect(screen.queryByText('0 BB')).toBeNull();
      if (known) expect(screen.getAllByText('10 BB').length).toBeGreaterThan(0);
    }
  }

  for (const { name, Component } of views) {
    it(`${name} displays the matching committed overflow instead of the final schedule row`, () => {
      const input = running(snapshot);
      const original = JSON.stringify(input);
      const rendered = render(
        <MemoryRouter>
          <Component {...input} />
        </MemoryRouter>
      );
      expectAmounts(name, rendered.container, true);
      expect(JSON.stringify(input)).toBe(original);
    });

    it.each([undefined, { ...snapshot, index: 368 }])(
      `${name} does not label a missing or stale overflow snapshot as current`,
      (state) => {
        const rendered = render(
          <MemoryRouter>
            <Component {...running(state)} />
          </MemoryRouter>
        );
        expectAmounts(name, rendered.container, false);
      }
    );
  }

  const flush = async () =>
    act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  const emitMaintenance = (phase: string, extra = {}) =>
    act(() => {
      for (const listener of maintenance.lobby)
        listener({
          active: phase !== 'idle',
          phase,
          break_id: epoch - 60_000,
          timestamp: Date.now(),
          ...extra,
        });
    });
  const blindClock = () => screen.getByText('Blinds Up').closest('.tl-stat')!;

  it('keeps a recorded pause held across expiry and flag clear until its credited anchor arrives', async () => {
    const initial = running(snapshot);
    const paused: TournamentTabProps = {
      ...initial,
      tournament: {
        ...initial.tournament,
        on_break: true,
        break_started_at: new Date(epoch).toISOString(),
        break_ends_at: new Date(epoch + 60_000).toISOString(),
      },
    };
    const rendered = render(<DetailOverviewTab {...paused} />);
    await flush();
    expect(screen.getByText('Expected Resume In')).toBeInTheDocument();
    expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('1:00');
    expect(blindClock().textContent).toContain('Paused');
    expect(rendered.container.querySelector('.dov-hero__meter')).toBeNull();
    expect(rendered.container.querySelector('.dov-blind__value')?.textContent).toBe(
      '52,500 / 105,000'
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(screen.getByText('Waiting For Resume')).toBeInTheDocument();
    expect(screen.queryByText('Registration Closed')).toBeNull();
    const clearOnly = {
      ...paused,
      tournament: { ...paused.tournament, on_break: false, break_ends_at: null },
    };
    rendered.rerender(<DetailOverviewTab {...clearOnly} />);
    expect(screen.getByText('Waiting For Resume')).toBeInTheDocument();
    expect(blindClock().textContent).toContain('Paused');
    rendered.rerender(
      <DetailOverviewTab
        {...clearOnly}
        tournament={{
          ...clearOnly.tournament,
          level_started_at: new Date(epoch + 30_000).toISOString(),
        }}
      />
    );
    expect(screen.getByText('Registration Closed')).toBeInTheDocument();
    expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('-');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('-');
  });

  it.each([null, 'not-a-time', new Date(epoch - 1000).toISOString()])(
    'does not release an event pause with an unknown or expired deadline: %s',
    async (deadline) => {
      const initial = running(snapshot);
      render(
        <DetailOverviewTab
          {...initial}
          tournament={{
            ...initial.tournament,
            on_break: true,
            break_started_at: new Date(epoch).toISOString(),
            break_ends_at: deadline,
          }}
        />
      );
      await flush();
      expect(screen.getByText('Waiting For Resume')).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(blindClock().textContent).toContain('Paused');
      expect(screen.queryByText('Registration Closed')).toBeNull();
    }
  );

  it('renders real maintenance hook phases without letting global release reopen an event pause', async () => {
    const initial = running(snapshot);
    const paused = {
      ...initial,
      tournament: {
        ...initial.tournament,
        on_break: true,
        break_started_at: new Date(epoch).toISOString(),
        break_ends_at: null,
      },
    };
    const rendered = render(<DetailOverviewTab {...paused} />);
    await flush();
    emitMaintenance('last_hand');
    expect(screen.getByText('Last Hand In Play')).toBeInTheDocument();
    emitMaintenance('counting_down', { break_ends_at: epoch + 1000 });
    expect(screen.getByText('Expected Resume In')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001);
    });
    expect(screen.getByText('Finalizing Maintenance')).toBeInTheDocument();
    expect(maintenance.health).toHaveBeenCalledTimes(2);
    emitMaintenance('resuming');
    expect(screen.getByText('Resuming Tables')).toBeInTheDocument();
    maintenance.health.mockResolvedValue({
      maintenance: {
        presentation: {
          active: false,
          phase: 'idle',
          break_id: epoch - 60_000,
          timestamp: Date.now(),
        },
      },
    });
    act(() => {
      for (const listener of maintenance.status) listener('connected');
    });
    await flush();
    expect(screen.getByText('Waiting For Resume')).toBeInTheDocument();
    expect(blindClock().textContent).toContain('Paused');
    expect(rendered.container.querySelector('.dov-blind__value')?.textContent).toBe(
      '52,500 / 105,000'
    );
  });

  it.each([null, 'invalid-anchor'])(
    'accepts the first committed resumed clock after an unknown paused anchor: %s',
    async (anchor) => {
      const input = running(snapshot);
      const paused = {
        ...input,
        tournament: { ...input.tournament, on_break: true, level_started_at: anchor },
      };
      const rendered = render(<DetailOverviewTab {...paused} />);
      await flush();
      expect(blindClock().textContent).toContain('Paused');
      const clearOnly = { ...paused, tournament: { ...paused.tournament, on_break: false } };
      rendered.rerender(<DetailOverviewTab {...clearOnly} />);
      expect(blindClock().textContent).toContain('Paused');
      rendered.rerender(
        <DetailOverviewTab
          {...clearOnly}
          tournament={{
            ...clearOnly.tournament,
            level_started_at: new Date(epoch - 60_000).toISOString(),
          }}
        />
      );
      expect(screen.getByText('Registration Closed')).toBeInTheDocument();
      expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('-');
      expect(rendered.container.querySelector('.dov-blind__value')?.textContent).toBe(
        '52,500 / 105,000'
      );
    }
  );

  it('does not carry a held clock into another tournament or completed results', async () => {
    const input = running(snapshot);
    const paused = { ...input, tournament: { ...input.tournament, on_break: true } };
    const rendered = render(<DetailOverviewTab {...paused} />);
    await flush();
    expect(blindClock().textContent).toContain('Paused');
    rendered.rerender(
      <DetailOverviewTab
        {...input}
        tournament={{ ...input.tournament, id: 'another-event', on_break: false }}
      />
    );
    expect(screen.getByText('Registration Closed')).toBeInTheDocument();
    expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('-');
    rendered.rerender(<DetailOverviewTab {...paused} />);
    expect(blindClock().textContent).toContain('Paused');
    rendered.rerender(
      <DetailOverviewTab {...paused} tournament={{ ...paused.tournament, status: 'COMPLETED' }} />
    );
    expect(screen.queryByText('Waiting For Resume')).toBeNull();
    expect(screen.queryByText('Level 370 Clock Paused')).toBeNull();
    /* 2026-10-04: a finished event prints what happened (Entries, Prize Pool,
       Places Paid) and no live tile, so there is no Blinds Up tile left to
       read "-" from. The guarantee is stronger than it was: a held clock
       cannot be carried into results that have no clock at all. */
    expect(screen.queryByText('Blinds Up')).toBeNull();
    expect(screen.queryByText('Paused')).toBeNull();
  });

  it('announces the global last hand without freezing a tournament that has not paused', async () => {
    const rendered = render(<DetailOverviewTab {...running(snapshot)} />);
    await flush();
    emitMaintenance('last_hand');
    expect(
      screen.getByText('Maintenance Break Starting. Tables Are Finishing Their Current Hand.')
    ).toBeInTheDocument();
    expect(screen.getByText('Registration Closed')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(rendered.container.querySelector('.dov-hero__time')?.textContent).toBe('-');
  });

  it('refreshes ranking BBs when a receipt changes without a level-index change', () => {
    const input = running(snapshot);
    const rendered = render(
      <MemoryRouter>
        <RankingTab {...input} />
      </MemoryRouter>
    );
    expectAmounts('Ranking', rendered.container, true);
    rendered.rerender(
      <MemoryRouter>
        <RankingTab {...running({ ...snapshot, big_blind: 210_000 })} />
      </MemoryRouter>
    );
    expect(
      screen.getByText('Big Blinds').parentElement?.querySelector('.tl-num')?.textContent
    ).toBe('5');
  });

  it.each([
    { state: undefined, sb: '100', bb: '200', ante: '20', stackBb: '5,250' },
    {
      state: { index: 0, small_blind: 50, big_blind: 100, ante: 0 },
      sb: '50',
      bb: '100',
      ante: '0',
      stackBb: '10,500',
    },
  ])(
    'preserves legacy in-ladder amounts and honors a matching receipt with zero ante',
    ({ state, sb, bb, ante, stackBb }) => {
      const input = running(state, 0);
      const overview = render(<DetailOverviewTab {...input} />);
      expect(overview.container.querySelector('.dov-blind__value')?.textContent).toBe(
        `${sb} / ${bb}`
      );
      expect(overview.container.querySelector('.dov-blind__ante')?.textContent).toBe(
        ante === '0' ? 'No Ante' : `Ante ${ante}`
      );
      overview.unmount();

      const blinds = render(<BlindsTab {...input} />);
      const card = screen.getByRole('heading', { name: 'Current Level' }).closest('section')!;
      expect(
        [...card.querySelectorAll('.blinds-tab__blind-value')].map((node) => node.textContent)
      ).toEqual([sb, bb, ante]);
      expect(within(card).getByText('Level 1')).toBeInTheDocument();
      blinds.unmount();

      render(
        <MemoryRouter>
          <RankingTab {...input} />
        </MemoryRouter>
      );
      expect(
        screen.getByText('Big Blinds').parentElement?.querySelector('.tl-num')?.textContent
      ).toBe(stackBb);
    }
  );

  it.each(
    ['PAUSED', 'LATE_REG', 'COMPLETED'].flatMap((status) =>
      ['receipt', 'legacy'].map((amountSource) => ({ status, amountSource }))
    )
  )(
    'preserves $status current amounts from $amountSource independently of the running clock',
    ({ status, amountSource }) => {
      const input = running(
        amountSource === 'receipt'
          ? { index: 5, small_blind: 250, big_blind: 500, ante: 0 }
          : undefined,
        5
      );
      const levels = input.blindLevels.map((row, index) =>
        index === 5 ? { ...row, smallBlind: 500, bigBlind: 1_000, ante: 100 } : row
      );
      const atCurrentLevel: TournamentTabProps = {
        ...input,
        blindLevels: levels,
        tournament: {
          ...input.tournament,
          status,
          blind_structure: levels.map((row) => ({ ...row, duration: row.duration * 60 })),
        } as TournamentTabProps['tournament'],
      };
      const blinds = render(<BlindsTab {...atCurrentLevel} />);
      const card = screen.getByRole('heading', { name: 'Current Level' }).closest('section')!;
      expect(within(card).getByText('Level 6')).toBeInTheDocument();
      expect(
        [...card.querySelectorAll('.blinds-tab__blind-value')].map((node) => node.textContent)
      ).toEqual(amountSource === 'receipt' ? ['250', '500', '0'] : ['500', '1,000', '100']);
      if (status === 'PAUSED') expect(card.querySelector('.tl-clock--paused')).not.toBeNull();
      if (status === 'COMPLETED') expect(within(card).getByText('Complete')).toBeInTheDocument();
      blinds.unmount();
      render(
        <MemoryRouter>
          <RankingTab {...atCurrentLevel} />
        </MemoryRouter>
      );
      expect(
        screen.getByText('Big Blinds').parentElement?.querySelector('.tl-num')?.textContent
      ).toBe(amountSource === 'receipt' ? '2,100' : '1,050');
    }
  );

  it('does not relabel a prior receipt when a level-only bus event precedes the row', () => {
    const rendered = render(<BlindsTab {...running(snapshot)} />);
    act(() =>
      busHandlers.get('BLIND_LEVEL_CHANGE')?.({ tournamentId: 'structure-event', level: 371 })
    );
    const card = screen.getByRole('heading', { name: 'Current Level' }).closest('section')!;
    expect(within(card).getByText('Level 371')).toBeInTheDocument();
    expect(within(card).getByText('Current Blinds Unavailable')).toBeInTheDocument();
    rendered.rerender(<BlindsTab {...running({ ...snapshot, index: 370 }, 370)} />);
    expect(within(card).getByText('52,500')).toBeInTheDocument();
    expect(within(card).queryByText('Current Blinds Unavailable')).toBeNull();
  });

  it('preserves table-backed ranking BBs when no ladder or receipt exists', () => {
    const input = running(undefined, 0);
    const withoutLadder: TournamentTabProps = {
      ...input,
      tournament: { ...input.tournament, blind_structure: [] },
      blindLevels: [],
      tables: [
        {
          id: 'table',
          name: 'Table 1',
          status: 'running',
          max_players: 9,
          current_players: 1,
          small_blind: 250,
          big_blind: 500,
        },
      ],
    };
    const rendered = render(
      <MemoryRouter>
        <RankingTab {...withoutLadder} />
      </MemoryRouter>
    );
    expect(
      screen.getByText('Big Blinds').parentElement?.querySelector('.tl-num')?.textContent
    ).toBe('2,100');
    rendered.rerender(
      <MemoryRouter>
        <RankingTab {...withoutLadder} tables={[]} />
      </MemoryRouter>
    );
    expect(
      screen.getByText('Big Blinds').parentElement?.querySelector('.tl-num')?.textContent
    ).toBe('-');
  });
});
function props(startingChips: number, blindLevels: NormalisedBlindLevel[]): TournamentTabProps {
  return {
    tournament: Object.freeze({
      id: 'structure-event',
      name: 'Structure Event',
      status: 'ANNOUNCED',
      game_type: 'nlh',
      table_size: 9,
      starting_chips: startingChips,
      current_players: 0,
      blind_structure: blindLevels.map((b) => ({ ...b, duration: b.duration * 60 })),
    }) as unknown as TournamentTabProps['tournament'],
    entries: [],
    tables: [],
    blindLevels,
    isRegistered: false,
  };
}
const value = (label: string) =>
  screen.getByText(label, { selector: 'dt' }).parentElement!.querySelector('dd')!.textContent;

describe('recorded satellite qualifier ranking', () => {
  it('preserves equal survivor outcomes in the real ranking and hero card', () => {
    const input = props(1000, [level(10)]);
    input.tournament = {
      ...input.tournament,
      status: 'COMPLETED',
      format_contract: 'mtt-v2',
      satellite_target_id: 'a1000000-0000-4000-8000-000000000001',
    };
    input.currentUserId = 'hero';
    input.entries = [
      {
        id: 'hero-entry',
        user_id: 'hero',
        username: 'First Qualifier',
        avatar_url: null,
        status: 'winner',
        chips: 3000,
      },
      {
        id: 'other-entry',
        user_id: 'other',
        username: 'Other Qualifier',
        avatar_url: null,
        status: 'winner',
        chips: 1000,
      },
      {
        id: 'bubble-entry',
        user_id: 'bubble',
        username: 'Bubble Player',
        avatar_url: null,
        status: 'eliminated',
        chips: 0,
        position: 3,
      },
    ];
    const { container } = render(
      <MemoryRouter>
        <RankingTab {...input} />
      </MemoryRouter>
    );
    expect(container.querySelector('.rk-hero__label')?.textContent).toBe('Your Result');
    expect(container.querySelector('.rk-hero__rank')?.textContent).toBe('Qualified');
    expect(container.querySelector('.rk-hero')?.textContent).not.toContain('You Lead');
    const rows = Array.from(container.querySelectorAll('.rk-item'));
    expect(rows).toHaveLength(3);
    for (const row of rows.slice(0, 2)) {
      expect(row.querySelector('.rk-rank')?.textContent).toBe('-');
      expect(row.querySelector('.rk-sub')?.textContent).toBe('Qualified');
      expect(row.querySelector('button')).toBeNull();
    }
    expect(rows[2].querySelector('.rk-rank')?.textContent).toBe('3');
    expect(rows[2].querySelector('.rk-sub')?.textContent).toBe('Busted 3rd');
    expect(screen.queryByText('The Field Is In The Money')).toBeNull();
  });
});

describe('Overview displays engine structure facts without changing tournament rules', () => {
  it.each([
    { minutes: 2, bb: 100, stack: 5000, speed: 'Hyper Turbo', depth: '50 BB' },
    { minutes: 15, bb: 50, stack: 1000, speed: 'Slow', depth: '20 BB' },
    { minutes: 10, bb: 50, stack: 30000, speed: 'Regular', depth: '600 BB' },
    { minutes: 3, bb: 20, stack: 1000, speed: 'Turbo', depth: '50 BB' },
  ])('shows $speed and $depth independently', ({ minutes, bb, stack, speed, depth }) => {
    const input = props(stack, [level(minutes, bb)]);
    const original = JSON.stringify(input);
    render(<DetailOverviewTab {...input} />);
    expect(value('Structure')).toBe(speed);
    expect(value('Starting Stack')).toContain(depth);
    expect(value('Levels')).toBe(`${minutes} Min`);
    expect(screen.queryByText('Deep Stack')).toBeNull();
    expect(JSON.stringify(input)).toBe(original);
  });

  it('skips leading breaks and displays the full taper with its opening clock', () => {
    render(<DetailOverviewTab {...props(10000, [level(5, 0, true), level(10), level(5, 100)])} />);
    expect(value('Structure')).toBe('Regular');
    expect(value('Starting Stack')).toBe('10,000 · 200 BB');
    expect(value('Levels')).toBe('10 Min Opening · 5-10 Min Range');
  });

  it('keeps unknown opening clock and depth unconfirmed', () => {
    render(<DetailOverviewTab {...props(1000, [level(0, 0), level(10, 100)])} />);
    expect(value('Structure')).toBe('Unconfirmed');
    expect(value('Levels')).toBe('Unconfirmed');
    expect(value('Starting Stack')).toBe('1,000');
  });

  it('does not advertise a fixed clock when a later level lacks duration', () => {
    render(<DetailOverviewTab {...props(10000, [level(10), level(0, 100)])} />);
    expect(value('Levels')).toBe('10 Min Opening');
  });

  it('updates facts directly with new server-provided configuration', () => {
    const first = props(1000, [level(15)]);
    const next = props(30000, [level(2, 100)]);
    const originals = [JSON.stringify(first), JSON.stringify(next)];
    const rendered = render(<DetailOverviewTab {...first} />);
    expect(value('Structure')).toBe('Slow');
    rendered.rerender(<DetailOverviewTab {...next} />);
    expect(value('Structure')).toBe('Hyper Turbo');
    expect(value('Starting Stack')).toBe('30,000 · 300 BB');
    expect([JSON.stringify(first), JSON.stringify(next)]).toEqual(originals);
  });
});

describe('Details exposes registration and add-on terms', () => {
  it('renders Yes, cost, stack and timing, then removes enabled-only facts on a new row', () => {
    const input = props(25000, [level(8)]);
    input.tournament = {
      ...input.tournament,
      late_reg_levels: 9,
      late_reg_mins: 72,
      add_on_available: true,
      addon_cost: 30,
      addon_chips: 50000,
      addon_break_minutes: 1,
    };
    const view = render(<DetailOverviewTab {...input} />);
    expect(value('Late Registration Closes')).toContain(
      'Through The End Of The 60-Second Add-On Period'
    );
    expect(value('Add-On')).toBe('Yes');
    expect(value('Add-On Cost')).toBe('30 Chips');
    expect(value('Add-On Stack')).toBe('50,000 Chips');
    expect(value('Add-On When')).toContain('1 Min Break');
    expect(screen.getByText('Add-On When').parentElement?.className).toContain(
      'dov-info__item--wide'
    );
    view.rerender(
      <DetailOverviewTab {...input} tournament={{ ...input.tournament, add_on_available: false }} />
    );
    expect(value('Add-On')).toBe('No');
    expect(screen.queryByText('Add-On Cost')).toBeNull();
    expect(screen.queryByText('Add-On When')).toBeNull();
  });
});

describe('scheduled MTT showcase', () => {
  afterEach(cleanup);
  it('shows the actual next break and one copy of the clock stats while registering', () => {
    const input = props(15000, [level(10), level(5, 0, true)]);
    const { container } = render(
      <MemoryRouter>
        <DetailOverviewTab
          {...input}
          tournament={{
            ...input.tournament,
            status: 'REGISTERING',
            start_time: new Date(Date.now() + 3600000).toISOString(),
          }}
        />
      </MemoryRouter>
    );
    const countdown = screen.getByRole('region', { name: 'Tournament Starts In' });
    expect(within(countdown).getByText('Next').querySelector('strong')).toHaveTextContent('Break');
    expect(within(countdown).getByText('Starting Stack').nextElementSibling).toHaveTextContent(
      '15,000'
    );
    for (const label of ['Tables', 'Level', 'Late Reg']) {
      expect(within(countdown).getAllByText(label)).toHaveLength(1);
      expect(
        within(container.querySelector<HTMLElement>('.dov-stats')!).queryByText(label)
      ).toBeNull();
    }
  });
});

describe('event timeline and recorded MTT results', () => {
  const event = () => {
    const input = props(1500, [level(8), level(9, 0, true)]);
    return {
      ...input,
      currentUserId: 'winner',
      tournament: {
        ...input.tournament,
        format_contract: 'mtt-v2',
        tournament_type: 'MTT',
        status: 'COMPLETED',
        prize_pool: 245.5,
        prize_pool_finalized: true,
        started_at: '2026-12-16T18:00:00Z',
        ended_at: '2026-12-16T19:43:12Z',
        payout_structure: [{ place: 1, percentage: 100 }],
      },
      entries: [
        {
          id: 'x',
          user_id: 'winner',
          username: 'Winning Player',
          avatar_url: null,
          status: 'winner',
          position: 1,
          bounty_winnings: 4.25,
        },
        {
          id: 'y',
          user_id: 'other',
          username: 'Runner Up',
          avatar_url: null,
          status: 'eliminated',
          position: 2,
          prize: 11.75,
          eliminated_at: '2026-12-16T19:41:00Z',
        },
        {
          id: 'z',
          user_id: 'prior',
          username: 'Before Merge',
          avatar_url: null,
          status: 'eliminated',
          position: 3,
          eliminated_at: '2026-12-16T18:03:00Z',
        },
      ],
    } as TournamentTabProps;
  };
  it('does not substitute an unpaid ladder estimate for a missing winner payout', () => {
    const input = event();
    const view = render(<DetailOverviewTab {...input} />);
    const winner = view.container.querySelector('.dov-podium__card--p1')!;
    expect(winner).toHaveTextContent('Champion');
    expect(winner.querySelector('.dov-podium__prize')).toHaveTextContent('Unconfirmed');
    expect(winner).toHaveTextContent('4.25 Chips');
    expect(screen.getByText('Event Timeline').closest('details')).toHaveTextContent('1h 43m 12s');
    expect(screen.queryByText('Final Table Results')).toBeNull();
  });
  it('shows the real hourly break rule instead of structure rows and does not infer a final table by count', () => {
    const input = event();
    const tournament = {
      ...input.tournament,
      status: 'REGISTERING',
      started_at: undefined,
      ended_at: undefined,
      prize_pool_finalized: false,
      late_reg_levels: 3,
      start_time: '2034-12-16T18:00:00Z',
    };
    const view = render(<DetailOverviewTab {...input} tournament={tournament} entries={[]} />);
    const panel = screen.getByText('Event Timeline').closest('details')!;
    expect(panel).toHaveTextContent('Registration Opens');
    expect(panel).toHaveTextContent('Hourly At :55');
    expect(panel).not.toHaveTextContent('Next Planned Break');
    expect(panel).toHaveTextContent('End Of Level 3');
    view.rerender(
      <DetailOverviewTab
        {...input}
        isRegistered
        entries={[{ ...input.entries[0], status: 'eliminated' }]}
        tournament={{ ...tournament, status: 'RUNNING', synchronized_breaks: false }}
      />
    );
    expect(screen.queryByText('You Are In')).toBeNull();
    expect(panel).not.toHaveTextContent('Hourly At :55');
    expect(panel).not.toHaveTextContent('Final Table Reached');
  });
  it('shows recorded finished awards in ranking without obsolete live stack comparisons', () => {
    const input = event();
    input.entries[0].prize = 23.75;
    const { container } = render(
      <MemoryRouter>
        <RankingTab {...input} />
      </MemoryRouter>
    );
    const hero = container.querySelector('.rk-hero')!;
    expect(hero).toHaveTextContent('Your Result');
    expect(hero).toHaveTextContent('23.75 Chips');
    expect(hero).toHaveTextContent('4.25 Chips');
    expect(hero).not.toHaveTextContent('Big Blinds');
    expect(container.querySelector('.rk-row.tl-row--hero')).toHaveTextContent('23.75');
  });

  it('projects the durable final-table flag for the requested event', async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { id: 'structure-event', final_table_triggered: true },
        error: null,
      }),
    };
    const read = vi.spyOn(supabase, 'from').mockReturnValue(query as never);
    try {
      await expect(tournamentService.getTournament('structure-event')).resolves.toMatchObject({
        final_table_triggered: true,
      });
      expect(query.select).toHaveBeenCalledWith(expect.stringContaining('final_table_triggered'));
      expect(query.eq).toHaveBeenCalledWith('id', 'structure-event');
    } finally {
      read.mockRestore();
    }
  });
  it.each([
    ['structure-event', '2026-12-16T19:30:00Z', true],
    ['structure-event', '2026-12-17T00:00:00Z', false],
    ['other-event', '2026-12-16T19:30:00Z', false],
  ])(
    'reads only the scoped final-table transition after opening results (%s %s)',
    async (id, stamp, valid) => {
      const input = event();
      input.tournament.final_table_triggered = true;
      const query = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        abortSignal: vi.fn().mockReturnThis(),
        maybeSingle: vi
          .fn()
          .mockResolvedValue({ data: { tournament_id: id, reached_at: stamp }, error: null }),
      };
      const read = vi.spyOn(supabase, 'from').mockReturnValue(query as never);
      try {
        render(<DetailOverviewTab {...input} />);
        expect(read).not.toHaveBeenCalledWith('tournament_final_table_events');
        const summary = screen.getByText('Final Table Results');
        act(() => summary.click());
        const list = summary.closest('details')!;
        await within(list).findByText(valid ? 'Runner Up' : /Final Table Time Unavailable/);
        expect(query.eq).toHaveBeenCalledWith('tournament_id', input.tournament.id);
        expect(list.textContent).not.toContain('Before Merge');
        expect(list.textContent).not.toContain('user_id');
        if (valid) {
          expect(list.textContent).toContain('Winning Player');
          expect(list.textContent).toContain('11.75 Chips');
        } else expect(list.textContent).not.toContain('Winning Player');
      } finally {
        read.mockRestore();
      }
    }
  );
});
