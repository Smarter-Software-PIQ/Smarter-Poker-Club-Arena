/**
 * Dan 2026-12-26: "tournaments that are in 'late registration' status, need to
 * appear on the very top of the game lobby under favorites, until late reg is
 * closed. Not at the bottom... fix that now please and then harden it so it
 * can't change or regress again."
 *
 * Root cause that this law permanently pins:
 *   1. Production stores `status = 'RUNNING'` (not `'LATE_REG'`) while late
 *      registration is open. `tournamentOpenFirst` in ClubHomePage previously
 *      checked raw status strings, ranking `RUNNING` (late reg open) BELOW
 *      every `REGISTERING` tournament — pushing late-reg events to the bottom
 *      of the lobby (and slicing them off the ALL tab's 10-MTT cap).
 *   2. `prioritizeTournamentFavorites` previously elevated only host pins and
 *      seat-first favorites, leaving late-registration tournaments at the mercy
 *      of page/column sorts on ALL, MTT, and SATELLITE tabs.
 */
import { readFileSync } from 'node:fs';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sliceBlockAfter } from './helpers/sourceWindow';
import LobbyTable from '../src/components/lobby/LobbyTable';
import {
  isLateRegistrationTournament,
  isStartingSoonTournament,
  prioritizeTournamentFavorites,
  runningLast,
  withinAllTabCap,
} from '../src/components/lobby/tournamentFavoriteOrder';
import {
  cashEntry,
  tournamentEntry,
  type LobbyEntry,
  type LobbyTableRow,
  type LobbyTournamentRow,
} from '../src/components/lobby/lobbyEntries';

vi.mock('../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => ({ can_draw_100x: false }),
}));
vi.mock('../src/services/tableWarmup', () => ({
  observeLobbyTableWarmups: vi.fn(() => () => {}),
  warmTable: vi.fn(),
}));

const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();
const MINUTE = 60 * 1000;
const CLUB_ID = 'late-reg-law-club';

function mtt(
  id: string,
  overrides: Partial<LobbyTournamentRow> & {
    startsInMs?: number;
    startedAgoMs?: number;
  } = {}
): LobbyEntry {
  const { startsInMs = 30 * MINUTE, startedAgoMs, ...row } = overrides;
  const startMs = startedAgoMs != null ? NOW - startedAgoMs : NOW + startsInMs;
  return tournamentEntry(
    {
      id,
      name: id,
      game_type: 'NLH',
      format_contract: 'mtt-v2',
      current_players: 12,
      max_players: null,
      buy_in_amount: 10,
      buy_in_fee: 0,
      status: 'REGISTERING',
      start_time: new Date(startMs).toISOString(),
      started_at: startedAgoMs != null ? new Date(startMs).toISOString() : null,
      is_pinned: false,
      ...row,
    } as LobbyTournamentRow,
    'mtt'
  );
}

function liveLateRegMtt(id: string, overrides: Partial<LobbyTournamentRow> = {}): LobbyEntry {
  // Mirrors production: DB writes status='RUNNING' while late registration is open.
  return mtt(id, {
    status: 'RUNNING',
    startedAgoMs: 10 * MINUTE,
    current_level: 2,
    late_reg_levels: 8,
    late_reg_mins: 60,
    prize_pool_finalized: false,
    ...overrides,
  });
}

function closedRunningMtt(id: string, overrides: Partial<LobbyTournamentRow> = {}): LobbyEntry {
  return mtt(id, {
    status: 'RUNNING',
    startedAgoMs: 90 * MINUTE,
    current_level: 10,
    late_reg_levels: 8,
    late_reg_mins: 60,
    prize_pool_finalized: true,
    ...overrides,
  });
}

function sng(id: string, featured = false): LobbyEntry {
  return tournamentEntry(
    {
      id,
      name: id,
      game_type: 'NLH',
      format_contract: 'sng-v1',
      current_players: 1,
      max_players: 2,
      buy_in_amount: 20,
      buy_in_fee: 0,
      status: 'REGISTERING',
      start_time: new Date(NOW + 5 * MINUTE).toISOString(),
      is_pinned: featured,
    } as LobbyTournamentRow,
    'sng'
  );
}

