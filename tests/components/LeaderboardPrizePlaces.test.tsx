import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  LeaderboardPrizePlaces,
  LeaderboardPrizeRules,
} from '../../src/components/leaderboard/LeaderboardPrizePlaces';
import type { LeaderboardPrizeStanding } from '../../src/services/LeaderboardService';
import { chicagoBoundary, chicagoTurnover } from '../../src/utils/chicagoBoundary';

const place = (n: number, userId: string, amount: number) => ({
  place: n,
  userId,
  username: `Player ${userId}`,
  value: 100 - n,
  amount,
});
const standing = (me: Partial<LeaderboardPrizeStanding['me']>): LeaderboardPrizeStanding => ({
  metric: 'hands_played',
  periodEnd: '2027-01-10',
  places: [place(1, 'a', 120), place(2, 'b', 90)],
  me: {
    eligible: true,
    place: null,
    value: null,
    amount: null,
    nextPlace: null,
    nextAmount: null,
    nextValue: null,
    openPlaces: 0,
    ...me,
  },
});
const show = (value: LeaderboardPrizeStanding, winners = null) =>
  render(
    <LeaderboardPrizePlaces
      state={{ places: value.places, standing: value, winners }}
      currentUserId="b"
    />
  );

describe('LeaderboardPrizePlaces', () => {
  it('names the players in the prizes and closes on a Chicago clock', () => {
    show(
      standing({ place: 2, value: 98, amount: 90, nextPlace: 1, nextAmount: 120, nextValue: 99 })
    );
    expect(screen.getByText('Player a')).toBeInTheDocument();
    expect(
      screen.getByText('You Are In 2nd Place. 1 Hand From 1st Place And 120 Chips.')
    ).toBeInTheDocument();
    expect(screen.getByText(/Closes Saturday, Jan 9 At 6:00 PM Chicago Time/)).toBeInTheDocument();
  });

  it('tells a player outside the prizes exactly what is missing', () => {
    show(
      standing({ place: 11, value: 800, amount: 0, nextPlace: 10, nextAmount: 12, nextValue: 842 })
    );
    expect(screen.getByRole('status').textContent).toBe('42 Hands From 10th Place And 12 Chips.');
  });

  it('says a place is open when fewer players than prizes have played', () => {
    show(standing({ openPlaces: 8, nextPlace: 2, nextAmount: 90, nextValue: 98 }));
    expect(screen.getByRole('status').textContent).toBe(
      'A Prize Place Is Open. Play A Hand To Take It.'
    );
  });

  it('promises nothing to an account that cannot win', () => {
    show(standing({ eligible: false, nextPlace: 10, nextAmount: 12, nextValue: 50 }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('states who can win only on a union board, and never a UTC time', () => {
    const { rerender } = render(
      <LeaderboardPrizeRules
        metricLabel="Hands Played"
        unionBoard
        fundingLabel="Midway Union Promo Wallet"
        underfunded={false}
      />
    );
    expect(screen.getByLabelText('Prize Rules').textContent).toContain('House And Staff Accounts');
    expect(screen.getByLabelText('Prize Rules').textContent).not.toContain('UTC');
    rerender(
      <LeaderboardPrizeRules
        metricLabel="Net Profit"
        unionBoard={false}
        fundingLabel="Club Promo Wallet"
        underfunded
      />
    );
    expect(screen.getByLabelText('Prize Rules').textContent).not.toContain(
      'House And Staff Accounts'
    );
  });

  it('reads the turnover in both seasons', () => {
    expect(chicagoBoundary('2027-07-04')).toBe('Saturday, Jul 3 At 7:00 PM');
    expect(chicagoTurnover(new Date('2027-01-05T00:00:00Z'))).toBe('6:00 PM');
    expect(chicagoTurnover(new Date('2027-07-06T00:00:00Z'))).toBe('7:00 PM');
  });
});
