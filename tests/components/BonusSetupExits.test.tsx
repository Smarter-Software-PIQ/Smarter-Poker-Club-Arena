/**
 * A WON GAME IS PLAYED BEFORE THE PLAYER LEAVES (owner ruling 2026-12-22).
 *
 * Dan, verbatim: "just don't give them the option to not play, they have to
 * play the game in order to leave the page". Until that day the setup's own
 * exits (Spin The Wheel, Buy More, Earn Diamonds) let go of the page's hold and
 * left with the won game unplayed (review 2026-09-22), and the back link and
 * the tabs were open whenever the award was still loading, had no ticket, or
 * was refused.
 *
 * Now a page that owes a game prints no exit at all and holds every other way
 * out (the footer, the header, the back button): pinned here for Plinko and
 * Crash with the real guard and a real router, and for Donkey Cross and Mines
 * in DiamondChoiceExits.test.tsx. The one release is a game that cannot be
 * played right now (the maintenance break): the page says so plainly, lets the
 * player go, and reads again by itself. A player with no game owed leaves as
 * before, through the page's own leave(to).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import BonusSetup from '../../src/components/games/BonusSetup';
import DiamondPlinkoPage from '../../src/pages/DiamondPlinkoPage';
import DiamondCrashPage from '../../src/pages/DiamondCrashPage';
import { PLINKO_TABLES } from '../../src/utils/diamondBonusPayout';

const backend = vi.hoisted(() => ({
  getState: vi.fn(),
  commit: vi.fn(),
  latest: vi.fn(),
  crashHistory: vi.fn(),
  crashSettle: vi.fn(),
  start: vi.fn(),
  awardState: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../../src/services/DiamondGamesService', () => ({
  default: backend,
  normaliseCrash: (raw: unknown) => raw,
}));
vi.mock('../../src/services/DiamondBonusService', async (original) => ({
  ...(await original<typeof import('../../src/services/DiamondBonusService')>()),
  DiamondBonusService: { start: backend.start, plinkoProgress: async () => null },
}));
vi.mock('../../src/services/WheelBonusEntryService', async (original) => ({
  ...(await original<typeof import('../../src/services/WheelBonusEntryService')>()),
  WheelBonusEntryService: { state: backend.awardState },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'player-a' } }),
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/HapticService', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../../src/services/SoundService', () => ({
  soundService: { playSpinStart: vi.fn(), playSpinMultiplierResult: vi.fn() },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => backend.toast }));
vi.mock('../../src/hooks/useMeasuredWidth', () => ({ useMeasuredWidth: () => [null, 320] }));
vi.mock('../../src/hooks/useGameFloor', () => ({
  useGameFloor: () => ({ floor: null, refresh: vi.fn() }),
}));
vi.mock('../../src/components/plinko/PlinkoBoard', () => ({ default: () => null }));
vi.mock('../../src/components/crash/CrashCurve', () => ({ default: () => null }));
vi.mock('../../src/components/common/PageSkeleton', () => ({ default: () => null }));
vi.mock('../../src/components/wheel/WheelWinReveal', () => ({ WheelWinReveal: () => null }));
vi.mock('../../src/components/games/DiamondSpinsTabs', () => ({ default: () => null }));
vi.mock('../../src/components/games/SealedPrize', () => ({ default: () => null }));
vi.mock('../../src/components/games/FloorFeed', () => ({ default: () => null }));

const CLUB = '00000000-0000-0000-0000-000000000003';
const AWARD_ID = '00000000-0000-0000-0000-000000000077';
const BLOCKED = 'Play Your Bonus Game To Continue.';
/** A way out that is not the page's own: the footer, the header, a deep link. */
function OutsideExit() {
  const navigate = useNavigate();
  return <button onClick={() => navigate('/marketplace')}>Outside Exit</button>;
}
const OWN_EXITS = ['Buy More', 'Earn Diamonds', 'Spin The Wheel', '‹ Diamond Spins'];
const PLINKO_STATE = {
  available: true,
  frozen: false,
  tables: [
    {
      name: 'Diamond',
      version: 5,
      multipliers_cents: PLINKO_TABLES[5].multipliersCents,
      max_multiplier_cents: 2000,
    },
    {
      name: 'Super',
      version: 4,
      multipliers_cents: PLINKO_TABLES[4].multipliersCents,
      max_multiplier_cents: 2000,
    },
  ],
  bets: [{ bet_diamonds: 200, cap_cents: 2000, playable: true }],
  config: { max_rounds_per_player_per_day: 500 },
  player: { spendable: 0, is_member: true, rounds_today: 0, seconds_until_next: 0 },
};
const CRASH_STATE = {
  available: true,
  frozen: false,
  tables: [],
  open_round: null,
  config: {
    diamonds_per_chip: 100,
    max_multiplier_cents: 100000,
    growth_k: 0.12,
    max_rounds_per_player_per_day: 500,
    purchased_only: false,
  },
  bets: [{ bet_diamonds: 200, cap_cents: 2000, playable: true }],
  player: {
    is_member: true,
    diamonds: 0,
    spendable: 0,
    member_chips: 5,
    rounds_today: 1,
    diamonds_today: 100,
    seconds_until_next: 0,
  },
};
type Page = 'plinko' | 'crash';
/** A Super award from the wheel: 200 diamonds funded from a 100-diamond spin, and no diamonds of the player's own. */
const won = (page: Page) =>
  backend.awardState.mockImplementation(async () => ({
    enabled: true,
    award: {
      id: AWARD_ID,
      game: page,
      base_diamonds: 200,
      entry_diamonds: 100,
      boost_multiplier: 2,
      status: 'pending',
    },
    gameState: page === 'plinko' ? PLINKO_STATE : CRASH_STATE,
    quote: { guarantee: 'super', minimumPayoutChips: 1, mode: null, plinkoTable: 4 },
  }));
