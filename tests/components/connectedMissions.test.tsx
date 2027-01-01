import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConnectedMission } from '../../src/components/member-rewards/ConnectedMission';
import {
  allDrills,
  campaigns,
  dailyDrills,
} from '../../src/components/member-rewards/missionDrills';

afterEach(() => {
  cleanup();
  localStorage.removeItem('arena:mission-focus:alice');
});

it('rotates every training drill and trivia once per member cycle and filters by real campaign ids', () => {
  const cycle = allDrills.map(
    (_, i) =>
      dailyDrills(
        'alice',
        new Date(Date.UTC(2026, 11, 30 + i)).toISOString().slice(0, 10),
        'mix'
      )[0].id
  );
  expect(new Set(cycle)).toEqual(new Set(allDrills.map((game) => game.id)));
  expect(campaigns).toHaveLength(100);
  expect(new Set(cycle.slice(0, 5).map((id) => id.split('-')[0])).size).toBeGreaterThanOrEqual(3);
  for (const [kind, size] of Object.entries({ adv: 20, cash: 25, mtt: 25, psy: 20, spins: 10 })) {
    expect(
      dailyDrills('bob', '2027-01-02', kind)
        .map(({ id }) => id)
        .sort()
    ).toEqual(Array.from({ length: size }, (_, i) => kind + '-' + String(i + 1).padStart(3, '0')));
  }
});

it('requires verified progress after a swap, preserves focus per member and never credits a link tap', () => {
  const apply = vi.fn(),
    refresh = vi.fn();
  const props = { member: 'alice', date: '2026-12-30', apply, refresh, busy: false };
  const task = {
    index: 2,
    step: 0,
    goal: 3,
    activity: 'lesson' as const,
    swapped: true,
    connected: { 'cash-003': { score: 2 } },
  };
  const { rerender } = render(<ConnectedMission {...props} task={task} />);
  expect(screen.queryByText(/Use Verified/)).toBeNull();
  expect(screen.getByText('Open Training').getAttribute('href')).toMatch(
    /\/hub\/training\/play\/cash-003$/
  );
  fireEvent.click(screen.getByText('Check Progress'));
  expect(refresh).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByLabelText('My Focus'), { target: { value: 'trivia' } });
  expect(localStorage.getItem('arena:mission-focus:alice')).toBe('trivia');
  expect(screen.getByText('Open Trivia').getAttribute('href')).toMatch(/\/hub\/trivia$/);
  expect(apply).not.toHaveBeenCalled();
  const ready = { ...task, connected: { 'cash-003': { score: 3 } } };
  rerender(<ConnectedMission {...props} task={ready} />);
  fireEvent.click(screen.getByText('Use Verified Result · Defense Matrix'));
  expect(apply).toHaveBeenCalledWith('linked:lesson:cash-003');
  rerender(<ConnectedMission {...props} task={{ ...ready, step: 1 }} />);
  expect(screen.queryByText(/Use Verified/)).toBeNull();
});
