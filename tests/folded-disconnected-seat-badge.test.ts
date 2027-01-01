import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mapEngineSnapshot, type EngineRawSnapshot } from '../src/utils/mapEngineSnapshot';

function makeSnapshot(players: EngineRawSnapshot['players'], stage = 'preflop'): EngineRawSnapshot {
  return {
    table_id: 'table-1',
    hand_number: 12,
    pot: 300,
    community_cards: [],
    current_bet: 100,
    current_player: null,
    dealer_seat: 1,
    stage,
    winner_ids: [],
    min_raise: 200,
    last_raise: 100,
    max_seats: 9,
    players,
  };
}

describe('folded + disconnected seat badge mapping', () => {
  it('maps a break/waiting disconnected seat to status disconnected with isDisconnected true', () => {
    const patch = mapEngineSnapshot(
      makeSnapshot(
        [
          {
            seat: 2,
            user_id: 'horse-2',
            username: 'OldPriya',
            stack: 27400,
            bet: 0,
            cards: [],
            is_folded: false,
            is_all_in: false,
            is_sitting_out: false,
            is_disconnected: true,
          },
        ],
        'waiting'
      ),
      'hero-1',
      9
    );

    expect(patch.players[1]).toMatchObject({
      id: 'horse-2',
      status: 'disconnected',
      isDisconnected: true,
    });
  });

  it('preserves status folded while carrying isDisconnected true when a folded seat disconnects', () => {
    const patch = mapEngineSnapshot(
      makeSnapshot([
        {
          seat: 3,
          user_id: 'horse-3',
          username: 'MadDonkBoss',
          stack: 27000,
          bet: 0,
          cards: [],
          is_folded: true,
          is_all_in: false,
          is_sitting_out: false,
          is_disconnected: true,
        },
        {
          seat: 4,
          user_id: 'horse-4',
          username: 'IvySr',
          stack: 105434,
          bet: 100,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_disconnected: false,
        },
      ]),
      'hero-1',
      9
    );

    expect(patch.players[2]).toMatchObject({
      id: 'horse-3',
      status: 'folded',
      isDisconnected: true,
    });
    expect(patch.players[3]).toMatchObject({
      id: 'horse-4',
      status: 'active',
    });
    expect(patch.players[3]?.isDisconnected).toBeUndefined();
  });

  it('keeps the red DISCONNECTED badge crisp by excluding .seat--disconnected from .seat--folded grayscale', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/table/SeatSlot.css'), 'utf8');
    expect(css).toContain('.seat--folded:not(.seat--disconnected) > :not(.seat__bounty)');
  });
});
