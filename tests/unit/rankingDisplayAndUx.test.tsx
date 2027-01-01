/**
 * RANKING DISPLAY HELPERS, UX UPGRADES, RAILBIRD FLOW & REALTIME STATUS (2026-12-12)
 *
 * Permanently hardens every Ranking UX enhancement and railbird wiring path:
 *   1. Sub-10 BB 1-decimal formatting (`4.8 BB`, `< 0.1 BB`, exact integers) + short-stack tint
 *   2. Current blind level header (`Lv X · SB/BB (BBA)`)
 *   3. 1-tap `Chips First` / `BB First` toggle persisted safely in `localStorage`
 *   4. PKO/bounty pill (`KO <amount>`) when `bounty_winnings > 0`
 *   5. Rank movement indicator (`▲`/`▼`) + chip-delta flash alongside BB (never hiding BB)
 *   6. Search by player/table/code, `Active Only` filter, empty-filter reset, and `Jump To Me`
 *   7. In-list paid-places cutoff divider (`Paid Places Above · Top N Paid`)
 *   8. Followed player pin (`Following <Player>`) + `Jump To Row` + header tap wiring
 *   9. Watch modal `Table Peek` summary from already-loaded props
 *  10. Realtime status indicator (`Live` / `Reconnecting`)
 *  11. Empty-to-populated hook ordering invariance & dense-field threshold (`DENSE_FIELD = 100`)
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  TournamentEntry,
  TournamentTabProps,
  TournamentTable,
} from '../../src/components/tournament/details/types';
import {
  computeRankingNumsMinWidthPx,
  formatAvgPct,
  formatRankingBB,
  formatRankingBlindHeader,
  matchesRankingSearch,
  readRankingDisplayMode,
  summarizeTablePeek,
  writeRankingDisplayMode,
} from '../../src/components/tournament/details/rankingDisplay';

vi.mock('../../src/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: () => new Map<string, string>(),
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: () => {},
}));
vi.mock('../../src/components/tournament/details/useDownlineIds', () => ({
  useDownlineIds: () => ({ downlineIds: new Set<string>(), carriesDownline: false }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() }),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'gt', 'order', 'range', 'not', 'in']) chain[m] = () => chain;
  chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
  return { supabase: { from: () => chain } };
});

const realtimeState = vi.hoisted(() => ({
  changeHandlers: [] as Array<(payload: unknown) => void>,
  statusCallbacks: [] as Array<(status: string, err?: Error) => void>,
}));

vi.mock('../../src/core/MasterBus', () => {
  const fakeChannel = {
    on(_type: string, _filter: unknown, handler: (payload: unknown) => void) {
      realtimeState.changeHandlers.push(handler);
      return fakeChannel;
    },
    subscribe(cb?: (status: string, err?: Error) => void) {
      if (cb) realtimeState.statusCallbacks.push(cb);
      return fakeChannel;
    },
  };
  return {
    masterBus: {
      getOrCreateChannel: () => fakeChannel,
      removeRegisteredChannel: vi.fn(),
    },
  };
});

import RankingTab from '../../src/components/tournament/details/RankingTab';

afterEach(() => {
  cleanup();
  realtimeState.changeHandlers.length = 0;
  realtimeState.statusCallbacks.length = 0;
  window.localStorage.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const makeEntry = (i: number, over: Partial<TournamentEntry> = {}): TournamentEntry =>
  ({
    id: `row-${i}`,
    user_id: `user-${i}`,
    username: `Player${i}`,
    avatar_url: null,
    player_code: `P00${i}`,
    chips: 20_000 + i * 5_000,
    status: 'playing',
    table_id: i % 2 === 0 ? 'tbl-1' : 'tbl-2',
    created_at: null,
    rebuys: 0,
    add_ons: 0,
    is_satellite_qualifier: false,
    ...over,
  }) as TournamentEntry;

const TABLES: TournamentTable[] = [
  {
    id: 'tbl-1',
    name: 'Nightly 20K - Table 1',
    status: 'running',
    max_players: 9,
    current_players: 3,
    small_blind: 500,
    big_blind: 1_000,
  },
  {
    id: 'tbl-2',
    name: 'Nightly 20K - Table 2',
    status: 'running',
    max_players: 9,
    current_players: 2,
    small_blind: 500,
    big_blind: 1_000,
  },
];

function baseProps(over: Partial<TournamentTabProps> = {}): TournamentTabProps {
  return {
    tournament: {
      id: 'tourney-1',
      club_id: 'club-1',
      name: 'Nightly 20K',
      status: 'RUNNING',
      current_level: 2,
      starting_chips: 15_000,
      big_blind_ante: true,
      prize_pool: 20_000,
      guaranteed_prize: 20_000,
      payout_structure: [
        { place: 1, percentage: 60 },
        { place: 2, percentage: 40 },
      ],
    },
    entries: [
      makeEntry(1, {
        user_id: 'u-lead',
        username: 'LeaderAce',
        chips: 80_000,
        table_id: 'tbl-1',
        bounty_winnings: 250,
      }),
      makeEntry(2, { user_id: 'u-hero', username: 'HeroPlayer', chips: 30_000, table_id: 'tbl-1' }),
      makeEntry(3, { user_id: 'u-short', username: 'ShortStack', chips: 4_850, table_id: 'tbl-2' }),
      makeEntry(4, { user_id: 'u-follow', username: 'Mongo', chips: 18_000, table_id: 'tbl-1' }),
      makeEntry(5, {
        user_id: 'u-out',
        username: 'BustedJoe',
        chips: 0,
        status: 'eliminated',
        position: 5,
        table_id: null,
      }),
    ],
    tables: TABLES,
    blindLevels: [
      { level: 1, smallBlind: 100, bigBlind: 200, ante: 200, durationMinutes: 10 },
      { level: 2, smallBlind: 250, bigBlind: 500, ante: 500, durationMinutes: 10 },
      { level: 3, smallBlind: 500, bigBlind: 1_000, ante: 1_000, durationMinutes: 10 },
    ],
    currentUserId: 'u-hero',
    onWatchPlayer: vi.fn(),
    ...over,
  };
}

describe('rankingDisplay pure helpers', () => {
  it('formats BB with 1-decimal precision below 10 BB, whole integers at >= 10 BB, and short flag', () => {
    expect(formatRankingBB(4_850, 1_000)).toEqual({ text: '4.8 BB', isShort: true });
    expect(formatRankingBB(5_000, 1_000)).toEqual({ text: '5 BB', isShort: true });
    expect(formatRankingBB(40, 1_000)).toEqual({ text: '< 0.1 BB', isShort: true });
    expect(formatRankingBB(0, 1_000)).toEqual({ text: '0 BB', isShort: true });
    expect(formatRankingBB(10_000, 1_000)).toEqual({ text: '10 BB', isShort: false });
    expect(formatRankingBB(161_431, 8_000)).toEqual({ text: '20 BB', isShort: false });
    expect(formatRankingBB(10_000, 0)).toBeNull();
    expect(formatRankingBB(10_000, Number.NaN)).toBeNull();
  });

  it('formats the Ranking blind header with level, SB/BB, BBA or Ante', () => {
    expect(formatRankingBlindHeader(2, 500, 1_000, 1_000, true)).toBe(
      'Lv 3 · 500/1,000 (1,000 BBA)'
    );
    expect(formatRankingBlindHeader(5, 10_000, 20_000, 2_000, false)).toBe(
      'Lv 6 · 10,000/20,000 (2,000 Ante)'
    );
    expect(formatRankingBlindHeader(14, 100_000, 200_000, 200_000, true)).toBe(
      'Lv 15 · 100,000/200,000 (200,000 BBA)'
    );
    expect(formatRankingBlindHeader(0, 100, 200, 0, false)).toBe('Lv 1 · 100/200');
    expect(formatRankingBlindHeader(-1, 500, 1_000, 0, false)).toBe('500/1,000');
    expect(formatRankingBlindHeader(0, 0, 1_000, 0, false)).toBe('Lv 1 · BB 1,000');
    expect(formatRankingBlindHeader(0, 100, 0, 0, false)).toBeNull();
  });

  it('formats hero percentage of field average cleanly', () => {
    expect(formatAvgPct(40_000, 20_000)).toBe('200% Avg');
    expect(formatAvgPct(15_000, 20_000)).toBe('75% Avg');
    expect(formatAvgPct(0, 20_000)).toBeNull();
    expect(formatAvgPct(10_000, 0)).toBeNull();
  });

  it('computes bounded stable minimum width for .rk-nums from the chip leader', () => {
    expect(computeRankingNumsMinWidthPx(15_000, 200)).toBe(76);
    expect(computeRankingNumsMinWidthPx(161_431, 8_000)).toBeGreaterThanOrEqual(76);
    expect(computeRankingNumsMinWidthPx(12_500_000, 10_000)).toBeLessThanOrEqual(120);
    expect(computeRankingNumsMinWidthPx(999_999_999_999, 10)).toBe(120);
  });

  it('builds a zero-query Table Peek summary from loaded entries and tables', () => {
    const props = baseProps();
    const peek = summarizeTablePeek('tbl-1', 'u-hero', props.entries, props.tables, 1_000);
    expect(peek).toEqual({
      seatedCount: 3,
      maxSeats: 9,
      avgStack: Math.trunc((80_000 + 30_000 + 18_000) / 3),
      avgBB: '42 BB',
      otherPlayers: ['LeaderAce', 'Mongo'],
    });
    expect(summarizeTablePeek(null, 'u-hero', props.entries, props.tables, 1_000)).toBeNull();
    expect(summarizeTablePeek('missing', 'u-hero', props.entries, props.tables, 1_000)).toBeNull();
  });

  it('matches player search by username, table label, or player code', () => {
    const row = makeEntry(1, { username: 'Mongo', player_code: 'SP9942' });
    expect(matchesRankingSearch(row, 'Table 61', 'mon')).toBe(true);
    expect(matchesRankingSearch(row, 'Table 61', 'table 61')).toBe(true);
    expect(matchesRankingSearch(row, 'Table 61', 'sp99')).toBe(true);
    expect(matchesRankingSearch(row, 'Table 61', 'nonexistent')).toBe(false);
    expect(matchesRankingSearch(row, 'Table 61', '   ')).toBe(true);
  });

  it('never matches an unlisted finisher by stale name, table, code or empty search', () => {
    const row = makeEntry(1, { username: 'Mongo', player_code: 'SP9942', unlisted: true });
    for (const term of ['mon', 'Table 61', 'sp99', '']) {
      expect(matchesRankingSearch(row, 'Table 61', term)).toBe(false);
    }
  });

  it('persists display mode safely in localStorage and survives storage errors', () => {
    expect(readRankingDisplayMode()).toBe('chips');
    writeRankingDisplayMode('bb');
    expect(readRankingDisplayMode()).toBe('bb');
    writeRankingDisplayMode('chips');
    expect(readRankingDisplayMode()).toBe('chips');

    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(readRankingDisplayMode()).toBe('chips');
    expect(() => writeRankingDisplayMode('bb')).not.toThrow();
    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });
});

describe('RankingTab UX upgrades and railbird wiring', () => {
  it('handles empty-to-populated entries transition without violating React hook order', () => {
    const props = baseProps({ entries: [] });
    const { rerender } = render(<RankingTab {...props} />);
    expect(screen.getByText('No Players Yet')).toBeTruthy();

    rerender(<RankingTab {...baseProps()} />);
    expect(screen.getByText('LeaderAce')).toBeTruthy();
  });

  it('shows current blind header, hero % Avg badge, PKO bounty pill, sub-10 BB precision, and paid cutoff', () => {
    render(<RankingTab {...baseProps()} />);

    expect(screen.getByText('Lv 3 · 500/1,000 (1,000 BBA)')).toBeTruthy();
    expect(screen.getByText('KO 250.00')).toBeTruthy();
    expect(screen.getByText('4.8 BB')).toBeTruthy();
    expect(screen.getByText('4.8 BB').className).toContain('rk-bb--short');
    expect(screen.getByText('90% Avg')).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Paid Places Cutoff' }).textContent).toContain(
      'Paid Places Above · Top 2 Paid'
    );
  });

  it('toggles Chips First / BB First, persists to localStorage, and restores on remount', () => {
    const { unmount } = render(<RankingTab {...baseProps()} />);

    const toggle = screen.getByRole('button', { name: 'Chips First' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);

    expect(screen.getByRole('button', { name: 'BB First' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(window.localStorage.getItem('ca.ranking.displayMode')).toBe('bb');

    const leaderRow = screen.getByRole('button', { name: /Watch LeaderAce/ });
    expect(leaderRow.querySelector('.rk-nums .tl-num')?.textContent).toBe('80 BB');
    expect(leaderRow.querySelector('.rk-nums .rk-bb')?.textContent).toBe('80,000');

    unmount();
    render(<RankingTab {...baseProps()} />);
    expect(screen.getByRole('button', { name: 'BB First' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('filters by player/table search, supports Active Only and empty reset, and keeps true field rank', () => {
    render(<RankingTab {...baseProps()} />);

    // Eliminated player visible initially, hidden when Active Only is enabled.
    expect(screen.getByText('BustedJoe')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Active Only' }));
    expect(screen.queryByText('BustedJoe')).toBeNull();

    // Search by table label finds Table 2's player and preserves their true field rank (4th).
    const search = screen.getByRole('searchbox', { name: 'Search Player Or Table' });
    fireEvent.change(search, { target: { value: 'Table 2' } });
    expect(screen.getByText('ShortStack')).toBeTruthy();
    expect(screen.queryByText('LeaderAce')).toBeNull();
    const shortItem = screen.getByText('ShortStack').closest('li')!;
    expect(shortItem.querySelector('.rk-rank__num')?.textContent).toBe('4');
    // Paid cutoff is suppressed during search filtering.
    expect(screen.queryByRole('separator', { name: 'Paid Places Cutoff' })).toBeNull();

    // Unmatched query displays reset action that restores the full field.
    fireEvent.change(search, { target: { value: 'NobodyMatchesThis' } });
    expect(screen.getByText('No Matching Players')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show All Players' }));
    expect(screen.getByText('LeaderAce')).toBeTruthy();
    expect(screen.getByText('BustedJoe')).toBeTruthy();
  });

  it('renders followed player pin, marks row Following, and Jump To Row / Jump To Me clear filters and highlight', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    render(
      <RankingTab
        {...baseProps({
          followedPlayer: { tournamentId: 'tourney-1', userId: 'u-follow', username: 'Mongo' },
        })}
      />
    );

    const pin = screen.getByLabelText('Followed Player Position');
    expect(within(pin).getByText('Mongo')).toBeTruthy();
    expect(within(pin).getByText('#3')).toBeTruthy();
    expect(pin.textContent).toContain('18,000 Chips');
    expect(pin.textContent).toContain('18 BB');
    expect(pin.textContent).toContain('Table 1');

    const mongoRow = screen.getByRole('button', { name: /Watch Mongo/ });
    expect(mongoRow.className).toContain('rk-row--followed');
    expect(within(mongoRow).getByText('Following')).toBeTruthy();

    fireEvent.click(within(pin).getByRole('button', { name: 'Jump To Row' }));
    expect(mongoRow.className).toContain('rk-row--jumped');

    fireEvent.click(screen.getByRole('button', { name: 'Jump To Me' }));
    const heroRow = screen.getByRole('button', { name: /Watch HeroPlayer/ });
    expect(heroRow.className).toContain('rk-row--jumped');
  });

  it('shows Table Peek summary inside WatchModal without extra queries', () => {
    render(<RankingTab {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /Watch HeroPlayer/ }));

    const dialog = screen.getByRole('dialog');
    const peek = within(dialog).getByLabelText('Table Peek');
    expect(peek.textContent).toContain('3/9 Seated');
    expect(peek.textContent).toContain('42 BB');
    expect(peek.textContent).toContain('Also Seated: LeaderAce, Mongo');
  });

  it('does not open a dead postgres_changes subscription on unpublished tournament_players', () => {
    render(<RankingTab {...baseProps()} />);
    expect(realtimeState.statusCallbacks).toHaveLength(0);
    expect(realtimeState.changeHandlers).toHaveLength(0);
  });

  it('displays rank movement triangles and keeps BB visible alongside chip-delta flash on standings updates', () => {
    vi.useFakeTimers();
    const initial = baseProps();
    const { rerender } = render(<RankingTab {...initial} />);

    // Mongo (currently #3 with 18k) surges to 95k -> jumps to #1 (+2 places), LeaderAce drops to #2 (-1).
    const updatedEntries = initial.entries.map((entry) =>
      entry.user_id === 'u-follow' ? { ...entry, chips: 95_000 } : entry
    );
    act(() => {
      rerender(<RankingTab {...initial} entries={updatedEntries} />);
    });

    const mongoRow = screen.getByRole('button', { name: /Watch Mongo/ });
    expect(mongoRow.querySelector('.rk-rank__move--up')?.textContent).toBe('\u25B22');
    expect(mongoRow.querySelector('.rk-nums .rk-bb')?.textContent).toBe('95 BB');
    expect(mongoRow.querySelector('.rk-nums .rk-delta--up')?.textContent).toBe('+77,000');

    const leaderRow = screen.getByRole('button', { name: /Watch LeaderAce/ });
    expect(leaderRow.querySelector('.rk-rank__move--down')?.textContent).toBe('\u25BC1');
  });

  it('applies dense content-visibility class above 100 entries and wires interactive Following header to Ranking', () => {
    const entries = Array.from({ length: 105 }, (_, i) =>
      makeEntry(i + 1, { chips: 200_000 - i * 1_000 })
    );
    const { container } = render(<RankingTab {...baseProps({ entries })} />);
    const list = container.querySelector<HTMLElement>('.rk-list')!;
    expect(list.className).toContain('rk-list--dense');
    expect(list.style.getPropertyValue('--rk-nums-min-w')).toMatch(/^\d+px$/);

    // Wiring contract across MultiTablePage -> MasterBus -> TablePage -> TournamentLobbyModal -> TournamentDetails.
    const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
    const mtp = read('src/pages/MultiTablePage.tsx');
    const tp = read('src/pages/TablePage.tsx');
    const modal = read('src/components/table/TournamentLobbyModal.tsx');
    const details = read('src/pages/tournament/TournamentDetails.tsx');

    expect(mtp).toMatch(/className="mtp-player-follow__target"/);
    expect(mtp).toMatch(
      /masterBus\.emit\('OPEN_TOURNAMENT_LOBBY',\s*\{\s*tableId:\s*tables\[activeIndex\]\.id,\s*tab:\s*'ranking',?\s*\}\)/
    );
    expect(mtp).toMatch(/followedPlayer=\{table\.followPlayer\}/);
    expect(tp).toMatch(/setTournamentLobbyTabRequest\(/);
    expect(tp).toMatch(/followedPlayer=\{followedPlayer\}/);
    expect(modal).toMatch(/followedPlayer=\{followedPlayer\}/);
    expect(details).toMatch(/followedPlayer\?: FollowTournamentPlayer/);
  });
});

it('compacts ranking readouts and keeps the exact chip counts available', () => {
  const entries = Array.from({ length: 30 }, (_, i) => makeEntry(i + 1, { chips: 79_928 }));
  const { container, rerender } = render(<RankingTab {...baseProps({ entries })} />);
  const values = () => container.querySelectorAll('.rk-stats .tl-stat__value');
  expect(values()[1].textContent).toBe('79.9K');
  expect(values()[1].getAttribute('title')).toBe('79,928');
  const updated = entries.map((e, i) => ({ ...e, chips: i === 0 ? 60_000 : 80_000 }));
  rerender(<RankingTab {...baseProps({ entries: updated })} />);
  expect(values()[2].textContent).toBe('2.38M');
  expect(values()[2].getAttribute('title')).toBe('2,380,000');
});
