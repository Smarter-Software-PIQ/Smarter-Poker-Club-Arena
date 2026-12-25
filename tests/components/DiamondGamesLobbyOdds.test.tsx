/**
 * The lobby's Crash console, rendered (fairness audit 2026-09-22).
 *
 * "Instant Crash 1 In 5" was true while a crash paid nothing and false from the
 * day migration 20260919034436 made every round fund a guaranteed minimum out
 * of its own odds; "Up To 100x Per Round" was the configured ceiling, not
 * anything the server promises. Both figures are computed now - the odds from
 * the server's minimum rule across every stake a wheel award can be played at,
 * the cap from the bets the server is quoting - so this renders the page with a
 * server answer and reads what a player would read.
 */
import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { GameState } from '../../src/services/DiamondGamesService';

const WHEEL = {
  ok: true,
  available: true,
  segments: [],
  config: { spin_price_diamonds: 100 },
};
const mocks = vi.hoisted(() => ({ gameState: vi.fn(), wheelState: vi.fn(), navigate: vi.fn() }));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mocks.navigate };
});
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async () => 'c1000000-0000-4000-8000-000000000001',
}));
vi.mock('../../src/hooks/useGameFloor', () => ({ useGameFloor: () => ({ floor: null }) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: () => undefined }));
vi.mock('../../src/services/DiamondWheelService', () => ({
  default: {
    getState: () => mocks.wheelState(),
    welcomeState: async () => ({ ok: true, available: false, enabled: false }),
  },
}));
vi.mock('../../src/services/DiamondChoiceService', () => ({
  DiamondChoiceService: { state: async () => ({ ok: true, available: true, bets: [100] }) },
}));
vi.mock('../../src/services/DiamondGamesService', () => ({
  default: { getState: (club: string, game: string) => mocks.gameState(club, game) },
}));

import DiamondGamesPage from '../../src/pages/DiamondGamesPage';
import { selfHealDoor } from '../../src/hooks/useSelfHeal';

mocks.wheelState.mockImplementation(async () => WHEEL);

/** What fn_diamond_game_state answers for Crash on a healthy club, trimmed to what the lobby reads. */
const crashState = (caps: number[], payoutVersion?: number): Partial<GameState> => ({
  ok: true,
  available: true,
  game: 'crash',
  config: {
    diamonds_per_chip: 100,
    min_bet_diamonds: 25,
    max_bet_diamonds: 5000,
    exposure_allowance_chips: 1528.95,
    cap_fraction: 0.95,
    max_multiplier_cents: 10000,
    growth_k: 0.04,
    purchased_only: false,
    max_rounds_per_player_per_day: 50,
    min_seconds_between_rounds: 0,
    spec_rtp: 0.8,
    house_share: 0.2,
    ...(payoutVersion === undefined ? {} : { payout_version: payoutVersion }),
  },
  bets: caps.map((cap_cents, i) => ({
    bet_diamonds: [25, 100, 2500, 5000][i] ?? 25,
    bet_chips: ([25, 100, 2500, 5000][i] ?? 25) / 100,
    cap_cents,
    playable: cap_cents >= 101,
  })),
  tables: [],
  open_round: null,
  frozen: false,
});

const lobby = () =>
  render(
    <MemoryRouter initialEntries={['/clubs/shark/diamond-games']}>
      <Routes>
        <Route path="/clubs/:clubId/diamond-games" element={<DiamondGamesPage />} />
      </Routes>
    </MemoryRouter>
  );

