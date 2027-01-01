/** Nobody registered: the stored ladder is the schedule's nine-place preset, not
 * what the event pays, so no screen may show it (2026-12-26). */
import { describe, expect, it } from 'vitest';
import { resolvePayoutStructure } from '../../src/lib/payoutStructure';

const empty = {
  tournament_type: 'MTT',
  variant: 'freezeout',
  status: 'REGISTERING',
  current_players: 0,
  payout_depth_percent: 10,
  prize_pool_finalized: false,
  payout_structure: [
    { place: 1, percentage: 60 },
    { place: 2, percentage: 40 },
  ],
};

describe('an MTT with nobody registered', () => {
  it('has no ladder', () => expect(resolvePayoutStructure(empty)).toBeNull());

  it.each([
    ['its first registration', { current_players: 1 }],
    ['a running field', { status: 'RUNNING' }],
    ['a finalized pool', { prize_pool_finalized: true }],
    ['a satellite', { variant: 'satellite' }],
    ['a Sit & Go', { tournament_type: 'SNG' }],
    ['a row without the player count', { current_players: undefined }],
  ])('keeps the stored ladder for %s', (_name, change) => {
    expect(resolvePayoutStructure({ ...empty, ...change })).toHaveLength(2);
  });
});
