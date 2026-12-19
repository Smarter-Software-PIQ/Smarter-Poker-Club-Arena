/**
 * AN ANONYMOUS TABLE'S JACKPOT SURFACES SHOW WHAT THE RPC RETURNS, AND NOTHING
 * KEYED BY USER ID (2026-12-03).
 *
 * fn_bbj_hand_detail / fn_poker_diamond_jackpot_hand_detail and
 * fn_bbj_recent_hits now name every player of an anonymous hand by seat with
 * no avatar or player number (migration 20261203061556). Two things on the
 * client still read the user id and could say who a seat was:
 *   - the viewer's note markers in the hand drilldown (keyed by user id);
 *   - the generated monogram on a recent hit, whose colour is seeded by its
 *     seed: seeded by the user id it is the same signature on every hit and
 *     at every ordinary table.
 * Both are off for an anonymous hand and unchanged for an ordinary one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const io = vi.hoisted(() => ({
  rpc: vi.fn(),
  noteOptions: [] as Array<{ anonymous?: boolean } | undefined>,
  seeds: [] as Array<[string, string]>,
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => io.rpc(...args),
    channel: () => {
      const c = { on: () => c, subscribe: () => c };
      return c;
    },
    removeChannel: vi.fn(),
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useNoteMarkerLookup', () => ({
  useNoteMarkerLookup: (options?: { anonymous?: boolean }) => {
    io.noteOptions.push(options);
    return () => (options?.anonymous ? null : 'red');
  },
}));
vi.mock('../../src/utils/avatarGenerator', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/avatarGenerator')>();
  return {
    ...real,
    getAvatarWithFallback: (url: string | null, seed: string, name: string, px?: number) => {
      io.seeds.push([seed, name]);
      return real.getAvatarWithFallback(url, seed, name, px);
    },
  };
});

import { BBJHandDetail } from '../../src/components/bbj/BBJHandDetail';
import { BBJRecentHits } from '../../src/components/bbj/BBJRecentHits';

const DAN = 'b0000000-0000-0000-0000-000000000001';
const WOO = 'b0000000-0000-0000-0000-000000000002';

function detail(anonymous: boolean) {
  const name = (seat: number, real: string) => (anonymous ? `Player ${seat}` : real);
  return {
    handAvailable: true,
    anonymousTable: anonymous,
    kind: 'main',
    handNumber: 10,
    playedAt: '2026-12-03T10:00:00Z',
    gameVariant: 'nlh',
    smallBlind: 1,
    bigBlind: 2,
    potSize: 100,
    rakeAmount: 0,
    bbjAmount: 0,
    buttonSeat: 2,
    board: [],
    extraBoards: [],
    players: [
      {
        userId: DAN,
        username: name(2, 'DanTheMan'),
        playerNumber: anonymous ? null : '7',
        avatarUrl: null,
        seat: 2,
        stack: 50,
        cards: null,
      },
      {
        userId: WOO,
        username: name(5, 'WooWoo'),
        playerNumber: anonymous ? null : '8',
        avatarUrl: null,
        seat: 5,
        stack: 50,
        cards: null,
      },
    ],
    actions: [],
    winners: [{ userId: WOO, amount: 100 }],
    showdown: [],
    pots: [],
    jackpot: {
      payoutId: 'pay-1',
      kind: 'main',
      total: 100,
      badBeatUserId: DAN,
      handWinnerUserId: WOO,
      recipients: [
        {
          userId: DAN,
          name: name(2, 'DanTheMan'),
          playerNumber: anonymous ? null : '7',
          amount: 50,
          role: 'bad_beat',
        },
        {
          userId: WOO,
          name: name(5, 'WooWoo'),
          playerNumber: anonymous ? null : '8',
          amount: 25,
          role: 'hand_winner',
        },
      ],
    },
  };
}

afterEach(() => {
  cleanup();
  io.rpc.mockReset();
  io.noteOptions.length = 0;
  io.seeds.length = 0;
});

describe('jackpot hand drilldown', () => {
  it('turns the note markers off for an anonymous hand and shows only seat names', async () => {
    io.rpc.mockResolvedValue({ data: detail(true), error: null });
    const { container } = render(
      <BBJHandDetail payoutId="pay-1" onBack={() => {}} currentUserId={WOO} />
    );
    await waitFor(() => expect(screen.getAllByText('Player 2').length).toBeGreaterThan(0));
    expect(io.noteOptions.length).toBeGreaterThan(0);
    expect(io.noteOptions.every((o) => o?.anonymous === true)).toBe(true);
    expect(container.textContent).not.toMatch(/DanTheMan|WooWoo|ID:/);
  });

  it('keeps the note markers for an ordinary hand', async () => {
    io.rpc.mockResolvedValue({ data: detail(false), error: null });
    render(<BBJHandDetail payoutId="pay-1" onBack={() => {}} currentUserId={WOO} />);
    await waitFor(() => expect(screen.getAllByText('DanTheMan').length).toBeGreaterThan(0));
    expect(io.noteOptions.some((o) => o?.anonymous === true)).toBe(false);
  });
});

describe('recent jackpot hits', () => {
  const hit = (id: string, name: string) => ({
    payout_id: id,
    awarded_at: '2026-12-03T10:00:00Z',
    hand_number: 10,
    total_payout: 100,
    bad_beat_user_id: DAN,
    bad_beat_player_number: null,
    bad_beat_avatar_url: null,
    bad_beat_name: name,
    bad_beat_hand: 'Four of a Kind',
    bad_beat_amount: 50,
    bad_beat_cards: null,
    hand_winner_name: 'Player 5',
    hand_winner_hand: 'Straight Flush',
    hand_winner_amount: 25,
    hand_winner_cards: null,
    board: [],
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    table_player_count: 2,
    recipients: [],
    total_hits: 2,
    kind: 'main',
  });

  it('never seeds an anonymous hit monogram with the player id', async () => {
    io.rpc.mockResolvedValue({
      data: [hit('pay-anon', 'Player 2'), hit('pay-open', 'DanTheMan')],
      error: null,
    });
    render(<BBJRecentHits poolId="pool-1" />);
    await waitFor(() => expect(screen.getAllByText('DanTheMan').length).toBeGreaterThan(0));
    expect(screen.getAllByText('Player 2').length).toBeGreaterThan(0);
    const seedsFor = (name: string) =>
      new Set(io.seeds.filter(([, n]) => n === name).map(([s]) => s));
    expect([...seedsFor('Player 2')]).toEqual(['pay-anon']);
    expect([...seedsFor('DanTheMan')]).toEqual([DAN]);
  });
});
