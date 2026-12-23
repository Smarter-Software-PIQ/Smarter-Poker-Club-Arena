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
import {
  TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST,
  tournamentLateRegAction,
} from '../../src/utils/tournamentEntryWindow';
import {
  SATELLITE_COLUMNS,
  mapSatelliteRowToCard,
} from '../../src/components/tournament/details/useSatellites';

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

  it('useSatellites maps LATE_REG to running and carries add-on + free_buy columns', () => {
    for (const col of [...TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST, 'free_buy']) {
      expect(SATELLITE_COLUMNS, `SATELLITE_COLUMNS missing ${col}`).toContain(col);
    }
    const card = mapSatelliteRowToCard({
      id: 'sat-free-buy-1',
      name: 'Free Buy Satellite',
      status: 'LATE_REG',
      format_contract: 'mtt-v2',
      tournament_type: 'MTT',
      free_buy: true,
      buy_in_amount: 0,
      buy_in_fee: 0,
      current_players: 5,
      max_players: null,
      late_reg_levels: 11,
      rebuy_levels: 11,
      late_reg_mins: 60,
      current_level: 10,
      started_at: '2026-12-22T18:30:00Z',
      prize_pool_finalized: false,
      add_on_available: true,
      addon_from_start: true,
      addon_period_started_at: null,
      addon_period_ends_at: null,
    });
    expect(card.status).toBe('running');
    expect(card.add_on_available).toBe(true);
    expect(card.addon_from_start).toBe(true);
    expect(card.free_buy).toBe(true);
  });

  it('every late-reg-aware tournament surface selects all TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST columns', () => {
    const surfaces = [
      'src/pages/ClubHomePage.tsx',
      'src/services/TournamentService.ts',
      'src/pages/tournament/TournamentLobbyPage.tsx',
      'src/pages/UnionGamesPage.tsx',
      'src/services/xmttLobbyReads.ts',
      'src/components/tournament/details/useSatellites.ts',
      'src/components/tournament/TournamentStartingTicker.tsx',
      'src/components/lobby/ClubPromotions.tsx',
      'src/components/tournament/TournamentInfoPanel.tsx',
    ];
    for (const rel of surfaces) {
      const src = readSrc(rel);
      for (const col of TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST) {
        expect(src, `${rel} is missing entry-window column ${col}`).toContain(col);
      }
    }
  });

  it('TournamentService.getTournaments includes LATE_REG and LATE_REGISTRATION statuses', () => {
    const src = readSrc('src/services/TournamentService.ts');
    expect(src).toContain(
      ".in('status', ['REGISTERING', 'LATE_REG', 'LATE_REGISTRATION', 'RUNNING', 'BAGGED'])"
    );
  });

  it('TournamentLobbyPage selects and forwards free_buy and tournament_type', () => {
    const src = readSrc('src/pages/tournament/TournamentLobbyPage.tsx');
    expect(src).toContain('free_buy: t.free_buy ?? null');
    expect(src).toContain('tournament_type: t.tournamentType || null');
  });

  it('SearchPage never labels a running tournament lobby link as Watch', () => {
    const src = readSrc('src/pages/SearchPage.tsx');
    expect(src).toContain("? 'Late Register'");
    expect(src).toContain("? 'Open Lobby'");
    expect(src).not.toContain(
      "tournament.status === 'RUNNING'\n                                ? 'Watch'"
    );
  });

  it('TournamentLobbyCard closes late reg when late_reg_mins expires even if late_reg_levels remains, and prints Free Buy for $0 MTTs', async () => {
    const { default: TournamentLobbyCard } =
      await import('../../src/components/tournament/TournamentLobbyCard');
    const { render, screen } = await import('@testing-library/react');
    const { MemoryRouter } = await import('react-router-dom');
    const startedMs = Date.now() - 90 * 60_000; // 90m ago -> past 60m late_reg_mins
    render(
      <MemoryRouter>
        <TournamentLobbyCard
          knownRegistration={false}
          tournament={{
            id: 'dual-deadline-closed-1',
            name: 'Dual Deadline Closed',
            type: 'mtt',
            tournament_type: 'MTT',
            format_contract: 'mtt-v2',
            buyIn: 0,
            prizePool: 0,
            maxPlayers: null,
            registeredPlayers: 12,
            status: 'running',
            current_level: 2,
            late_reg_levels: 10,
            late_reg_mins: 60,
            started_at: new Date(startedMs).toISOString(),
            prize_pool_finalized: false,
            add_on_available: false,
          }}
        />
      </MemoryRouter>
    );
    expect(screen.queryByRole('button', { name: /Late Register/i })).toBeNull();
    expect(screen.getByText('Free Buy')).toBeTruthy();
  });

  it('XMTTPage normalizes uppercase DB statuses and xmttLobbyReads includes all live statuses', () => {
    const page = readSrc('src/pages/XMTTPage.tsx');
    const reads = readSrc('src/services/xmttLobbyReads.ts');
    expect(page).not.toContain("if (t.status !== 'registering')");
    expect(page).toContain("normalizedStatus !== 'registering'");
    expect(reads).toContain("'LATE_REG'");
    expect(reads).toContain("'LATE_REGISTRATION'");
    expect(reads).toContain("'IN_PROGRESS'");
    expect(reads).toContain("'BAGGED'");
  });

  it('TournamentDetails auto-seats LATE_REG, closes modal on late reg, and seats re-entry immediately', () => {
    const details = readSrc('src/pages/tournament/TournamentDetails.tsx');
    const modal = readSrc('src/components/table/TournamentLobbyModal.tsx');
    expect(details).toContain('if (!tournament || !isLateStatus(tournament.status)) return;');
    expect(details).toContain('if (isLate) onClose?.();');
    expect(details).toContain('const purchase = await tournamentService.processRebuy(');
    expect(details).toContain('if (purchase?.tableId)');
    expect(modal).toContain('isVisible={isOpen}');
    expect(modal).toContain('searchOverride=""');
  });

  it('TournamentPage realtime pull selects all entry-window columns + free_buy and gates add-on on chips > 0 & !add_on', () => {
    const src = readSrc('src/pages/TournamentPage.tsx');
    expect(src).toContain(
      'add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at, addon_period_triggered'
    );
    expect(src).toContain(".select('status, chips, add_on')");
    expect(src).toContain('Number(mine.data?.chips ?? 0) > 0');
    expect(src).toContain('mine.data?.add_on !== true');
    expect(src).toContain('if (tournamentInPlay(selectedTournament.status))');
    expect(src).toContain('let refreshSeq = 0;');
  });

  it('TournamentService handles FOUR TABLE LIMIT on rpcError, enforces addon_period_triggered, and uses tournamentInPlay in canRebuy', () => {
    const src = readSrc('src/services/TournamentService.ts');
    expect(src).toContain('function isFourTableLimitError(');
    expect(src).toContain('!isFourTableLimitError(rpcCall.error)');
    expect(src).toMatch(
      /if \(isFourTableLimitError\(rpcError\)\)\s+throw new Error\(registerReasonText\('table_limit_reached'\)\);/
    );
    expect(src).toContain('addon_period_triggered');
    expect(src).toContain('if (!tournament.addon_period_triggered)');
    expect(src).toContain('if (!tournamentInPlay(tournament.status))');
    expect(src).toContain('late_reg_levels: tournament.rebuy_levels ?? tournament.late_reg_levels');
  });

  it('cross-app tournament status filters, add-on boundary, and notification routing stay aligned', async () => {
    const { isRunning } = await import('../../src/utils/tournamentFilters');
    const { tournamentAddOnEntryBoundaryPassed } =
      await import('../../src/utils/tournamentAddOnBoundary');
    expect(isRunning('LATE_REG')).toBe(true);
    expect(isRunning('LATE_REGISTRATION')).toBe(true);
    expect(isRunning('IN_PROGRESS')).toBe(true);
    // Dual-deadline add-on boundary passes when late_reg_mins elapses even if current_level < cap.
    const startedMs = Date.parse('2026-12-22T18:00:00Z');
    expect(
      tournamentAddOnEntryBoundaryPassed(
        {
          status: 'LATE_REG',
          current_level: 2,
          late_reg_levels: 10,
          late_reg_mins: 30,
          started_at: new Date(startedMs).toISOString(),
        },
        startedMs + 31 * 60_000
      )
    ).toBe(true);
    expect(readSrc('src/services/NotificationService.ts')).toContain(
      "case 'tournament_starting':\n        return metadata.tournament_id || metadata.tournamentId"
    );
    expect(readSrc('src/pages/tournament/myLiveStandings.ts')).toContain(
      'tournamentInPlay(t.status)'
    );
    expect(readSrc('src/pages/UnionDetailPage.tsx')).toContain("'LATE_REGISTRATION'");
    expect(readSrc('src/services/AdminStatsService.ts')).toContain("'LATE_REG'");
  });
});
