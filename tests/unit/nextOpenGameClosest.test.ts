import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import {
  findClosestOpenGame,
  pickClosestOpenGame,
  type WhenFullGameRow,
} from '../../src/lib/nextOpenGame';

/** Play Again leads to the closest game, never a dearer one or another club's (Dan 2026-12-30). */
const origin: WhenFullGameRow = {
  id: 'done',
  status: 'COMPLETED',
  format_contract: 'spin-v1',
  club_id: 'c',
  union_id: 'u',
  buy_in_amount: 5,
  game_type: 'nlh',
  max_players: 3,
};
const open = (id: string, over: Partial<WhenFullGameRow> = {}): WhenFullGameRow => ({
  ...origin,
  id,
  status: 'REGISTERING',
  current_players: 0,
  created_at: '2026-12-30T12:00:00Z',
  ...over,
});

describe('the closest open game', () => {
  it.each([
    ['another club', { club_id: 'x' }],
    ['another union', { union_id: null }],
    ['a dearer game', { buy_in_amount: 10 }],
    ['a cheaper game', { buy_in_amount: 1 }],
    ['another format', { format_contract: 'sng-v1' }],
    ['a satellite', { satellite_target_id: 't' }],
    ['a full game', { current_players: 3 }],
    ['a started game', { status: 'RUNNING' }],
  ])('is never %s', (_name, over) => {
    expect(pickClosestOpenGame(origin, [open('no', over)])).toBeNull();
  });

  it('keeps the seats first, then the game, then the longest wait', () => {
    const plo = open('plo', { game_type: 'plo4' });
    const older = open('older', { game_type: 'plo5', created_at: '2026-12-30T11:00:00Z' });
    expect(pickClosestOpenGame(origin, [plo, older])?.id).toBe('older');
    expect(pickClosestOpenGame(origin, [older, open('same')])?.id).toBe('same');
  });

  it('a failed read answers null so the caller shows the list', async () => {
    await expect(
      findClosestOpenGame(origin, async () => {
        throw new Error('offline');
      })
    ).resolves.toBeNull();
  });
});
