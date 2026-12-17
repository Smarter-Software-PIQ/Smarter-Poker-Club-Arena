import { describe, expect, it } from 'vitest';
import { tournamentAward } from '../../src/components/motion/rewards';
import { winnerLabel } from '../../src/components/motion/prize';
import { readEvent } from '../../src/components/motion/roster';

describe('Club Arena award films', () => {
  const t = {
    id: 'event-a',
    arena: null,
    prize_pool: 50000,
    payout_structure: [
      { place: 1, percentage: 60 },
      { place: 2, percentage: 40 },
    ],
  };
  it('uses the Rewards amount for first place and only for this tournament', () => {
    const award = tournamentAward(t, t.id, 80);
    expect(winnerLabel(award, t.id)).toBe('30,000 Chips');
    expect(winnerLabel(award, 'event-b')).toBe('');
    const updated = {
      ...t,
      prize_pool: 24000,
      arena: { asset: 'diamonds', is_platform: true, union_id: null },
    };
    expect(winnerLabel(tournamentAward(updated, t.id, 80), t.id)).toBe('14,400 Diamonds');
  });
  it('does not announce an unconfirmed prize', () => {
    for (const change of [
      { satellite_target_id: 'qualifier' },
      { bubble_protection: true },
      { payout_structure: [] },
    ]) {
      expect(winnerLabel(tournamentAward({ ...t, ...change }, t.id, null), t.id)).toBe('');
    }
  });
  it('keeps all nine identities attached to their actual stacks', () => {
    const players = Array.from({ length: 9 }, (_, i) => ({
      userId: 'id' + i,
      username: 'Seat ' + i,
      avatar: 'player' + i,
      chips: i * 128 + 92,
    }));
    const payload = { tournamentId: t.id, players };
    expect(readEvent('FINAL_TABLE_REACHED', payload, t.id)).toEqual([...players].reverse());
    const heads = { tournamentId: t.id, player1: players[4], player2: players[8] };
    expect(readEvent('HEADS_UP_SWITCH', heads, t.id)).toEqual([players[4], players[8]]);
    expect(readEvent('HEADS_UP_SWITCH', { ...heads, player2: players[4] }, t.id)).toBeNull();
    expect(readEvent('HEADS_UP_SWITCH', heads, 'another')).toBeNull();
  });
});
