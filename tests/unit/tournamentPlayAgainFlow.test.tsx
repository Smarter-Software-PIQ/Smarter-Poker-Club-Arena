import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import TournamentRankingHost from '../../src/components/tournament/TournamentRankingHost';
import {
  clearSessionSummary,
  publishSessionSummary,
} from '../../src/services/pendingSessionSummary';

import { resetResultCardReceipts } from '../../src/services/resultCardReceipts';

const mocks = vi.hoisted(() => ({
  directory: vi.fn(),
  query: vi.fn(),
  resolve: vi.fn(),
  filters: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: 'hero' }) }));
vi.mock('../../src/services/TableService', () => ({
  tableService: { resolveTournamentLiveTable: mocks.resolve },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => {
      mocks.rpc(...args);
      return Promise.resolve({ data: null, error: null });
    },
    from: (name: string) => {
      mocks.directory(name);
      const query: any = {
        select: () => query,
        order: () => query,
        limit: () => query,
        eq: (...args: unknown[]) => {
          mocks.filters(...args);
          return query;
        },
        neq: () => query,
        is: () => query,
        or: () => query,
        maybeSingle: () =>
          name === 'ca_listed_profiles'
            ? Promise.resolve({ data: null, error: null })
            : mocks.query('origin'),
        // Invite Back asks who was in the game; it never looks for another seat.
        then: (resolve: any, reject: any) =>
          (name === 'tournament_players'
            ? Promise.resolve({ data: [], error: null })
            : mocks.query('siblings')
          ).then(resolve, reject),
      };
      return query;
    },
  },
}));
function Location() {
  return (
    <output data-testid="location">
      {useLocation().pathname}
      {useLocation().search}
    </output>
  );
}
const ORIGIN = {
  id: 'finished-tournament',
  status: 'COMPLETED',
  format_contract: 'sng-v1',
  club_id: 'home',
  union_id: null,
  buy_in_amount: 100,
  game_type: 'plo4',
  max_players: 2,
};
const open = (id: string, over: Record<string, unknown> = {}) => ({
  ...ORIGIN,
  status: 'REGISTERING',
  current_players: 1,
  id,
  ...over,
});
function games(origin: Record<string, unknown>, siblings: unknown[]) {
  mocks.query.mockImplementation(async (kind) => ({
    data: kind === 'origin' ? origin : siblings,
    error: null,
  }));
}
const steps = () =>
  mocks.rpc.mock.calls.filter((c) => c[0] === 'ca_result_card_step').map((c) => c[1].p_step);
