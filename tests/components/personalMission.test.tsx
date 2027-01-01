import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MissionBoard } from '../../src/components/member-rewards/MissionBoard';
import { ConnectedMission } from '../../src/components/member-rewards/ConnectedMission';
import type { Pilot, PracticeTask } from '../../src/components/member-rewards/memberRewards';

vi.mock('../../src/components/replay/HandReplay', () => ({
  default: ({ handId }: { handId: string }) => <div>Replay Of {handId}</div>,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const standing = (index: number, activity: PracticeTask['activity']): PracticeTask => ({
  index,
  activity,
  step: 0,
  goal: 3,
  swapped: false,
});
const board = (first: PracticeTask, advance = vi.fn()) => {
  const state = {
    date: '2027-01-02',
    claimed: false,
    receipt: null,
    resetAt: '2027-01-03T06:00:00Z',
    practice: [first, standing(1, 'lesson'), standing(2, 'replay')],
  } as unknown as Pilot;
  render(
    <MemoryRouter>
      <MissionBoard state={state} busy={false} advance={advance} history={vi.fn()} />
    </MemoryRouter>
  );
  return advance;
};
const open = () => fireEvent.click(screen.getAllByText('Start')[0]);

it('replays the player’s own hand and sends the chosen answer for the server to check', async () => {
  const task: PracticeTask = {
    ...standing(0, 'hand'),
    goal: 2,
    brief: {
      kind: 'hand',
      ref: 'hand-1',
      question: 'position',
      options: ['BTN', 'SB', 'BB', 'other'],
    },
  };
  const advance = board(task);
  expect(screen.getByText('1. Review Your Hand')).toBeTruthy();
  open();
  fireEvent.click(screen.getByText('Watch This Hand'));
  expect(await screen.findByText('Replay Of hand-1')).toBeTruthy();
  expect(advance).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('The Small Blind'));
  expect(advance).toHaveBeenCalledWith(task, false, 'hand:0:SB');
});

it('shows the statistics the question is about', () => {
  const advance = board({
    ...standing(0, 'stats'),
    step: 1,
    goal: 2,
    brief: {
      kind: 'stats',
      ref: 'stats:2027-01-02',
      hands: 1114,
      table: [
        { position: 'BTN', hands: 40, played: 50, raised: 45 },
        { position: 'CO', hands: 30, played: 20, raised: 0 },
      ],
      question: 'raiser',
      options: ['BTN', 'CO'],
    },
  });
  fireEvent.click(screen.getByText('Resume'));
  expect(screen.getByText('Your Last 1,114 Hands')).toBeTruthy();
  expect(screen.getByText('45%')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'CO' }));
  expect(advance.mock.calls[0][2]).toBe('stats:1:CO');
});

it('links a club question to that event’s results', () => {
  board({
    ...standing(0, 'club'),
    goal: 2,
    brief: {
      kind: 'club',
      ref: 'event-1',
      title: 'Evening Event',
      question: 'winner',
      options: ['ann', 'bob'],
    },
  });
  open();
  expect(screen.getByText('Open Results').getAttribute('href')).toBe('/tournaments/event-1');
});

it('leaves out an activity it cannot draw instead of breaking the page', () => {
  board(standing(0, 'something-new' as PracticeTask['activity']));
  expect(screen.getByText('2. Finish A Lesson')).toBeTruthy();
  expect(screen.queryByText(/^1\./)).toBeNull();
});

it('leads with the drill for a measured weakness, says why, and lets the player choose', () => {
  const props = { member: 'alice', date: '2027-01-02', apply: vi.fn(), busy: false };
  const task = {
    ...standing(2, 'lesson'),
    connected: {},
    focus: { leak: 'threeBetLow', game: 'cash-007', value: 1.25, typical: 7, sample: 180 },
  };
  const { rerender } = render(<ConnectedMission {...props} task={task} />);
  expect(screen.getByText('Open Training').getAttribute('href')).toMatch(/\/cash-007$/);
  expect(screen.getByText(/You Re-Raise 1\.3% Of The Time, Against A Typical 7\.0%/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('My Focus'), { target: { value: 'psy' } });
  expect(screen.queryByText('Picked For You.')).toBeNull();
  fireEvent.change(screen.getByLabelText('My Focus'), { target: { value: 'mix' } });
  // Nothing measured: the ordinary daily pick, with no claim about the player.
  rerender(<ConnectedMission {...props} task={{ ...task, focus: null }} />);
  expect(screen.queryByText('Picked For You.')).toBeNull();
  expect(screen.getByText('Open Training')).toBeTruthy();
});
