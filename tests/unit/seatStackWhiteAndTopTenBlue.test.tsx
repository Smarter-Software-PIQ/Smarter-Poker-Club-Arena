import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { SeatSlot, type SeatPlayer } from '../../src/components/table/SeatSlot';
import {
  computeTopTenPercentStackCutoffFromStacks,
  computeTopTenPercentStackCutoffFromSummary,
} from '../../src/components/tournament/TournamentHUD';

function makePlayer(overrides: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    id: 'player-1',
    name: 'DebR',
    stack: 59688,
    cards: [],
    status: 'active',
    isHero: false,
    ...overrides,
  };
}

describe('player chip count color: white globally, blue for tournament top 10%', () => {
  it('computes the exact top 10% stack cutoff from TournamentHudSummary', () => {
    // 50 active players -> top 10% = 5 players -> 5th highest stack is the cutoff
    expect(
      computeTopTenPercentStackCutoffFromSummary({
        active_count: 50,
        largest_stack: 90000,
        smallest_stack: 5000,
        top_players: [
          { chips: 90000 },
          { chips: 78000 },
          { chips: 65000 },
          { chips: 60000 },
          { chips: 55000 },
          { chips: 48000 },
        ],
      })
    ).toBe(55000);

    // 10 active players -> top 10% = 1 player (chip leader)
    expect(
      computeTopTenPercentStackCutoffFromSummary({
        active_count: 10,
        largest_stack: 42000,
        smallest_stack: 8000,
        top_players: [{ chips: 42000 }, { chips: 31000 }],
      })
    ).toBe(42000);

    // 25 active players -> Math.ceil(2.5) = 3 players
    expect(
      computeTopTenPercentStackCutoffFromSummary({
        active_count: 25,
        largest_stack: 50000,
        smallest_stack: 10000,
        top_players: [{ chips: 50000 }, { chips: 45000 }, { chips: 40000 }, { chips: 35000 }],
      })
    ).toBe(40000);
  });

  it('returns null when fewer than 2 players remain or all stacks are tied', () => {
    expect(
      computeTopTenPercentStackCutoffFromSummary({
        active_count: 1,
        largest_stack: 100000,
        smallest_stack: 100000,
        top_players: [{ chips: 100000 }],
      })
    ).toBeNull();

    // Start of tournament: everyone at 10,000 starting chips
    expect(
      computeTopTenPercentStackCutoffFromSummary({
        active_count: 40,
        largest_stack: 10000,
        smallest_stack: 10000,
        top_players: [{ chips: 10000 }, { chips: 10000 }, { chips: 10000 }, { chips: 10000 }],
      })
    ).toBeNull();

    expect(computeTopTenPercentStackCutoffFromStacks([10000, 10000, 10000])).toBeNull();
    expect(computeTopTenPercentStackCutoffFromStacks([10000])).toBeNull();
  });

  it('computes the exact top 10% stack cutoff from raw standings stacks', () => {
    const stacks = [12000, 48000, 22000, 59688, 28588, 41344, 38745, 27928, 20007, 15000];
    // 10 players -> top 10% = 1st place (59688)
    expect(computeTopTenPercentStackCutoffFromStacks(stacks)).toBe(59688);

    // 20 players -> top 10% = 2nd place
    const twenty = [...stacks, 61000, 10000, 9000, 8000, 7000, 6000, 5000, 4000, 3000, 2000];
    expect(computeTopTenPercentStackCutoffFromStacks(twenty)).toBe(59688);
  });

  it('applies seat__stack--top-ten only when isTopTenPercentStack is true and stack is not pending', () => {
    const { container: cashContainer } = render(
      <SeatSlot seatNumber={1} player={makePlayer()} bigBlind={1600} isTopTenPercentStack={false} />
    );
    expect(cashContainer.querySelector('.seat__stack')).not.toBeNull();
    expect(cashContainer.querySelector('.seat__stack--top-ten')).toBeNull();

    const { container: topTenContainer } = render(
      <SeatSlot seatNumber={1} player={makePlayer()} bigBlind={1600} isTopTenPercentStack />
    );
    expect(topTenContainer.querySelector('.seat__stack--top-ten')).not.toBeNull();

    const { container: pendingContainer } = render(
      <SeatSlot
        seatNumber={1}
        player={makePlayer({ stackPending: true })}
        bigBlind={1600}
        isTopTenPercentStack
      />
    );
    expect(pendingContainer.querySelector('.seat__stack--top-ten')).toBeNull();
  });
});