let generation = 0;
async function showCard(formatKind: 'mtt' | 'spin' | 'sng' = 'sng') {
  render(
    <MemoryRouter initialEntries={['/clubs/home']}>
      <TournamentRankingHost />
      <Location />
    </MemoryRouter>
  );
  await act(async () =>
    publishSessionSummary({
      resultOnly: true,
      duration: 0,
      handsPlayed: 0,
      handsWon: 0,
      totalRebuys: 0,
      profitLoss: 0,
      biggestPot: 0,
      peakStack: 0,
      tournament: {
        userId: 'hero',
        tournamentId: 'finished-tournament',
        finishSequence: String(++generation),
        isSpin: formatKind === 'spin',
        formatKind,
        finishPlace: 3,
        entrants: 3,
        prize: 0,
        bountyWinnings: 0,
        knockouts: 0,
        rebuys: 0,
        addOns: 0,
      },
    })
  );
  await screen.findByRole('dialog', { name: /tournament ranking/i });
}
beforeAll(async () => {
  await import('../../src/components/tournament/TournamentRankingCard');
  await import('../../src/utils/tournamentPresentation');
});
beforeEach(() => {
  resetResultCardReceipts();
  games(ORIGIN, [open('next-sng')]);
  mocks.resolve.mockResolvedValue('next-table');
});
afterEach(() => {
  act(() => {
    for (let i = 0; i < 6; i++) clearSessionSummary();
  });
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe('format-specific session report actions', () => {
  it('keeps an unlisted identity off the result and its share image', async () => {
    const painter = await import('../../src/components/tournament/rankingShareImage');
    const paint = vi.spyOn(painter, 'paintRankingShareImage').mockResolvedValue(new Blob());
    try {
      await showCard('mtt');
      expect(mocks.directory).toHaveBeenCalledWith('ca_listed_profiles');
      expect(mocks.directory).not.toHaveBeenCalledWith('profiles');
      expect(document.querySelector('.trc2__player')).toBeNull();
      await waitFor(() => expect(paint).toHaveBeenCalled());
      for (const [input] of paint.mock.calls) expect(input.username).toBeNull();
    } finally {
      paint.mockRestore();
    }
  });
  it('returns an MTT finisher to the game lobby without looking for a new seat', async () => {
    await showCard('mtt');
    expect(screen.queryByText('Would You Like To Play Again?')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /game lobby/i }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(steps()).toEqual([]);
  });
  it('asks a busted Spin player and seats them at the next Spin (Dan 2026-12-30)', async () => {
    games({ ...ORIGIN, format_contract: 'spin-v1', max_players: 3 }, [
      open('next-spin', { format_contract: 'spin-v1', max_players: 3 }),
    ]);
    await showCard('spin');
    expect(screen.getByText('Would You Like To Play Again?')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/table/next-table')
    );
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith('next-spin');
  });
  it('a Spin with nothing open lands on the open Spins', async () => {
    games({ ...ORIGIN, format_contract: 'spin-v1', max_players: 3 }, []);
    await showCard('spin');
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tournaments?type=spin')
    );
  });
  it('opens the closest game in the same club at the same buy-in when the same one is not open', async () => {
    games(ORIGIN, [
      open('dearer', { buy_in_amount: 200 }),
      open('elsewhere', { club_id: 'stranger' }),
      open('full', { game_type: 'nlh', current_players: 2 }),
      open('closest', { game_type: 'nlh' }),
    ]);
    await showCard();
    fireEvent.click(screen.getByRole('button', { name: 'Play Again' }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/table/next-table')
    );
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith('closest');
  });
  it('counts the card, the tap and the close once each', async () => {
    await showCard();
    await waitFor(() => expect(steps()).toEqual(['shown']));
    fireEvent.click(screen.getByRole('button', { name: 'No Thanks' }));
    await waitFor(() => expect(steps()).toEqual(['shown', 'dismissed']));
  });
  it('asks before replay and lets a losing player decline without looking for another seat', async () => {
    await showCard();
    expect(screen.getByText('Would You Like To Play Again?')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Play Again' })).toBeVisible();
    expect(mocks.query).not.toHaveBeenCalledWith('siblings');
    const readsBeforeDecline = mocks.query.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'No Thanks' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.query).toHaveBeenCalledTimes(readsBeforeDecline);
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
  it('opens the same-club, same-stake Sit & Go without purchasing a seat and deduplicates taps', async () => {
    await showCard();
    await act(async () => {
      const button = screen.getByRole('button', { name: /play again/i });
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/table/next-table')
    );
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith('next-sng');
    expect(mocks.filters).toHaveBeenCalledWith('club_id', 'home');
    expect(mocks.filters).toHaveBeenCalledWith('buy_in_amount', 100);
    expect(mocks.filters).toHaveBeenCalledWith('game_type', 'plo4');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('opens registration for the matching multi-seat Sit & Go', async () => {
    games({ ...ORIGIN, game_type: 'nlh', max_players: 9 }, [
      open('nine-seat', { game_type: 'nlh', max_players: 9 }),
    ]);
    await showCard();
    fireEvent.click(screen.getByRole('button', { name: /play again/i }));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/tournaments/nine-seat')
    );
    expect(mocks.resolve).not.toHaveBeenCalled();
  });
  it('does not navigate a dismissed report when a slow lookup eventually returns', async () => {
    await showCard();
    let complete!: (value: unknown) => void;
    mocks.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /play again/i }));
    });
    await waitFor(() => expect(mocks.resolve).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    await act(async () => {
      complete('next-table');
    });
    expect(screen.getByTestId('location').textContent).toBe('/clubs/home');
  });
  it.each(['origin', 'siblings', 'table'])(
    'takes a usable fallback if the %s read never settles',
    async (stage) => {
      await showCard();
      const normalQuery = mocks.query.getMockImplementation()!;
      mocks.query.mockImplementation((kind) =>
        kind === stage ? new Promise(() => {}) : normalQuery(kind)
      );
      if (stage === 'table') mocks.resolve.mockImplementation(() => new Promise(() => {}));
      vi.useFakeTimers();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /play again/i }));
      });
      await act(async () => {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(7000);
      });
      expect(screen.getByTestId('location').textContent).toBe(
        // The game was found; only its live table was not. Its own page seats them.
        stage === 'table' ? '/tournaments/next-sng?seat=1' : '/tournaments'
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  );
});
