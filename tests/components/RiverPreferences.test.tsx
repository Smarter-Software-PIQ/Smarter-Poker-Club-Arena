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
    fireEvent.change(view.getByLabelText('Peel Speed'), { target: { value: 'Quick' } });
    fireEvent.click(view.getByText('Practice A Peel'));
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

describe('Private River Squeeze practice', () => {
  it('replays chosen families on the real inline surface and never consumes a live preference', () => {
    vi.useFakeTimers();
    const options = {
      ...readRiverOptions(),
      speed: 'Instant' as const,
      sound: false,
      vibration: false,
    };
    saveRiverOptions(options, 'practice');
    const screen = render(
      <div data-cards-theme="classic_blue">
        <RiverOptionsPanel tableId="practice" />
      </div>
    );
    fireEvent.change(screen.getByLabelText('Practice Card'), { target: { value: 'Face Card' } });
    fireEvent.click(screen.getByText('Practice A Peel'));
    const surface = screen.container.querySelector('.river-practice__surface')!;
    expect(surface.querySelector('.river-peel .card-back--classic_blue')).toBeTruthy();
    expect(surface.querySelector('.river-peel__pip')).toBeNull();
    expect(surface.querySelector('.river-peel__court')).toBeTruthy();
    expect(surface.querySelector('.river-peel img:not(.river-peel__court)')).toBeNull();
    const control = surface.querySelector('[role="button"]')!;
    fireEvent.keyDown(control, { key: 'Enter' });
    expect(surface.querySelector('.river-peel')?.getAttribute('data-state')).toBe('released');
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByText(/^(Jack|Queen|King) Of /)).toBeTruthy();
    fireEvent.click(screen.getByText('Peel Again'));
    expect(screen.queryByText(/^(Jack|Queen|King) Of /)).toBeNull();
    expect(document.querySelectorAll('.river-peel')).toHaveLength(1);
    fireEvent.click(screen.getByText('Stop Practice'));
    act(() => vi.advanceTimersByTime(4000));
    expect(document.querySelector('.river-peel')).toBeNull();
    expect(screen.queryByText(/^(Jack|Queen|King) Of /)).toBeNull();
    expect(readRiverOptions('practice')).toEqual(options);
    expect(cardPresentationEngine.laneCount).toBe(0);
  });

  it('drops the pointer and timer when the practice panel disappears', () => {
    vi.useFakeTimers();
    const screen = render(<RiverOptionsPanel />);
    fireEvent.change(screen.getByLabelText('Practice Card'), { target: { value: 'Nine Or Ten' } });
    fireEvent.click(screen.getByText('Practice A Peel'));
    const popup = screen.container.querySelector('.river-peel')!;
    expect(popup.querySelectorAll('.river-peel__pip')).toHaveLength(8);
    fireEvent.pointerDown(popup, { pointerId: 9, clientX: 1 });
    fireEvent(window, new Event('pagehide'));
    expect(document.querySelector('.river-peel')).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 50 });
    fireEvent.click(screen.getByText('Practice A Peel'));
    expect(screen.container.querySelector('.river-peel')).toBeTruthy();
    fireEvent(screen.container.querySelector('details')!, new Event('toggle'));
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.container.querySelector('.river-peel')).toBeNull();
    expect(screen.queryByText(/^(Nine|Ten) Of /)).toBeNull();
    expect(cardPresentationEngine.laneCount).toBe(0);
  });
});