function cash(id: string, stakes = 5): LobbyEntry {
  return cashEntry({
    id,
    name: id,
    game_variant: 'nlh',
    big_blind: stakes,
    small_blind: stakes / 2,
    current_players: 4,
    max_players: 6,
    status: 'open',
  } as LobbyTableRow);
}

function rowIds(selector: string) {
  return [...document.querySelectorAll(selector)].map((row) => row.getAttribute('data-id'));
}

function expectBothLayouts(expected: string[]) {
  expect(rowIds('.compact-lobby tbody tr[data-id]')).toEqual(expected);
  expect(rowIds('.lobby-table-wrap tbody tr[data-id]')).toEqual(expected);
}

function renderBoard(
  entries: LobbyEntry[],
  options: {
    category?: 'ALL' | 'MTT' | 'SATELLITE';
    favoriteIds?: string[];
    preferPageOrder?: boolean;
  } = {}
) {
  const { category = 'ALL', favoriteIds = [], preferPageOrder = false } = options;
  return render(
    <MemoryRouter>
      <LobbyTable
        entries={entries}
        category={category}
        clubId={CLUB_ID}
        selectedId={null}
        onSelect={vi.fn()}
        onActivate={vi.fn()}
        preferPageOrder={preferPageOrder}
        ctx={{
          waitlistedIds: new Set(),
          seatedIds: new Set(),
          registeredIds: new Set(),
          favoriteIds: new Set(favoriteIds),
        }}
      />
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('late registration tournaments always lead the game lobby under favorites', () => {
  it('ranks floating favorites, then late-reg in time order, then starting-soon in time order, then the rest with a featured event in its own place, and closed running last', () => {
    const pinned35k = mtt('nightly-35k', {
      is_pinned: true,
      buy_in_amount: 35,
      startsInMs: 5 * 60 * MINUTE,
    });
    const pinned100Bounty = mtt('100-chip-mystery-bounty', {
      is_pinned: true,
      buy_in_amount: 100,
      startsInMs: 7 * 60 * MINUTE,
    });
    const favSng = sng('favorite-sng');
    const lateRegEarlier = liveLateRegMtt('late-reg-earlier', {
      startedAgoMs: 25 * MINUTE,
      buy_in_amount: 5,
    });
    const lateRegLater = liveLateRegMtt('late-reg-later', {
      startedAgoMs: 5 * MINUTE,
      buy_in_amount: 50,
    });
    const startingSoon15 = mtt('afternoon-deep-stack-15', {
      startsInMs: 32 * MINUTE,
      buy_in_amount: 15,
    });
    const startingSoonLater = mtt('starting-soon-50m', {
      startsInMs: 50 * MINUTE,
      buy_in_amount: 40,
    });
    const registeringLaterHighBuyIn = mtt('registering-later-high', {
      startsInMs: 180 * MINUTE,
      buy_in_amount: 500,
    });
    const cashRow = cash('cash-table', 10);
    const closed = closedRunningMtt('running-closed', { buy_in_amount: 1000 });

    expect(isLateRegistrationTournament(lateRegEarlier)).toBe(true);
    expect(isLateRegistrationTournament(closed)).toBe(false);
    expect(isStartingSoonTournament(startingSoon15)).toBe(true);
    expect(isStartingSoonTournament(registeringLaterHighBuyIn)).toBe(false);

    const ordered = runningLast(
      prioritizeTournamentFavorites(
        [
          closed,
          cashRow,
          registeringLaterHighBuyIn,
          startingSoonLater,
          startingSoon15,
          lateRegLater,
          lateRegEarlier,
          favSng,
          pinned35k,
          pinned100Bounty,
        ],
        new Set([favSng.id])
      )
    );
    expect(ordered.map((e) => e.id)).toEqual([
      'favorite-sng',
      'late-reg-earlier',
      'late-reg-later',
      'afternoon-deep-stack-15',
      'starting-soon-50m',
      'cash-table',
      'registering-later-high',
      'nightly-35k',
      '100-chip-mystery-bounty',
      'running-closed',
    ]);
  });

  it('never buries a 15-chip Starting Soon tournament below higher buy-in or later-starting events even under buy-in desc sort', () => {
    localStorage.setItem(
      `ca_player_preference:guest:lobby:headingSort:MTT:${CLUB_ID}`,
      JSON.stringify({ key: 'buyin', dir: 'desc', chosen: true })
    );
    const pinned35k = mtt('nightly-35k', {
      is_pinned: true,
      buy_in_amount: 35,
      startsInMs: 300 * MINUTE,
    });
    const pinned100 = mtt('100-chip-bounty', {
      is_pinned: true,
      buy_in_amount: 100,
      startsInMs: 420 * MINUTE,
    });
    const lateReg = liveLateRegMtt('late-reg-sat', { buy_in_amount: 5 });
    const startingSoon15 = mtt('afternoon-deep-stack-15', {
      startsInMs: 32 * MINUTE,
      buy_in_amount: 15,
    });
    const laterHighBuyIn = mtt('later-40-bounty', {
      startsInMs: 360 * MINUTE,
      buy_in_amount: 40,
    });
    const tomorrowHighBuyIn = mtt('tomorrow-200-deep', {
      startsInMs: 24 * 60 * MINUTE,
      buy_in_amount: 200,
    });
    const closedRunning = closedRunningMtt('midday-running', { buy_in_amount: 0 });

    renderBoard(
      [
        tomorrowHighBuyIn,
        laterHighBuyIn,
        closedRunning,
        startingSoon15,
        lateReg,
        pinned35k,
        pinned100,
      ],
      { category: 'MTT' }
    );
    expectBothLayouts([
      'late-reg-sat',
      'afternoon-deep-stack-15',
      'tomorrow-200-deep',
      '100-chip-bounty',
      'later-40-bounty',
      'nightly-35k',
      'midday-running',
    ]);
  });

  it('keeps late-reg tournaments inside the ALL tab 10-MTT cap even behind 12 registering events', () => {
    const registering = Array.from({ length: 12 }, (_, i) =>
      mtt(`reg-${i}`, { startsInMs: (i + 1) * 10 * MINUTE })
    );
    const lateReg = liveLateRegMtt('late-reg-live');
    const pinned = mtt('pinned-today', { is_pinned: true, startsInMs: 180 * MINUTE });

    const selected = withinAllTabCap(
      prioritizeTournamentFavorites([...registering, lateReg, pinned], new Set()),
      10
    );
    expect(selected[0].id).toBe('late-reg-live');
    // Beyond the cap and still shown, in its own place on the clock.
    expect(selected.at(-1)?.id).toBe('pinned-today');
  });

  it('renders late-reg MTT at the top of ALL and MTT lobbies, above a featured event, even with a buy-in sort', () => {
    localStorage.setItem(
      `ca_player_preference:guest:lobby:headingSort:MTT:${CLUB_ID}`,
      JSON.stringify({ key: 'buyin', dir: 'desc', chosen: true })
    );
    const pinned = mtt('pinned', { is_pinned: true, buy_in_amount: 1 });
    const lateRegCheap = liveLateRegMtt('late-reg-cheap', { buy_in_amount: 2 });
    const regExpensive = mtt('reg-expensive', { buy_in_amount: 500 });
    const closedHuge = closedRunningMtt('closed-huge', { buy_in_amount: 1000 });

    renderBoard([regExpensive, closedHuge, lateRegCheap, pinned], { category: 'MTT' });
    expectBothLayouts(['late-reg-cheap', 'reg-expensive', 'pinned', 'closed-huge']);
  });

  it('renders late-reg MTT at the top of ALL above registering MTTs and cash games', () => {
    const reg = mtt('reg-first-in-input', { startsInMs: 5 * MINUTE });
    const lateReg = liveLateRegMtt('late-reg-was-bottom');
    const cashRow = cash('cash-1');

    renderBoard([reg, cashRow, lateReg], { category: 'ALL' });
    expectBothLayouts(['late-reg-was-bottom', 'reg-first-in-input', 'cash-1']);
  });

  it('drops a late-reg tournament to the bottom the moment late registration closes', () => {
    const reg = mtt('reg-upcoming', { startsInMs: 20 * MINUTE });
    const closingSoon = liveLateRegMtt('closing-soon', {
      startedAgoMs: 59 * MINUTE,
      late_reg_mins: 60,
      late_reg_levels: 10,
      current_level: 3,
    });

    const { rerender } = renderBoard([reg, closingSoon], { category: 'MTT' });
    expectBothLayouts(['closing-soon', 'reg-upcoming']);

    // Case A: late reg closes by reaching the configured level cap while still RUNNING.
    const closedByLevel = mtt('closing-soon', {
      status: 'RUNNING',
      startedAgoMs: 59 * MINUTE,
      late_reg_mins: 60,
      late_reg_levels: 10,
      current_level: 10,
    });
    rerender(
      <MemoryRouter>
        <LobbyTable
          entries={[reg, closedByLevel]}
          category="MTT"
          clubId={CLUB_ID}
          selectedId={null}
          onSelect={vi.fn()}
          onActivate={vi.fn()}
          ctx={{
            waitlistedIds: new Set(),
            seatedIds: new Set(),
            registeredIds: new Set(),
            favoriteIds: new Set(),
          }}
        />
      </MemoryRouter>
    );
    expectBothLayouts(['reg-upcoming', 'closing-soon']);

    // Case B: late reg closes by elapsed minutes (started_at + late_reg_mins < now).
    cleanup();
    vi.setSystemTime(NOW + 2 * MINUTE);
    const closedByClock = mtt('closing-soon', {
      status: 'RUNNING',
      startedAgoMs: 59 * MINUTE,
      late_reg_mins: 60,
      late_reg_levels: 10,
      current_level: 3,
    });
    renderBoard([reg, closedByClock], { category: 'MTT' });
    expectBothLayouts(['reg-upcoming', 'closing-soon']);
  });

  it('pins the ClubHomePage and LobbyTable source contracts against regression', () => {
    const page = readFileSync('src/pages/ClubHomePage.tsx', 'utf8');
    const table = readFileSync('src/components/lobby/LobbyTable.tsx', 'utf8');
    const order = readFileSync('src/components/lobby/tournamentFavoriteOrder.ts', 'utf8');

    // The page's own phase comparator (`tournamentOpenFirst`) was replaced on
    // 2027-01-01 by the shared start order, which judges late registration
    // from the entry window, never from the raw status string.
    expect(page).not.toContain('function tournamentOpenFirst(');
    expect(page).toContain('tournamentStartOrderKey(');
    const shared = readFileSync('src/lib/tournamentStartOrder.ts', 'utf8');
    expect(shared).toContain(
      'const lateRegOpen = underWay && tournamentEntryWindowOpen(row, now);'
    );
    expect(sliceBlockAfter(shared, 'function tier(')).toContain('if (key.lateRegOpen) return 0;');
    expect(page).toContain(
      "const tournSortKey =\n      gameType === 'ALL' && viewPrefs.sortByTab.ALL == null ? 'recommended' : sortKey;"
    );

    expect(order).toContain('export function isLateRegistrationTournament(');
    expect(order).toContain('export function isStartingSoonTournament(');
    expect(order).toContain('else if (isLateRegistrationTournament(entry)) lateReg.push(entry);');
    expect(order).toContain('else if (isStartingSoonTournament(entry)) startingSoon.push(entry);');
    expect(order).toContain('pinned.concat(favorites, lateReg, startingSoon, rest)');

    expect(table).toContain('prioritizeTournamentFavorites(');
    expect(table.match(/runningLast\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });
});