/** The plate the player presses on screen two: nothing presses it for them (R1). */
const PLATE: Record<Page, string> = { plinko: 'Drop One', crash: 'Start 200' };
/** Plinko's screen two: the drop value is the player's choice (R6). */
const chooseDrops = async (page: Page) => {
  if (page !== 'plinko') return;
  fireEvent.click(screen.getByRole('button', { name: '20 Diamonds Per Drop, 10 Drops' }));
  await settle();
};
const settle = async () => {
  for (let i = 0; i < 6; i++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
};
const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
};
const mount = async (page: Page) => {
  render(
    <MemoryRouter initialEntries={[`/clubs/${CLUB}/${page}`]}>
      <OutsideExit />
      <Routes>
        <Route
          path={`/clubs/:clubId/${page}`}
          element={page === 'plinko' ? <DiamondPlinkoPage /> : <DiamondCrashPage />}
        />
        <Route path="/marketplace" element={<h1>Marketplace Page</h1>} />
        <Route path="/clubs/:clubId/earn-diamonds" element={<h1>Earn Diamonds Page</h1>} />
        <Route path="/clubs/:clubId/wheel" element={<h1>Wheel Page</h1>} />
        <Route path="/clubs/:clubId/diamond-games" element={<h1>Diamond Spins Page</h1>} />
      </Routes>
    </MemoryRouter>
  );
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Page Help' }));
};
/** Double Diamonds is retired (Dan 2026-10-16): a won game never asks first. */
const noOffer = () =>
  expect(screen.queryByRole('dialog', { name: 'Double Your Diamonds' })).toBeNull();
