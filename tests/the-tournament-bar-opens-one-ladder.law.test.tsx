/**
 * THE TOURNAMENT BAR OPENS ONE LADDER (Dan, 2027-01-01)
 *
 * "WHEN YOU SHOWS THE CURRENT 'PRIZEPOOL' AND WHEN CLICKED, SNAP OPENS A
 *  EXPANDABLE / COLLAPSABLE PAYOUTS DISPLAY ... SHOW YOU YOUR CURRENT RANK, THAT
 *  ALSO EXPANDABLE / COLLAPSABLE WITH ALL THE PLAYER RANKINGS (WITH THE PLAYER AT
 *  THE TOP)" and "GO AHEAD AND RUN THAT. SWAP OUT THE OLD TOURNAMENT BAR".
 *
 * What may not regress: every place is priced by the one payout ladder on the
 * pool as it stands, the player's own plate leads the list, and the pop-up never
 * covers a decision that is the player's to make.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TournamentEntry } from '../src/components/tournament/details/types';

const roster = vi.hoisted(() => ({ entries: [] as unknown[], asked: [] as boolean[] }));
vi.mock('../src/hooks/useTournamentEntries', () => ({
  useTournamentEntries: (_id: string, active: boolean) => {
    roster.asked.push(active);
    return { entries: roster.entries, loadFailed: false, refresh: () => undefined };
  },
}));

import { placeLadder } from '../src/components/tournament/placeLadder';
import { finisherOfPlace, rankEntries } from '../src/components/tournament/tournamentLadder';
import { TournamentLadderSheet } from '../src/components/tournament/TournamentLadderSheet';

const entry = (id: string, chips: number, more: Partial<TournamentEntry> = {}) =>
  ({ id, user_id: id, username: id, chips, status: 'playing', ...more }) as TournamentEntry;

const field = [
  entry('bob', 4000),
  entry('ann', 9000),
  entry('me', 6000),
  entry('cat', 6000),
  entry('dan', 0, { status: 'eliminated', position: 5, prize: 0 }),
];
const row = (more = {}) =>
  ({
    id: 't',
    prize_pool: 1000,
    payout_structure: [
      { place: 1, percentage: 70 },
      { place: 2, percentage: 30 },
    ],
    ...more,
  }) as never;

afterEach(() => {
  cleanup();
  roster.asked.length = 0;
});

describe('the figures', () => {
  it('prices each place on the pool as it stands, and the places sum to it', () => {
    const places = placeLadder(row({ prize_pool: 513 }), 1);
    expect(places.map((p) => p.prize)).toEqual([359.1, 153.9]);
    expect(placeLadder(row(), 1, 2000).map((p) => p.prize)).toEqual([1400, 600]);
    expect(placeLadder(row({ payout_structure: null }), 1)).toEqual([]);
  });

  it('ranks live players by stack, shares a rank on a tie, and lists the finishers last', () => {
    const ranked = rankEntries(field);
    expect(ranked.map((r) => [r.entry.id, r.rank])).toEqual([
      ['ann', 1],
      ['me', 2],
      ['cat', 2],
      ['bob', 4],
      ['dan', 5],
    ]);
    expect(finisherOfPlace(ranked, 1)).toBeUndefined();
    expect(finisherOfPlace(ranked, 5)?.id).toBe('dan');
    expect(finisherOfPlace(ranked, 6)).toBeUndefined();
  });
});

describe('the pop-up', () => {
  const sheet = (props = {}) => {
    roster.entries = field;
    const onClose = vi.fn();
    const onTab = vi.fn();
    const view = (more = {}) => (
      <TournamentLadderSheet
        tournamentId="t"
        userId="me"
        open
        tab="ranking"
        onTab={onTab}
        onClose={onClose}
        facts={[{ label: 'Prize Pool', value: '1,000' }]}
        notice={null}
        places={placeLadder(row(), 1)}
        seats={null}
        finalized
        unitCents={1}
        bigBlind={100}
        {...props}
        {...more}
      />
    );
    const r = render(view());
    return { onClose, onTab, again: (more: object) => r.rerender(view(more)) };
  };

  it('puts the player first, then the field, with the money line after the last paid place', () => {
    sheet();
    const you = document.querySelector('.tournament-ladder__you')!;
    expect(you.textContent).toContain('2nd');
    expect(you.textContent).toContain('3,000 Off The Lead');
    const lines = [...document.querySelectorAll('.tournament-ladder__list > li')].map(
      (li) => li.textContent
    );
    expect(lines[0]).toContain('700');
    expect(lines[2]).toBe('Money Line: 2 More To Bust');
    expect(lines.at(-1)).toContain('Out');
  });

  // Dan, 2027-01-01: "THE PRIZE POOL ONLY HAS A 'PLAYERS AVATAR AND NAME' WHEN
  // THEY FINISH IN THAT PLACE, OTHERWISE IT SHOULD JUST HAVE THE PLACE NUMBER AND
  // THE AMOUNT THAT PLACE WIN'S."
  it('pays a place by its number and amount alone until somebody finishes there', () => {
    const rows = () => [...document.querySelectorAll('.tournament-ladder__list > li')];
    const { again } = sheet({ tab: 'payouts' });
    expect(rows().map((li) => li.textContent)).toEqual(['1st700', '2nd300']);
    expect(document.querySelectorAll('.tournament-ladder__list img')).toHaveLength(0);

    roster.entries = [
      entry('ann', 9000),
      entry('bob', 0, { status: 'eliminated', position: 2, prize: 300 }),
    ];
    again({});
    expect(rows().map((li) => li.textContent)).toEqual(['1st700', '2ndbob300']);
    expect(rows()[1].querySelectorAll('img')).toHaveLength(1);

    roster.entries = [
      entry('ann', 9000, { status: 'winner', position: 1, prize: 700 }),
      entry('bob', 0, { status: 'eliminated', position: 2, prize: 300 }),
    ];
    again({});
    expect(rows()[0].textContent).toBe('1stann700');
  });

  it('never names a player who is not listed', () => {
    const hidden = [
      entry('ann', 0, { status: 'winner', position: 1, prize: 700, unlisted: true }),
      entry('me', 0, { status: 'eliminated', position: 2, prize: 300 }),
    ];
    const { again } = sheet();
    roster.entries = hidden;
    again({ tab: 'payouts' });
    expect(screen.queryByText('ann')).toBeNull();
  });

  it('switches tabs, closes on its chevron and on Escape, and reads nothing while shut', () => {
    const { onTab, onClose, again } = sheet();
    fireEvent.click(screen.getByRole('button', { name: 'Payouts' }));
    expect(onTab).toHaveBeenCalledWith('payouts');
    fireEvent.click(screen.getByRole('button', { name: 'Close Standings' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    roster.asked.length = 0;
    again({ open: false });
    expect(roster.asked.every((active) => active === false)).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('it never covers a decision', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
  it('the table tells the bar when the decision is the player’s, and the bar shuts the pop-up', () => {
    expect(read('src/pages/TablePage.tsx')).toContain('heroToAct: isHeroTurnContext,');
    expect(read('src/components/tournament/TournamentHUD.tsx')).toMatch(
      /if \(hidden \|\| collapsed \|\| closed \|\| heroToAct\) setLadder\(null\);/
    );
  });
});
