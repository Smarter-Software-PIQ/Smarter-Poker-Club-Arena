/**
 * A WON GAME IS PLAYED BEFORE THE PLAYER LEAVES (owner ruling 2026-12-22).
 *
 * Dan, verbatim: "just don't give them the option to not play, they have to
 * play the game in order to leave the page". On Donkey Cross and Diamond Mines
 * the setup's own exits (Buy More, Earn Diamonds, Spin The Wheel) used to let
 * go of the hold and leave with the won game unplayed (review 2026-09-22).
 *
 * Now a page that owes a game prints no exit at all, and holds every other way
 * out, from the moment the award is read: with nothing started, with a start
 * out, with a saved wager settling and with a round open. The one release is a
 * game that cannot be played right now, which the page says plainly. Plinko
 * and Crash are pinned in BonusSetupExits.test.tsx. The guard and the router
 * are real here; the clock is fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import DiamondChoicePage from '../../src/pages/DiamondChoicePage';
import { CHOICE_MODE } from '../../src/utils/diamondChoiceMath';
import fixtures from '../fixtures/diamond-spins/local-postgres-receipts.json';

const backend = vi.hoisted(() => ({
  state: vi.fn(),
  act: vi.fn(),
  start: vi.fn(),
  rpc: vi.fn(),
  awardState: vi.fn(),
}));
vi.mock('../../src/services/DiamondChoiceService', async (original) => ({
  ...(await original<typeof import('../../src/services/DiamondChoiceService')>()),
  DiamondChoiceService: { state: backend.state, act: backend.act },
  parseChoiceRound: (value: unknown) => value,
}));
vi.mock('../../src/services/DiamondBonusService', async (original) => ({
  ...(await original<typeof import('../../src/services/DiamondBonusService')>()),
  DiamondBonusService: { start: backend.start },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: backend.rpc } }));
vi.mock('../../src/services/WheelBonusEntryService', async (original) => ({
  ...(await original<typeof import('../../src/services/WheelBonusEntryService')>()),
  WheelBonusEntryService: { state: backend.awardState },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'player-a' } }),
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/HapticService', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../../src/components/games/ChoiceScene', () => ({
  default: ({
    phase,
    busy,
    onPick,
  }: {
    phase: string;
    busy: boolean;
    onPick: (i: number) => void;
  }) => (
    <section aria-label={`Scene ${phase}`}>
      <button disabled={busy} onClick={() => onPick(0)}>
        Pick Tile
      </button>
    </section>
  ),
}));
vi.mock('../../src/components/games/SealedPrize', () => ({ default: () => null }));
vi.mock('../../src/components/games/DiamondSpinsTabs', () => ({ default: () => null }));

type Game = 'crossing' | 'mines';
const CLUB = '00000000-0000-0000-0000-000000000003';
const BLOCKED = 'Play Your Bonus Game To Continue.';
/** A way out that is not the page's own: the footer, the header, a deep link. */
function OutsideExit() {
  const navigate = useNavigate();
  return <button onClick={() => navigate('/marketplace')}>Outside Exit</button>;
}
const OWN_EXITS = ['Buy More', 'Earn Diamonds', 'Spin The Wheel', '‹ Diamond Spins'];
const heldAt = async () => {
  for (const exit of OWN_EXITS) expect(screen.queryByRole('button', { name: exit })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Outside Exit' }));
  await settle();
  expect(screen.getByText(BLOCKED)).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Marketplace Page' })).toBeNull();
};
const state = (game: Game, diamonds: number) => ({
  ok: true,
  available: true,
  frozen: false,
  reason: null,
  is_member: true,
  diamonds,
  member_chips: 0,
  diamonds_per_chip: 100,
  bets: [100],
  open_round: null as unknown,
  history: [],
  max_steps: game === 'mines' ? 11 : 12,
  prizes: game === 'mines' ? fixtures.receipts.mines.prizes.slice(0, 11) : Array(12).fill(1),
  rounds_today: 0,
  daily_limit: 500,
  diamonds_today: 0,
  seconds_until_next: 0,
});
/** A wheel award for the game: 100 diamonds funded, 100 spun. */
const award = (game: Game) => ({
  id: '00000000-0000-0000-0000-000000000077',
  game,
  club_id: CLUB,
  base_diamonds: 100,
  entry_diamonds: 100,
  boost_multiplier: 1,
  status: 'pending',
});
const won = (game: Game, diamonds: number) => {
  backend.awardState.mockResolvedValue({
    enabled: true,
    award: award(game),
    gameState: state(game, diamonds),
    quote: {
      guarantee: 'standard',
      minimumPayoutChips: 0.1,
      mode: CHOICE_MODE[game],
      plinkoTable: 5,
    },
  });
  backend.state.mockResolvedValue(state(game, diamonds));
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
const mount = async (game: Game) => {
  render(
    <MemoryRouter initialEntries={[`/clubs/${CLUB}/${game}`]}>
      <OutsideExit />
      <Routes>
        <Route path={`/clubs/:clubId/${game}`} element={<DiamondChoicePage game={game} />} />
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
/** Double Diamonds is retired (Dan 2026-10-16): no offer ever stands in front of the setup. */
const noOffer = () => {
  expect(screen.queryByRole('dialog', { name: 'Double Your Diamonds' })).toBeNull();
  expect(screen.queryByText(/Double Down|Double Your Diamonds|Add The Diamonds/)).toBeNull();
};

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  backend.state.mockReset();
  backend.act.mockReset();
  backend.awardState.mockReset();
  // A start stays out unless a test answers it.
  backend.start.mockReset().mockReturnValue(new Promise(() => {}));
  let dealt = 0;
  backend.rpc.mockReset().mockImplementation(async () => {
    dealt += 1;
    return {
      error: null,
      data: {
        ok: true,
        commit_id: `00000000-0000-0000-0000-${String(dealt).padStart(12, '0')}`,
        server_seed_hash: dealt.toString(16).padStart(64, 'a'),
      },
    };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(['mines', 'crossing'] as const)('%s: a won game holds every exit', (game) => {
  it('prints no exit and holds the player while the won award waits, whatever their wallet', async () => {
    won(game, 40);
    await mount(game);
    noOffer();
    // The award is funded, so a short wallet changes nothing about starting it.
    expect(screen.queryByText(/More Diamonds/)).toBeNull();
    expect(
      screen.getByRole('button', { name: game === 'mines' ? 'Pick Tile' : 'Start Round' })
    ).toBeEnabled();
    await heldAt();
    // Holding the page never starts the game for the player (R1).
    await advance(10000);
    expect(backend.start).not.toHaveBeenCalled();
  });

  it('says plainly when the game cannot be played, and lets the player go', async () => {
    const paused = { ...state(game, 10000), frozen: true };
    backend.awardState.mockResolvedValue({
      enabled: true,
      award: award(game),
      gameState: paused,
      quote: {
        guarantee: 'standard',
        minimumPayoutChips: 0.1,
        mode: CHOICE_MODE[game],
        plinkoTable: 5,
      },
    });
    backend.state.mockResolvedValue(paused);
    await mount(game);
    expect(screen.getByText('Paused For The Maintenance Break')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '‹ Diamond Spins' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Outside Exit' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'Marketplace Page' })).toBeInTheDocument();
    expect(backend.start).not.toHaveBeenCalled();
  });
});

describe('money in flight keeps the exits shut', () => {
  it('while a start is out, no exit is on screen and the page holds the player', async () => {
    won('mines', 10000);
    await mount('mines');
    noOffer();

    fireEvent.click(screen.getByRole('button', { name: 'Pick Tile' }));
    await settle();
    expect(backend.start).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-page-help');
    await heldAt();
  });

  it('while a saved wager settles, no exit is on screen and the page holds the player', async () => {
    won('crossing', 10000);
    sessionStorage.setItem(
      `diamond-spins-pending:player-a:${CLUB}:crossing`,
      JSON.stringify({
        clubId: CLUB,
        game: 'crossing',
        mode: CHOICE_MODE.crossing,
        budget: {
          base: 100,
          doubled: false,
          denomination: 10,
          award: { id: award('crossing').id, entryDiamonds: 100, boostMultiplier: 1 },
        },
        commitId: '00000000-0000-0000-0000-0000000000aa',
        serverSeedHash: 'f'.repeat(64),
        seed: 'saved-seed',
        maxSteps: 12,
      })
    );
    await mount('crossing');
    expect(backend.start).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Settling')).toBeInTheDocument();
    // The page says it is looking after the round by itself.
    expect(screen.getByText('Resuming Your Game')).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveAttribute('data-page-help');
    await heldAt();
  });

  it('while a round is open, the setup and its exits are not on screen at all', async () => {
    backend.awardState.mockResolvedValue({
      enabled: true,
      award: null,
      gameState: null,
      quote: null,
    });
    backend.state.mockResolvedValue({
      ...state('mines', 10000),
      open_round: {
        ...fixtures.receipts.mines,
        status: 'open',
        picked: [],
        proof: null,
        payout_chips: 0,
      },
    });
    await mount('mines');
    expect(screen.getByRole('region', { name: 'Scene open' })).toBeInTheDocument();
    await heldAt();
  });
});