const blocked = () =>
  screen.queryByText(BLOCKED) !== null ||
  backend.toast.error.mock.calls.some(([message]) => message === BLOCKED);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
  backend.getState
    .mockReset()
    .mockImplementation(async (_club: string, game: string) =>
      game === 'crash' ? CRASH_STATE : PLINKO_STATE
    );
  let dealt = 0;
  backend.commit.mockReset().mockImplementation(async () => {
    dealt += 1;
    return {
      ok: true,
      commit_id: `00000000-0000-0000-0000-${String(dealt).padStart(12, '0')}`,
      server_seed_hash: dealt.toString(16).padStart(64, 'a'),
    };
  });
  backend.latest.mockReset().mockResolvedValue(null);
  backend.crashHistory.mockReset().mockResolvedValue([]);
  backend.crashSettle.mockReset().mockReturnValue(new Promise(() => {}));
  // A start stays out unless a test answers it.
  backend.start.mockReset().mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(['plinko', 'crash'] as const)('%s: a won game holds every exit', (page) => {
  it('prints no exit of its own and holds every other way out while the award waits', async () => {
    won(page);
    await mount(page);
    noOffer();
    await chooseDrops(page);
    expect(screen.getByRole('button', { name: PLATE[page] })).toBeEnabled();
    for (const exit of OWN_EXITS) expect(screen.queryByRole('button', { name: exit })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Outside Exit' }));
    await settle();
    expect(blocked()).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Marketplace Page' })).toBeNull();
    await advance(10_000);
    // Holding the page never starts the game for the player (R1).
    expect(backend.start).not.toHaveBeenCalled();
  });

  it('holds before the player has chosen anything: the hold begins with the award', async () => {
    won(page);
    await mount(page);
    fireEvent.click(screen.getByRole('button', { name: 'Outside Exit' }));
    await settle();
    expect(blocked()).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Marketplace Page' })).toBeNull();
  });

  it('keeps holding, with no exit on screen, while the start is out', async () => {
    won(page);
    await mount(page);
    await chooseDrops(page);
    fireEvent.click(screen.getByRole('button', { name: PLATE[page] }));
    await settle();
    expect(backend.start).toHaveBeenCalledTimes(1);
    for (const exit of OWN_EXITS) expect(screen.queryByRole('button', { name: exit })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Outside Exit' }));
    await settle();
    expect(blocked()).toBe(true);
    expect(screen.queryByRole('heading', { name: 'Marketplace Page' })).toBeNull();
  });

  it('says plainly when the game cannot be played, lets the player go, and reads again by itself', async () => {
    const paused = { ...(page === 'plinko' ? PLINKO_STATE : CRASH_STATE), frozen: true };
    backend.getState.mockReset().mockResolvedValue(paused);
    backend.awardState.mockImplementation(async () => ({
      enabled: true,
      award: {
        id: AWARD_ID,
        game: page,
        base_diamonds: 200,
        entry_diamonds: 100,
        boost_multiplier: 2,
        status: 'pending',
      },
      gameState: paused,
      quote: { guarantee: 'super', minimumPayoutChips: 1, mode: null, plinkoTable: 4 },
    }));
    await mount(page);
    expect(screen.getByText('Paused For The Maintenance Break')).toBeInTheDocument();
    expect(
      screen.getByText('Your Game Is Saved And Opens By Itself As Soon As It Can Be Played.')
    ).toBeInTheDocument();
    // Never trapped on a game that cannot start: the way out is back.
    expect(screen.getByRole('button', { name: '‹ Diamond Spins' })).toBeInTheDocument();
    const reads = backend.awardState.mock.calls.length;
    await advance(15_500);
    expect(backend.awardState.mock.calls.length).toBeGreaterThan(reads);
    // The break ends: the same page holds again without anyone touching it.
    won(page);
    backend.getState.mockReset().mockResolvedValue(page === 'plinko' ? PLINKO_STATE : CRASH_STATE);
    await advance(15_500);
    expect(screen.queryByText('Paused For The Maintenance Break')).toBeNull();
    expect(screen.queryByRole('button', { name: '‹ Diamond Spins' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Outside Exit' }));
    await settle();
    expect(blocked()).toBe(true);
    expect(backend.start).not.toHaveBeenCalled();
  });

  it('leaves freely when no game is owed', async () => {
    backend.awardState.mockResolvedValue({
      enabled: true,
      award: null,
      gameState: null,
      quote: null,
    });
    await mount(page);
    fireEvent.click(screen.getAllByRole('button', { name: 'Spin The Wheel' })[0]);
    await settle();
    expect(screen.getByRole('heading', { name: 'Wheel Page' })).toBeInTheDocument();
    expect(blocked()).toBe(false);
  });
});

describe('BonusSetup leaves only through the page', () => {
  const budget = {
    base: 200,
    doubled: false,
    denomination: 20,
    award: { id: AWARD_ID, entryDiamonds: 100, boostMultiplier: 2 },
  };
  function Fixture(props: {
    disabled: boolean;
    entryReady?: boolean;
    held?: boolean;
    leave: (to: string) => void;
  }) {
    return (
      <MemoryRouter>
        <BonusSetup
          budget={props.entryReady === false ? { ...budget, award: undefined } : budget}
          onChange={() => {}}
          diamonds={0}
          game="mines"
          clubId="shark-club"
          entryReady={props.entryReady}
          disabled={props.disabled}
          held={props.held}
          leave={props.leave}
        />
      </MemoryRouter>
    );
  }
  const setup = (props: {
    disabled: boolean;
    entryReady?: boolean;
    held?: boolean;
    leave: (to: string) => void;
  }) => render(<Fixture {...props} />);

  it('prints no exit at all while the page holds a won game', () => {
    const leave = vi.fn();
    const view = setup({ disabled: false, held: true, leave });
    for (const exit of ['Buy More', 'Earn Diamonds', 'Spin The Wheel'])
      expect(screen.queryByRole('button', { name: exit })).toBeNull();
    view.unmount();
    setup({ disabled: false, held: true, entryReady: false, leave });
    for (const exit of ['Buy More', 'Earn Diamonds', 'Spin The Wheel'])
      expect(screen.queryByRole('button', { name: exit })).toBeNull();
    expect(leave).not.toHaveBeenCalled();
  });

  it('sends each exit to its own page', () => {
    const leave = vi.fn();
    const view = setup({ disabled: false, leave });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Buy More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Earn Diamonds' }));
    view.unmount();
    setup({ disabled: false, entryReady: false, leave });
    fireEvent.click(screen.getByRole('button', { name: 'Spin The Wheel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buy More' }));
    expect(leave.mock.calls).toEqual([
      ['/marketplace?tab=diamonds'],
      ['/clubs/shark-club/earn-diamonds'],
      ['/clubs/shark-club/wheel'],
      ['/marketplace?tab=diamonds'],
    ]);
  });

  it('never leaves while the page has disabled it', () => {
    const leave = vi.fn();
    const view = setup({ disabled: true, leave });
    for (const exit of ['Buy More', 'Earn Diamonds']) {
      expect(screen.getByRole('button', { name: exit })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: exit }));
    }
    // A disabled setup asks nothing: no dialog is on screen.
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    setup({ disabled: true, entryReady: false, leave });
    for (const exit of ['Spin The Wheel', 'Buy More']) {
      expect(screen.getByRole('button', { name: exit })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: exit }));
    }
    expect(leave).not.toHaveBeenCalled();
  });
});
