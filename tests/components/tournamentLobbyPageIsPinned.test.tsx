/**
 * THE TOURNAMENT LOBBY PAGE IS PINNED BEFORE ITS FRAMES MOVE
 * (#SmarterDesign batch L1, 2026-11-28)
 *
 * The routed tournament lobby (/tournaments, /clubs/:clubId/tournaments) is
 * moving off CasinoSurfaceHeader and SpadeConsole onto the arena workspace
 * mast, chrome readouts, chrome filter switches, and chrome tournament cards.
 * Every buy-in, prize pool, guarantee, entrant count, time-window heading,
 * filter control, and error/empty action must stay identical.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { surfacePin } from '../helpers/surfacePin';

const fixture = vi.hoisted(() => ({
  user: { id: 'viewer-001' } as { id: string } | null,
  activeRows: [] as Record<string, unknown>[],
  activeError: null as { message: string } | null,
  registeredIds: [] as string[],
  unionId: null as string | null,
  register: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: fixture.user }),
}));
vi.mock('../../src/hooks/useTournamentRegistration', () => ({
  useTournamentRegistration: () => ({ register: fixture.register, isRegistering: false }),
}));
vi.mock('../../src/hooks/useTournamentStartHold', () => ({
  useTournamentStartHold: () => ({ blocked: false, popupMessage: '' }),
}));
vi.mock('../../src/hooks/useTournamentStageView', () => ({
  useTournamentStageViews: () => ({}),
}));
vi.mock('../../src/services/diamondSpinCeilings', () => ({
  withDiamondSpinCeilings: async <T,>(rows: T[]) => rows,
}));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async (id: string) => id,
}));
vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribeDebounced: () => () => {},
    subscribe: () => () => {},
    emit: vi.fn(),
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: null, error: null }),
    from: (table: string) => {
      let isPinnedQuery = false;
      let isCompletedQuery = false;
      const chain: Record<string, unknown> = {
        select: () => chain,
        abortSignal: () => chain,
        eq: (col: string, val: unknown) => {
          if (col === 'is_pinned' && val === true) isPinnedQuery = true;
          return chain;
        },
        in: (col: string, vals: unknown[]) => {
          if (col === 'status' && vals.includes('COMPLETED')) isCompletedQuery = true;
          return chain;
        },
        lte: () => chain,
        gt: () => chain,
        or: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => {
          if (table === 'union_clubs') {
            return Promise.resolve({
              data: fixture.unionId ? { union_id: fixture.unionId } : null,
              error: null,
            });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then: (yes: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
          if (table === 'tournaments') {
            if (isPinnedQuery || isCompletedQuery) {
              return Promise.resolve({ data: [], error: null }).then(yes, no);
            }
            if (fixture.activeError) {
              return Promise.resolve({ data: null, error: fixture.activeError }).then(yes, no);
            }
            return Promise.resolve({ data: fixture.activeRows, error: null }).then(yes, no);
          }
          if (table === 'tournament_players') {
            return Promise.resolve({
              data: fixture.registeredIds.map((id) => ({ tournament_id: id })),
              error: null,
            }).then(yes, no);
          }
          return Promise.resolve({ data: [], error: null }).then(yes, no);
        },
      };
      return chain;
    },
  },
}));

import TournamentLobbyPage from '../../src/pages/tournament/TournamentLobbyPage';

const CLUB_ID = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';

function sampleTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mtt-sunday-major',
    format_contract: 'mtt-v1',
    name: 'Kings Sunday Major',
    club_id: CLUB_ID,
    union_id: null,
    buy_in_amount: 100,
    buy_in_fee: 10,
    prize_pool: 5200,
    bounty_pool: 0,
    total_rake: 480,
    guaranteed_prize: 5000,
    start_time: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    status: 'REGISTERING',
    current_players: 48,
    max_players: 180,
    starting_chips: 20000,
    game_type: 'nlh',
    variant: 'nlh',
    tournament_type: 'mtt',
    spin_multiplier: null,
    satellite_target_id: null,
    late_reg_mins: 60,
    late_reg_levels: 6,
    rebuy_levels: 0,
    prize_pool_finalized: false,
    started_at: null,
    current_level: 1,
    level_started_at: null,
    synchronized_breaks: false,
    on_break: false,
    break_ends_at: null,
    is_rebuy: false,
    is_reentry: false,
    addon_levels: 0,
    add_on_available: false,
    addon_from_start: false,
    addon_period_started_at: null,
    addon_period_ends_at: null,
    is_bounty: false,
    is_pko: false,
    is_mystery_bounty: false,
    bounty_amount: 0,
    is_multi_day: false,
    is_pinned: false,
    label_as_new: false,
    is_vip_only: false,
    all_in_or_fold: false,
    hide_club_name: false,
    blind_structure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 25, duration: 10 },
      { level: 2, small_blind: 150, big_blind: 300, ante: 25, duration: 10 },
    ],
    clubs: { name: 'Kings Club' },
    arena: { id: CLUB_ID, kind: 'chip_club', asset: 'chips' },
    ...overrides,
  };
}

function renderLobby(entry = `/clubs/${CLUB_ID}/tournaments`) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/tournaments" element={<TournamentLobbyPage />} />
        <Route path="/clubs/:clubId/tournaments" element={<TournamentLobbyPage />} />
      </Routes>
    </MemoryRouter>
  );
}

/**
 * Freeze countdown ticks and exclude the retired Play Circuit surface marker
 * (`data-arena-surface=play`, removed when leaving CasinoSurfaceHeader per
 * tests/unit/cinematicRouteFamilies.test.ts).
 */
function normalizePin(pin: ReturnType<typeof surfacePin>) {
  const scrub = (s: string) => s.replace(/\b\d+h \d+m(?:\s+\d+s)?\b/g, '<countdown>');
  return {
    ...pin,
    text: scrub(pin.text),
    money: {
      ...pin.money,
      figures: pin.money.figures.map(scrub),
      hooks: pin.money.hooks.filter((h) => h !== 'data-arena-surface=play'),
    },
  };
}

describe('TournamentLobbyPage is pinned before its frames move (L1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    fixture.user = { id: 'viewer-001' };
    fixture.activeRows = [];
    fixture.activeError = null;
    fixture.registeredIds = [];
    fixture.unionId = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('populated lobby preserves metrics, filters, and tournament card figures', async () => {
    fixture.activeRows = [sampleTournament()];
    const { container } = renderLobby();
    await screen.findByText('Kings Sunday Major');
    expect(normalizePin(surfacePin(container))).toMatchSnapshot();
  });

  it('empty standalone club lobby preserves Nothing Scheduled and Create Tournament link', async () => {
    fixture.activeRows = [];
    const { container } = renderLobby();
    await screen.findByText('Nothing Scheduled');
    expect(normalizePin(surfacePin(container))).toMatchSnapshot();
  });

  it('error state preserves Tournament List Unavailable and Retry control', async () => {
    fixture.activeError = { message: 'database unavailable' };
    const { container } = renderLobby();
    await screen.findByText('Tournament List Unavailable');
    expect(normalizePin(surfacePin(container))).toMatchSnapshot();
  });
});
