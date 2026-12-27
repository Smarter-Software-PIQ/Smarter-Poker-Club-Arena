import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: unknown) => ({ abortSignal: () => Promise.resolve(rpc(name, args)) }),
    from: () => ({
      select: () => ({
        in: () => ({
          abortSignal: () => Promise.resolve({ data: [], error: null }),
        }),
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
        }),
      }),
    }),
  },
}));
vi.mock('../../src/services/SoundService', () => ({
  soundService: {
    playDeal: vi.fn(),
    playCommunityCard: vi.fn(),
    playChips: vi.fn(),
    playRaise: vi.fn(),
    playCheck: vi.fn(),
    playFold: vi.fn(),
    playAllIn: vi.fn(),
    playDiscard: vi.fn(),
    playShowdown: vi.fn(),
    playWin: vi.fn(),
    playPotCollect: vi.fn(),
    setMasterVolume: vi.fn(),
  },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: null }) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import ChipReviewPage from '../../src/pages/ChipReviewPage';

const CASE = 'ab1db8c4-7ba8-4b56-b1cf-e1b02c4ade6e';
let status = 'pending';
let currentAssociation: unknown = undefined;
let currentHandReplay: unknown = undefined;

const row = () => ({
  ...{ success: true, case_id: CASE, club_id: CASE, club_name: 'Kings Club', table_name: 'PLO5' },
  ...{ loser_id: 'a', loser: 'Shawn954', winner_id: 'b', winner: 'hbre3zy', amount: 22.69 },
  ...{ promo_before: 23, held: 1.5, created_at: '2026-12-25T08:58:06Z', status, decided_at: null },
  between_them: [{ case_id: 'c', created_at: '2026-12-25T08:50:44Z', loser_id: 'b', amount: 4.62 }],
  ...(currentAssociation !== undefined ? { association: currentAssociation } : {}),
  ...(currentHandReplay !== undefined ? { hand_replay: currentHandReplay } : {}),
});
const open = () =>
  render(
    <MemoryRouter initialEntries={[`/chip-review/${CASE}`]}>
      <Routes>
        <Route path="/chip-review/:caseId" element={<ChipReviewPage />} />
      </Routes>
    </MemoryRouter>
  );
const calls = (name: string) => rpc.mock.calls.filter(([n]) => n === name);

beforeEach(() => {
  status = 'pending';
  currentAssociation = undefined;
  currentHandReplay = undefined;
  rpc.mockReset();
  rpc.mockImplementation((name: string) => {
    if (name === 'fn_ca_chip_dump_review') return { data: row(), error: null };
    status = name === 'fn_ca_chip_dump_confirm' ? 'confirmed' : 'released';
    return { data: { success: true, case_id: CASE }, error: null };
  });
});

describe('the chip dump review', () => {
  it('says who lost what to whom, and links their other hands directly to the replayer', async () => {
    open();
    expect(await screen.findByText(/Shawn954 Lost/)).toHaveTextContent(
      'Shawn954 Lost 22.69 Promo Chips To hbre3zy'
    );
    expect(screen.getByText(/hbre3zy Lost 4.62/)).toBeInTheDocument();
    const replayOther = screen.getByRole('link', { name: 'Replay Hand' });
    expect(replayOther).toHaveAttribute('href', '/chip-review/c');
  });

  it('shows Friends and Referrals association and embeds the Hand Replayer with both hands', async () => {
    currentAssociation = {
      associated: true,
      friends_associated: false,
      referrals_associated: true,
      friends: 'No',
      referrals: 'Yes, Both Referred By Megannicole (Invite SP5JPBK)',
      summary: 'ASSOCIATED BY REFERRAL (Both Referred By Megannicole, Invite SP5JPBK)',
      items: ['Yes, Both Referred By Megannicole (Invite SP5JPBK)'],
    };
    currentHandReplay = {
      row: {
        id: '55bde28e-fc81-4dd9-8360-afae104e0b46',
        hand_number: 63388169,
        game_variant: 'plo5',
        small_blind: 0.1,
        big_blind: 0.25,
        pot_size: 45.75,
        rake_amount: 0.31,
        button_seat: 1,
        started_at: '2026-12-25T08:56:49.302Z',
        community_cards: ['6c', '6d', 'Kc', '6h', 'Qd'],
        players: [
          { seat: 1, stack: 49.32, userId: 'b', username: 'hbre3zy' },
          { seat: 2, stack: 0, userId: 'a', username: 'Shawn954' },
        ],
        actions: [
          { seat: 1, stage: 'preflop', action: 'sb', amount: 0.1, userId: 'b' },
          { seat: 2, stage: 'preflop', action: 'bb', amount: 0.25, userId: 'a' },
          { seat: 2, stage: 'preflop', action: 'ante', amount: 0.25, dead: true, userId: 'a' },
          { seat: 1, stage: 'preflop', action: 'call', amount: 0.15, userId: 'b' },
          { seat: 2, stage: 'preflop', action: 'raise', amount: 1, userId: 'a' },
          { seat: 1, stage: 'preflop', action: 'raise', amount: 3.2, userId: 'b' },
          { seat: 2, stage: 'preflop', action: 'call', amount: 2.2, userId: 'a' },
          { seat: 2, stage: 'flop', action: 'bet', amount: 6.65, userId: 'a' },
          { seat: 1, stage: 'flop', action: 'call', amount: 6.65, userId: 'b' },
          { seat: 2, stage: 'turn', action: 'all_in', amount: 12.9, userId: 'a' },
          { seat: 1, stage: 'turn', action: 'call', amount: 12.9, userId: 'b' },
        ],
        winners: [{ amount: 45.44, userId: 'b', potIndex: 0, hand: { name: 'Four Of A Kind' } }],
        hole_cards: {
          b: ['Js', '9c', '8d', '6s', '3h'],
          a: ['Ks', 'Ts', 'Td', '9h', '5s'],
        },
        showdown: [
          { seat: 2, mucked: false, user_id: 'a', hand_name: 'Full House', reveal_order: 0 },
          { seat: 1, mucked: false, user_id: 'b', hand_name: 'Four Of A Kind', reveal_order: 1 },
        ],
      },
      private_hole_cards: {
        b: ['Js', '9c', '8d', '6s', '3h'],
        a: ['Ks', 'Ts', 'Td', '9h', '5s'],
      },
      discarded_cards: {},
    };

    open();
    expect(
      await screen.findByText(
        'ASSOCIATED BY REFERRAL (Both Referred By Megannicole, Invite SP5JPBK)'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText('Yes, Both Referred By Megannicole (Invite SP5JPBK)')
    ).toBeInTheDocument();
    expect(await screen.findByText('Hand #63388169')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Replay' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Rundown' })).toBeInTheDocument();
    expect(screen.getAllByText(/Full House/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Four Of A Kind/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('tab', { name: 'Rundown' }));
    expect((await screen.findAllByText('Showdown')).length).toBeGreaterThan(0);
  });

  it('reveals both hands in the replayer even when a player folded before showdown', async () => {
    currentHandReplay = {
      row: {
        id: '11111111-2222-3333-4444-555555555555',
        hand_number: 70001,
        game_variant: 'nlh',
        small_blind: 0.5,
        big_blind: 1,
        pot_size: 46,
        rake_amount: 0,
        button_seat: 1,
        started_at: '2026-12-25T10:00:00.000Z',
        community_cards: ['Ah', 'Kd', '2c', '7s'],
        players: [
          { seat: 1, stack: 2, userId: 'a', username: 'Shawn954' },
          { seat: 2, stack: 48, userId: 'b', username: 'hbre3zy' },
        ],
        actions: [
          { seat: 1, stage: 'preflop', action: 'sb', amount: 0.5, userId: 'a' },
          { seat: 2, stage: 'preflop', action: 'bb', amount: 1, userId: 'b' },
          { seat: 1, stage: 'preflop', action: 'raise', amount: 22, userId: 'a' },
          { seat: 2, stage: 'preflop', action: 'call', amount: 21, userId: 'b' },
          { seat: 2, stage: 'flop', action: 'check', amount: 0, userId: 'b' },
          { seat: 1, stage: 'flop', action: 'check', amount: 0, userId: 'a' },
          { seat: 2, stage: 'turn', action: 'bet', amount: 2, userId: 'b' },
          { seat: 1, stage: 'turn', action: 'fold', amount: 0, userId: 'a' },
        ],
        winners: [{ amount: 46, userId: 'b', potIndex: 0 }],
        hole_cards: {},
        showdown: [],
      },
      private_hole_cards: {
        a: ['7c', '2d'],
        b: ['As', 'Ks'],
      },
      discarded_cards: {},
    };

    open();
    expect(await screen.findByText('Hand #70001')).toBeInTheDocument();
    expect(screen.queryAllByText('Cards Not Recorded')).toHaveLength(0);
    expect(screen.getByText(/Lost 22\.69 · Folded/)).toBeInTheDocument();
  });

  it('renders every board on a Run-It-Twice hand and keeps folded non-anchor cards face up on the felt', async () => {
    currentHandReplay = {
      row: {
        id: 'bafc8d15-174f-41cc-bec1-25e9ce4efbbb',
        hand_number: 63388115,
        game_variant: 'nlh',
        small_blind: 0.05,
        big_blind: 0.1,
        pot_size: 10,
        rake_amount: 0.13,
        button_seat: 1,
        started_at: '2026-12-25T08:49:19.808Z',
        community_cards: ['Th', '2s', '5c', 'Ah', '9s'],
        rit_boards: [['Th', '2s', '5c', 'Ah', '7d']],
        players: [
          { seat: 1, stack: 9.87, userId: 'a', username: 'Shawn954' },
          { seat: 2, stack: 0, userId: 'b', username: 'hbre3zy' },
        ],
        actions: [
          { seat: 1, stage: 'preflop', action: 'sb', amount: 0.05, userId: 'a' },
          { seat: 2, stage: 'preflop', action: 'bb', amount: 0.1, userId: 'b' },
          { seat: 1, stage: 'turn', action: 'bet', amount: 4.9, userId: 'a' },
          { seat: 2, stage: 'turn', action: 'fold', amount: 0, userId: 'b' },
        ],
        winners: [{ amount: 9.87, userId: 'a', potIndex: 0 }],
        hole_cards: {},
        showdown: [],
      },
      private_hole_cards: {
        a: ['8c', '8h'],
        b: ['6h', '3c'],
      },
      discarded_cards: {},
    };

    const { container } = open();
    expect(await screen.findByText('Hand #63388115')).toBeInTheDocument();
    expect(screen.getByText('Board 1')).toBeInTheDocument();
    expect(screen.getByText('Board 2')).toBeInTheDocument();
    // Advance to the final frame where the non-anchor opponent ('b') has folded:
    // their opponent card fan remains rendered on the felt rather than vanishing.
    fireEvent.click(screen.getByRole('button', { name: 'Last Step' }));
    expect(container.querySelector('.seat__cards--opponent.seat__cards--folded')).not.toBeNull();
  });

  it('confirms in one tap and can still be released', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm The Dump' }));
    expect(await screen.findByText(/Confirmed As A Chip Dump/)).toBeInTheDocument();
    expect(calls('fn_ca_chip_dump_confirm')).toEqual([
      ['fn_ca_chip_dump_confirm', { p_case: CASE }],
    ]);
    expect(screen.getByRole('button', { name: 'Release The Chips' })).toBeEnabled();
  });

  it('releases only on the second tap', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Release The Chips' }));
    expect(calls('fn_ca_promo_integrity_release')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Release' }));
    expect(await screen.findByText(/The Chips Were Released/)).toBeInTheDocument();
    expect(calls('fn_ca_promo_integrity_release')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Release|Confirm/ })).toBeNull();
  });

  it('shows a refusal and no buttons to someone who may not decide', async () => {
    rpc.mockImplementation(() => ({
      data: { success: false, error: 'This Review Is Not Available To You' },
      error: null,
    }));
    open();
    expect(await screen.findByText('This Review Is Not Available To You')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: /Confirm/ })).toBeNull());
  });
});
