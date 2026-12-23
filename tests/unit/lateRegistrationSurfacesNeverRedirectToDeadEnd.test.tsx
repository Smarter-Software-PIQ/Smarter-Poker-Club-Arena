import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockNavigate = vi.fn();

vi.mock('../../src/context/InTabLobbyContext', () => ({
  useAppNavigate: () => mockNavigate,
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'player-the-rake' } }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { from: vi.fn() },
}));
vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

import TournamentLobbyCard from '../../src/components/tournament/TournamentLobbyCard';
import { tournamentLateRegAction } from '../../src/utils/tournamentEntryWindow';

const ROOT = resolve(__dirname, '../..');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

afterEach(() => {
  cleanup();
  mockNavigate.mockReset();
});

describe('tournamentLateRegAction synchronous derivation', () => {
  const freeBuyRow = {
    status: 'RUNNING',
    current_level: 10,
    late_reg_levels: 11,
    rebuy_levels: 11,
    late_reg_mins: 60,
    started_at: '2026-12-22T18:30:00Z',
    prize_pool_finalized: false,
    add_on_available: true,
    addon_from_start: true,
    addon_period_started_at: null,
    addon_period_ends_at: null,
  };

  it('opens immediately for a running Free Buy with add-on available (zero async lag)', () => {
    const nowMs = Date.parse('2026-12-22T19:28:53Z');
    expect(tournamentLateRegAction(freeBuyRow, nowMs)).toEqual({
      open: true,
      subline: 'Open Through Add-On',
    });
  });

  it('opens for both RUNNING and LATE_REG level-based events', () => {
    const nowMs = Date.parse('2026-12-22T19:00:00Z');
    const levelRow = {
      ...freeBuyRow,
      status: 'LATE_REG',
      add_on_available: false,
      current_level: 8,
    };
    expect(tournamentLateRegAction(levelRow, nowMs)).toEqual({
      open: true,
      subline: '3 Levels Remaining',
    });
  });

  it('opens for minutes-based late registration and closes once elapsed', () => {
    const minutesRow = {
      status: 'RUNNING',
      late_reg_levels: 0,
      rebuy_levels: 0,
      late_reg_mins: 60,
      started_at: '2026-12-22T18:30:00Z',
      prize_pool_finalized: false,
      add_on_available: false,
    };
    expect(tournamentLateRegAction(minutesRow, Date.parse('2026-12-22T18:50:00Z'))).toEqual({
      open: true,
      subline: '40 Mins Remaining',
    });
    expect(tournamentLateRegAction(minutesRow, Date.parse('2026-12-22T19:35:00Z'))).toEqual({
      open: false,
      subline: '',
    });
  });

  it('closes once prize_pool_finalized is true', () => {
    const nowMs = Date.parse('2026-12-22T19:36:00Z');
    expect(tournamentLateRegAction({ ...freeBuyRow, prize_pool_finalized: true }, nowMs)).toEqual({
      open: false,
      subline: '',
    });
  });
});

describe('TournamentLobbyCard late registration door (never redirects to spectator table)', () => {
  const freeBuyCard = (over: Record<string, unknown> = {}) =>
    ({
      format_contract: 'mtt-v2',
      id: '1b2e02f0-bdc5-443e-a172-2c146d34ad19',
      name: 'Midday Free Buy (NLH)',
      type: 'mtt',
      buyIn: 0,
      buyInLabel: 'Free',
      prizePool: 0,
      maxPlayers: null,
      registeredPlayers: 9,
      status: 'running',
      startsAt: '2026-12-22T18:30:00Z',
      started_at: '2026-12-22T18:30:00Z',
      synchronized_breaks: true,
      late_reg_levels: 11,
      late_reg_mins: 60,
      rebuy_levels: 11,
      current_level: 10,
      add_on_available: true,
      addon_from_start: true,
      addon_period_started_at: null,
      addon_period_ends_at: null,
      prize_pool_finalized: false,
      on_break: false,
      break_ends_at: null,
      ...over,
    }) as never;

  it('offers Late Register on first render and calls onRegister instead of navigating to ?watch=1', async () => {
    const onRegister = vi.fn().mockResolvedValue(undefined);
    render(
      <TournamentLobbyCard
        tournament={freeBuyCard()}
        knownRegistration={false}
        onRegister={onRegister}
      />
    );

    const lateRegBtn = screen.getByRole('button', { name: /Late Register \(Free\)/i });
    expect(lateRegBtn).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Watch$/i })).toBeNull();

    await act(async () => {
      fireEvent.click(lateRegBtn);
    });
    expect(onRegister).toHaveBeenCalledTimes(1);
    expect(onRegister).toHaveBeenCalledWith('1b2e02f0-bdc5-443e-a172-2c146d34ad19');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('reverts to Watch once late registration has closed', () => {
    const onRegister = vi.fn().mockResolvedValue(undefined);
    render(
      <TournamentLobbyCard
        tournament={freeBuyCard({ prize_pool_finalized: true })}
        knownRegistration={false}
        onRegister={onRegister}
      />
    );

    const watchBtn = screen.getByRole('button', { name: /^Watch$/i });
    expect(watchBtn).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Late Register/i })).toBeNull();

    fireEvent.click(watchBtn);
    expect(onRegister).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      '/tournaments/1b2e02f0-bdc5-443e-a172-2c146d34ad19?watch=1'
    );
  });
});

describe('Hardening law: every tournament lobby and detail surface honours open late registration', () => {
  it('TournamentDetails derives late-reg open state synchronously from tournamentLateRegAction', () => {
    const src = readSrc('src/pages/tournament/TournamentDetails.tsx');
    expect(src).toContain('tournamentLateRegAction(');
    expect(src).toContain('if (!isRegistered && lateRegOpen)');
    expect(src).not.toContain('const [lateRegCountdown, setLateRegCountdown] = useState');
  });

  it('TournamentService.getTournament and ClubHomePage select free_buy', () => {
    expect(readSrc('src/services/TournamentService.ts')).toContain('format_contract, free_buy,');
    expect(readSrc('src/pages/ClubHomePage.tsx')).toContain('game_type, free_buy,');
  });

  it('TournamentPage offers Late Register for in-play tournaments while late reg is open', () => {
    const src = readSrc('src/pages/TournamentPage.tsx');
    expect(src).toContain('if (tournamentInPlay(t.status))');
    expect(src).toContain('Late Register (${moneyExact(totalBuyIn(');
  });

  it('UnionGamesPage selects entry-window columns and offers Late Register', () => {
    const src = readSrc('src/pages/UnionGamesPage.tsx');
    expect(src).toContain('tournamentEntryWindowOpen(t, Date.now())');
    expect(src).toContain('late_reg_levels, late_reg_mins, rebuy_levels');
    expect(src).toContain("'Late Register'");
  });

  it('XMTTPage and xmttLobbyReads select entry-window columns and offer Late Register', () => {
    const reads = readSrc('src/services/xmttLobbyReads.ts');
    const page = readSrc('src/pages/XMTTPage.tsx');
    expect(reads).toContain('late_reg_levels, late_reg_mins, rebuy_levels');
    expect(page).toContain('tournamentEntryWindowOpen(t, Date.now())');
    expect(page).toContain("'Late Register'");
  });

  it('LobbyTable labels late-reg action buttons Late Register', () => {
    const src = readSrc('src/components/lobby/LobbyTable.tsx');
    expect(src).toContain("e.status === 'late_reg' ? 'Late Register' : 'Register'");
  });
});
