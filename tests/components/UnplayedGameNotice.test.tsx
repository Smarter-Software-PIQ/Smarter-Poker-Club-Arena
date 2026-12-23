/**
 * THE PLAYER IS TOLD WHAT THE 24-HOUR RULE PAID (owner ruling 2026-12-22: a
 * won game left unplayed for a day is settled by the server at 1.5x its spin,
 * in chips). The notice prints only what the server states, mends its own
 * read, and until the server's reading door is installed it sends nothing and
 * shows nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/wheel/WheelPrizeArt', () => ({
  WheelPrizeArt: ({ segment }: { segment: { game?: string } }) => <i data-art={segment.game} />,
}));

import UnplayedGameNotice from '../../src/components/games/UnplayedGameNotice';
import {
  UNPLAYED_NOTICE_DOOR,
  UnplayedGameService,
  parseUnplayedSettlements,
  unplayedNoticeCopy,
  type UnplayedSettlement,
} from '../../src/services/UnplayedGameService';

const CLUB = 'c1000000-0000-4000-8000-000000000001';
const row = {
  id: 'a1000000-0000-4000-8000-000000000001',
  kind: 'award',
  game: 'plinko',
  outcome: 'paid',
  paid_chips: 1.5,
  paid_diamonds: 0,
  won_at: '2026-12-21T18:00:00Z',
  settled_at: '2026-12-22T18:00:00Z',
};
const notice: UnplayedSettlement = {
  id: row.id,
  kind: 'award',
  game: 'plinko',
  outcome: 'paid',
  paidChips: 1.5,
  paidDiamonds: 0,
  wonAt: row.won_at,
  settledAt: row.settled_at,
};
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
beforeEach(() => {
  vi.useFakeTimers();
  rpc.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the server answer is verified, never guessed', () => {
  it('reads a settlement exactly as the server states it', () => {
    expect(parseUnplayedSettlements({ ok: true, notices: [row] })).toEqual([notice]);
    expect(parseUnplayedSettlements({ ok: true, notices: [] })).toEqual([]);
  });
  it.each([
    ['a refusal', { ok: false, error: 'No' }],
    ['no list', { ok: true }],
    ['an unknown game', { ok: true, notices: [{ ...row, game: 'slots' }] }],
    ['a negative credit', { ok: true, notices: [{ ...row, paid_chips: -1 }] }],
    ['a credit that is not a number', { ok: true, notices: [{ ...row, paid_chips: 'lots' }] }],
    ['a voided row', { ok: true, notices: [{ ...row, outcome: 'voided' }] }],
    ['an unknown kind', { ok: true, notices: [{ ...row, kind: 'gift' }] }],
    ['an id that is not one', { ok: true, notices: [{ ...row, id: 'x' }] }],
  ])('throws on %s', (_what, answer) => {
    expect(() => parseUnplayedSettlements(answer)).toThrow(
      'The Unplayed Game Notices Could Not Be Verified'
    );
  });
});

describe('the sentence the player reads', () => {
  it('names the game, what happened to it and what was credited', () => {
    expect(unplayedNoticeCopy(notice)).toBe('Your Unplayed Diamond Plinko Paid 1.5x: 1.50 Chips');
    expect(
      unplayedNoticeCopy({
        ...notice,
        kind: 'round',
        game: 'crossing',
        outcome: 'finished',
        paidChips: 12,
      })
    ).toBe('Your Unfinished Donkey Cross Was Finished For You: 12.00 Chips');
    expect(
      unplayedNoticeCopy({
        ...notice,
        kind: 'card',
        game: 'cards',
        outcome: 'finished',
        paidChips: 0,
        paidDiamonds: 150,
      })
    ).toBe('Your Unfinished Diamond Cards Was Finished For You: 150 Diamonds');
  });
});

describe('until the server door is installed', () => {
  it('sends nothing and shows nothing', async () => {
    expect(UNPLAYED_NOTICE_DOOR).toBeNull();
    render(<UnplayedGameNotice clubId={CLUB} />);
    await tick(0);
    expect(rpc).not.toHaveBeenCalled();
    expect(document.querySelector('[data-unplayed-notice]')).toBeNull();
    expect(await UnplayedGameService.unseen(CLUB)).toEqual([]);
  });
});

describe('with settlements to show', () => {
  it('prints one row for each, and takes them down when the player has read them', async () => {
    const unseen = vi
      .spyOn(UnplayedGameService, 'unseen')
      .mockResolvedValue([notice, { ...notice, id: 'a2', game: 'mines', paidChips: 3 }]);
    const acknowledge = vi.spyOn(UnplayedGameService, 'acknowledge').mockResolvedValue();
    render(<UnplayedGameNotice clubId={CLUB} />);
    await tick(0);
    expect(unseen).toHaveBeenCalledWith(CLUB);
    expect(screen.getByRole('region', { name: 'Unplayed Games Paid' })).toBeInTheDocument();
    expect(
      screen.getByText('Your Unplayed Diamond Plinko Paid 1.5x: 1.50 Chips')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Your Unplayed Diamond Mines Paid 1.5x: 3.00 Chips')
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Got It' }));
    expect(acknowledge).toHaveBeenCalledWith(CLUB, [notice.id, 'a2']);
    expect(document.querySelector('[data-unplayed-notice]')).toBeNull();
  });

  it('reads again by itself after a failed read, and shows nothing meanwhile', async () => {
    const unseen = vi
      .spyOn(UnplayedGameService, 'unseen')
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue([notice]);
    render(<UnplayedGameNotice clubId={CLUB} />);
    await tick(0);
    expect(document.querySelector('[data-unplayed-notice]')).toBeNull();
    expect(screen.queryByText(/Retry|Refresh|Reload/)).toBeNull();
    await tick(1000);
    expect(unseen).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText('Your Unplayed Diamond Plinko Paid 1.5x: 1.50 Chips')
    ).toBeInTheDocument();
  });
});