describe('the lobby prints prices and caps, never odds', () => {
  it('prints exact wallet cents and whole Diamond counts while keeping game prices separate', async () => {
    mocks.gameState.mockImplementation(async (_club: string, game: string) => ({
      ...crashState([10000]),
      game,
      player: { diamonds: 12345, spendable: 12345, member_chips: 1000 },
    }));
    lobby();
    expect(await screen.findByText('1,000.00')).toBeTruthy();
    expect(screen.getByText('12,345')).toBeTruthy();
    expect(screen.queryByText('12.3K')).toBeNull();
    expect(screen.queryByText('1K')).toBeNull();
  });

  /* THE ODDS ARE INTERNAL (owner ruling 2026-12-22: "you don't need to show
     the odds of the game. thats internal use only."). The lobby used to print
     the instant-crash chance, the average crash and the earliest crash for
     both award kinds. It now prints what a game costs and the most it can pay,
     and no chance, average or crash point, under every contract. */
  it.each([
    ['contract 4', [10000, 10000, 5905, 3000], undefined, '100x'],
    ['contract 5', [2000, 2000, 2000, 2000], 5, '20x'],
    ['contract 7', [2000, 2000, 2000, 2000], 7, '20x'],
  ] as const)(
    'prints no odds under %s, and still quotes the cap the server quotes',
    async (_name, caps, contract, cap) => {
      mocks.gameState.mockImplementation(async (_club: string, game: string) =>
        game === 'crash'
          ? crashState([...caps], contract)
          : { ok: true, available: true, game, bets: [], tables: [], frozen: false }
      );
      lobby();
      await waitFor(() => expect(screen.getByText(cap)).toBeTruthy());
      // Every "How It Pays" read in turn (one is open at a time), so nothing is
      // hidden behind a press.
      let page = document.body.textContent ?? '';
      for (const button of screen.getAllByRole('button', { name: /How It (Pays|Plays)/ })) {
        fireEvent.click(button);
        page += document.body.textContent ?? '';
      }
      expect(page).toContain('The Multiplier Climbs Until It Crashes');
      expect(page).not.toMatch(/\b1 In \d/);
      expect(page).not.toMatch(
        /Instant Crash|Average Crash|Earliest Crash|Ends Before Cash Out Opens/
      );
      expect(page).not.toMatch(
        /\bOdds\b|\bChance\b|\bProbab|\d\s?%|Coin Flip|On An Ordinary Award/i
      );
      expect(page).not.toMatch(/\u2014/);
    }
  );

  it('follows the quote down when the pool can promise less', async () => {
    mocks.gameState.mockImplementation(async (_club: string, game: string) =>
      game === 'crash'
        ? crashState([4200, 4000, 2100, 0])
        : { ok: true, available: true, game, bets: [], tables: [], frozen: false }
    );
    lobby();
    await waitFor(() => expect(screen.getByText('42x')).toBeTruthy());
    expect(screen.queryByText('100x')).toBeNull();
  });

  it('prints no crash figure at all when the server did not answer', async () => {
    mocks.gameState.mockImplementation(async (_club: string, game: string) =>
      game === 'crash'
        ? {
            ok: true,
            available: false,
            reason: 'not_configured',
            game: 'crash',
            bets: [],
            tables: [],
            frozen: false,
          }
        : { ok: true, available: true, game, bets: [], tables: [], frozen: false }
    );
    lobby();
    await waitFor(() => expect(screen.getByText('Closed')).toBeTruthy());
    expect(screen.queryByText('Instant Crash')).toBeNull();
    expect(screen.queryByText(/^1 In /)).toBeNull();
    // Plinko keeps its own "Up To"; the crash console has none to print.
    expect(screen.getAllByText('Up To')).toHaveLength(1);
    expect(screen.queryByText('Set By Your Award')).toBeNull();
  });
});

/* THE LOBBY MENDS ITSELF (owner ruling 2026-12-22). A load that failed used to
   stop on an error screen with a Retry button that reloaded the page. The page
   now reads again by itself and asks nothing of the player. */
describe('a lobby load that fails mends itself', () => {
  const tick = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const healthy = async (_club: string, game: string) =>
    game === 'crash'
      ? crashState([2000])
      : { ok: true, available: true, game, bets: [], tables: [], frozen: false };

  it('reads again by itself after a second, with nothing for the player to press', async () => {
    vi.useFakeTimers();
    try {
      mocks.wheelState.mockRejectedValueOnce(new Error('Offline'));
      let down = true;
      mocks.gameState.mockImplementation(async (club: string, game: string) => {
        if (down) throw new Error('Offline');
        return healthy(club, game);
      });
      lobby();
      await tick(0);
      expect(screen.getByText('Reconnecting To Diamond Spins')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Retry|Reload|Refresh|Try Again/ })).toBeNull();
      expect(document.body.textContent).not.toMatch(/Could Not Be Loaded/);
      down = false;
      await tick(999);
      expect(screen.getByText('Reconnecting To Diamond Spins')).toBeTruthy();
      await tick(1);
      expect(screen.queryByText('Reconnecting To Diamond Spins')).toBeNull();
      expect(screen.getByText('20x')).toBeTruthy();
    } finally {
      vi.useRealTimers();
      mocks.wheelState.mockImplementation(async () => WHEEL);
    }
  });

  it('refreshes itself once when every read keeps failing, and never asks the player to', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    const original = selfHealDoor.reload;
    selfHealDoor.reload = reload;
    sessionStorage.clear();
    try {
      mocks.wheelState.mockRejectedValue(new Error('Offline'));
      mocks.gameState.mockRejectedValue(new Error('Offline'));
      lobby();
      for (const wait of [0, 1000, 2000, 4000]) await tick(wait);
      expect(reload).not.toHaveBeenCalled();
      await tick(8000);
      expect(reload).toHaveBeenCalledTimes(1);
      await tick(60_000);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: /Retry|Reload|Refresh|Try Again/ })).toBeNull();
    } finally {
      selfHealDoor.reload = original;
      vi.useRealTimers();
      mocks.wheelState.mockReset().mockImplementation(async () => WHEEL);
      mocks.gameState.mockReset();
    }
  });
});
