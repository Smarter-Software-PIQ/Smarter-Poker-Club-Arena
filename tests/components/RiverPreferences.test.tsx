// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { RiverOptionsPanel } from '../../src/components/table/RiverOptionsPanel';
import {
  readRiverOptions,
  saveRiverOptions,
  riverDurations,
} from '../../src/components/table/riverPreferences';
import { cardPresentationEngine } from '../../src/presentation/cardPresentation';
import { CommunityCards } from '../../src/components/table/CommunityCards';
import { ALL_IN_SQUEEZE_CEILING_MS } from '../../src/config/handCompletionSpec';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  cardPresentationEngine.forgetTable('t');
});
describe('River preferences', () => {
  it('isolates table overrides, caps all windows and tolerates invalid storage', () => {
    const start = readRiverOptions();
    expect(start.speed).toBe('Standard');
    saveRiverOptions({ ...start, edge: 'right' });
    saveRiverOptions({ ...start, speed: 'Quick', sound: false }, 'a');
    expect(readRiverOptions('b').edge).toBe('right');
    expect(readRiverOptions('a')).toMatchObject({ edge: 'left', sound: false, vibration: true });
    localStorage.setItem('arena.river.v1.a', '{"speed":"constructor"}');
    expect(readRiverOptions('a').speed).toBe('Standard');
    expect(Math.max(...Object.values(riverDurations))).toBe(ALL_IN_SQUEEZE_CEILING_MS);
  });
  it('lets the player rehearse without acquiring an engine lane or spending a session', () => {
    vi.useFakeTimers();
    const view = render(<RiverOptionsPanel tableId="training" />);
    fireEvent.change(view.getByLabelText('Peel speed'), { target: { value: 'Quick' } });
    fireEvent.click(view.getByText('Practice a peel'));
    expect(document.querySelector('.river-peel')?.getAttribute('data-state')).toBe('drag');
    expect(cardPresentationEngine.laneCount).toBe(0);
    act(() => vi.advanceTimersByTime(3000));
    expect(document.querySelector('.river-peel')?.getAttribute('data-state')).toBe('released');
    act(() => vi.advanceTimersByTime(400));
    expect(document.querySelector('.river-peel')).toBeNull();
  });
  it.each(['Instant', 'Quick'] as const)('applies %s to an eligible board', (speed) => {
    vi.useFakeTimers();
    saveRiverOptions({ ...readRiverOptions(), speed, edge: 'right' }, 't');
    const cards = ['2', '3', '4', '5', '6'].map((rank) => ({
      rank,
      suit: 'c',
    })) as React.ComponentProps<typeof CommunityCards>['cards'];
    const board = (river: boolean) => (
      <CommunityCards
        tableId="t"
        handId={200}
        cards={river ? cards : cards.slice(0, 4)}
        stage={river ? 'river' : 'turn'}
        slowReveal
        squeezeEligible
      />
    );
    const view = render(board(false));
    view.rerender(board(true));
    const popup = document.querySelector<HTMLElement>('.river-peel');
    if (speed === 'Instant') {
      expect(popup).toBeNull();
      return;
    }
    expect(popup?.dataset.edge).toBe('right');
    expect(readRiverOptions('t').guide).toBe(false);
    // An old turn and a duplicate river must not restart this hand's clock.
    act(() => vi.advanceTimersByTime(1600));
    view.rerender(board(false));
    expect(document.querySelector('.river-peel')).toBe(popup);
    view.rerender(board(true));
    act(() => vi.advanceTimersByTime(1410));
    expect(popup?.dataset.state).toBe('released');
  });
});
