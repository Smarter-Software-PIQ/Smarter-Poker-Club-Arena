/**
 * pot_win carries each winner's own chips in the hand (Dan 2026-12-17).
 *
 * The table's confetti shower plays only for 25 BB or more of PROFIT: "ONLY
 * WHEN THE USER WINS 25 OR MORE BB (NOT INCLUDING THERE OWN CHIPS)". The client
 * can only subtract the hero's own chips if the engine sends them, so every
 * winner entry carries `invested` (totalInvested captured at WINNERS, net of a
 * returned uncalled bet), rounded to cents, and omits it when not captured.
 */
import { describe, expect, it } from 'vitest';
import { potWinFrame } from './handEventFrames.js';

function frame(contributions?: Map<string, number>) {
  return potWinFrame({
    tableId: 't',
    emitHandNumber: 9,
    capturedWinnerIds: ['hero', 'rival'],
    capturedPotSize: 100,
    capturedBoard: [],
    capturedWinners: [
      { userId: 'hero', amount: 50, potIndex: 0 },
      { userId: 'rival', amount: 50, potIndex: 0 },
    ] as never,
    capturedShowdownResults: [],
    capturedWinnersByBoard: [],
    capturedPotAwards: [],
    capturedContributions: contributions,
  }) as { winners: Array<Record<string, unknown>> };
}

describe('pot_win carries each winner investment', () => {
  it('sends each winner its own chips in the hand, rounded to cents', () => {
    const f = frame(
      new Map([
        ['hero', 25.000000001],
        ['rival', 50],
      ])
    );
    expect(f.winners.find((w) => w.user_id === 'hero')?.invested).toBe(25);
    expect(f.winners.find((w) => w.user_id === 'rival')?.invested).toBe(50);
  });
  it('omits the field for a winner whose contribution was not captured', () => {
    const f = frame(new Map([['rival', 50]]));
    expect('invested' in f.winners.find((w) => w.user_id === 'hero')!).toBe(false);
    expect('invested' in frame().winners[0]).toBe(false);
  });
});
