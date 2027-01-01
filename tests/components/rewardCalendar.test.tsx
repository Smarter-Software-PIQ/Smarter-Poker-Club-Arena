import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RewardCalendar } from '../../src/components/member-rewards/RewardCalendar';
import { MissionBoard } from '../../src/components/member-rewards/MissionBoard';
import type { Award, Pilot } from '../../src/components/member-rewards/memberRewards';

vi.mock('../../src/components/member-rewards/memberRewards', () => ({
  assetRoot: '/rewards/daily-v2/',
  diamondsCopy: (n: number) => n + ' Diamonds',
}));
afterEach(cleanup);
const state: Pilot = {
  program: 'daily_v1',
  lane: 'arena',
  date: '2026-12-29',
  resetAt: '2099-01-01T06:00:00Z',
  day: 42,
  slot: 14,
  chapter: 2,
  claimed: false,
  receipt: null,
  choices: [],
  owned: [],
  history: [],
  recognition: [],
  calendar: { slot: 12, streak: 11, items: Array.from({ length: 30 }, (_, i) => 'item-' + i) },
};
it('keeps the selected cycle, previews the correct lifetime ordinal and never claims a preview', () => {
  const inspect = vi.fn();
  const award = (id: string): Award => ({
    id,
    label: id,
    art: id,
    desc: '',
    group: 'arena',
    kind: 'Arena Reward',
    firstDay: 1,
  });
  const { container } = render(
    <RewardCalendar state={state} award={award} inspect={inspect} history={vi.fn()} />
  );
  expect(container.querySelectorAll('.reward-days button')).toHaveLength(30);
  expect(container.querySelectorAll('.reward-days span')).toHaveLength(11);
  fireEvent.click(screen.getByRole('button', { name: /Day 30 · Mystery Chest/ }));
  expect(inspect).toHaveBeenCalledWith(award('item-29'), 60);
  expect(screen.getByText('11 Day Streak')).toBeTruthy();
});
it('sends the observed step and swaps only an untouched activity', () => {
  const advance = vi.fn();
  const practice: Pilot['practice'] = [
    { index: 0, activity: 'replay', step: 3, goal: 3, swapped: false },
    { index: 1, activity: 'practice', step: 3, goal: 5, swapped: false },
    { index: 2, activity: 'lesson', step: 0, goal: 3, swapped: false },
  ];
  render(
    <MissionBoard
      state={{ ...state, lane: 'missions', practice }}
      advance={advance}
      busy={false}
      history={vi.fn()}
    />
  );
  fireEvent.click(screen.getByText('Resume'));
  fireEvent.click(screen.getByText('Check'));
  fireEvent.click(screen.getByText('Next'));
  expect(advance).toHaveBeenCalledWith(practice[1], false);
  fireEvent.click(screen.getByText('Swap A Mission · Free'));
  const available = screen.getAllByText('Swap').filter((b) => !b.hasAttribute('disabled'));
  expect(available).toHaveLength(1);
  fireEvent.click(available[0]);
  expect(advance).toHaveBeenCalledWith(practice[2], true);
});
