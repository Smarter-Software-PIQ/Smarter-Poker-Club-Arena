import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardPresentationEngine } from '../../../src/presentation/cardPresentation/CardPresentationEngine';
import { installEnvironmentInterrupts } from '../../../src/presentation/cardPresentation/environmentInterrupts';
import { capture } from '../../../src/lib/analytics';

vi.mock('../../../src/lib/analytics', () => ({ capture: vi.fn() }));

const river = {
  tableId: 'private-table',
  handId: 1234567,
  boardIndex: 0,
  street: 'river',
  slotIndex: 4,
  sequence: 5,
} as const;
const focused = {
  mode: 'cash',
  platform: 'mobile',
  focus: 'focused',
  reducedMotion: false,
  allIn: true,
  squeeze: true,
} as const;

describe('one private river deadline', () => {
  let engine: CardPresentationEngine;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    engine = new CardPresentationEngine({ now: () => Date.now(), frameSampleRate: 0 });
  });
  afterEach(() => {
    engine.dispose();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([0, 500, 1500, 2900, 3000, 6000])('caps a new device after %i ms offline', (lag) => {
    const deadlineMs = Date.now() + 3000;
    vi.advanceTimersByTime(lag);
    const result = engine.presentCard(river, focused, { deadlineMs });
    expect(engine.remainingHoldMs(result.key)).toBe(Math.max(0, 3000 - lag));
    if (lag >= 3000) expect(result.status).toBe('instant');
    vi.advanceTimersByTime(3000);
    expect(engine.remainingHoldMs(result.key)).toBe(0);
  });

  it('keeps independent simultaneous tables under bounded timers and refuses malformed clocks', () => {
    const keys = Array.from(
      { length: 12 },
      (_, i) =>
        engine.presentCard({ ...river, tableId: 'stress-' + i }, focused, {
          deadlineMs: Date.now() + 1000 + i * 100,
        }).key
    );
    expect(engine.presentCard(river, focused, { deadlineMs: NaN }).status).toBe('instant');
    engine.releaseHold(keys[1]);
    vi.advanceTimersByTime(1500);
    keys.forEach((key, i) => expect(engine.remainingHoldMs(key)).toBe(Math.max(0, i * 100 - 500)));
    vi.runAllTimers();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the original deadline on duplicate and stringified reconnect events', () => {
    const { key } = engine.presentCard(river, focused, { holdMs: 3000 });
    vi.advanceTimersByTime(2000);
    expect(engine.presentCard({ ...river, handId: String(river.handId) }, focused).status).toBe(
      'duplicate'
    );
    expect(
      engine.presentCard(
        {
          ...river,
          handId: String(river.handId),
          street: 'turn',
          sequence: 4,
          slotIndex: 3,
        },
        focused
      ).status
    ).toBe('stale');
    expect(engine.remainingHoldMs(key)).toBe(1000);
    vi.advanceTimersByTime(1000);
    expect(engine.remainingHoldMs(key)).toBe(0);
    expect(engine.releaseHold(key)).toBe(false);
    vi.runAllTimers();
    expect(capture).toHaveBeenCalledWith(
      'card_presentation_river_window',
      expect.objectContaining({
        outcome: 'auto',
        budget_ms: 3000,
        elapsed_ms: 3000,
        timer_lag_ms: 0,
      })
    );
    expect(engine.presentCard(river, focused).status).toBe('duplicate');
  });

  it('never lets a user preference stretch the server ceiling or acquire a background hold', () => {
    const { key } = engine.presentCard(river, focused, { holdMs: 60000 });
    expect(engine.remainingHoldMs(key)).toBe(3000);
    const tile = engine.presentCard(
      { ...river, tableId: 'tile' },
      { ...focused, focus: 'visible' }
    );
    expect(engine.remainingHoldMs(tile.key)).toBe(0);
    expect(
      engine.presentCard({ ...river, tableId: 'instant' }, focused, { holdMs: 0 }).status
    ).toBe('instant');
  });

  it('preserves active holds across rotation and a brief background interruption', () => {
    const target = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const off = installEnvironmentInterrupts(engine, { target, doc });
    try {
      const { key } = engine.presentCard(river, focused);
      const phases: string[] = [];
      engine.subscribe(({ phase }) => phases.push(phase));
      target.dispatchEvent(new Event('orientationchange'));
      vi.advanceTimersByTime(200);
      doc.hidden = true;
      doc.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1000);
      doc.hidden = false;
      doc.dispatchEvent(new Event('visibilitychange'));
      expect(engine.remainingHoldMs(key)).toBe(1800);
      vi.advanceTimersByTime(1799);
      expect(phases).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(phases).toEqual(['squeeze']);
      vi.runAllTimers();
      expect(phases).toEqual(['squeeze', 'reveal', 'complete']);
    } finally {
      off();
    }
  });

  it.each(['online', 'pageshow'])('reconciles a suspended clock on %s, once', (event) => {
    const target = new EventTarget();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const off = installEnvironmentInterrupts(engine, { target, doc });
    try {
      const { key } = engine.presentCard(river, focused);
      vi.setSystemTime(12000);
      target.dispatchEvent(new Event(event));
      expect(engine.remainingHoldMs(key)).toBe(1000);
      vi.setSystemTime(13100);
      target.dispatchEvent(new Event(event));
      target.dispatchEvent(new Event(event));
      expect(engine.isActive(key)).toBe(false);
      expect(engine.releaseHold(key)).toBe(false);
      vi.runAllTimers();
      expect(capture).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it('uses wall time when sleep freezes the monotonic clock and never grants expired input', () => {
    engine = new CardPresentationEngine({ now: () => 0, frameSampleRate: 0 });
    const { key } = engine.presentCard(river, focused);
    vi.setSystemTime(14000);
    expect(engine.releaseHold(key)).toBe(false);
    engine.resumeHolds();
    expect(engine.isActive(key)).toBe(false);
    expect(engine.presentCard(river, focused).status).toBe('duplicate');
    expect(capture).toHaveBeenCalledWith(
      'card_presentation_river_window',
      expect.objectContaining({
        outcome: 'auto',
        timer_lag_ms: 1000,
      })
    );
  });

  it('isolates live clocks even when the replay registry evicts their keys', () => {
    engine = new CardPresentationEngine({
      maxProcessed: 2,
      frameSampleRate: 0,
      now: () => Date.now(),
    });
    const views = Array.from({ length: 9 }, (_, i) => ({ ...river, tableId: 'view-' + i }));
    const keys = views.map((view) => engine.presentCard(view, focused).key);
    vi.advanceTimersByTime(1200);
    expect(engine.presentCard(views[0], focused).status).toBe('duplicate');
    for (const key of keys) {
      expect(engine.remainingHoldMs(key)).toBe(1800);
      expect(engine.releaseHold(key)).toBe(true);
      expect(engine.releaseHold(key)).toBe(false);
    }
    vi.runAllTimers();
    expect(engine.activeCount).toBe(0);
    expect(engine.laneCount).toBe(0);
    expect(capture).toHaveBeenCalledTimes(9);
  });

  it('measures manual release and sampled frames without card, seat, table or hand identity', () => {
    engine = new CardPresentationEngine({
      now: () => Date.now(),
      frameSampleRate: 1,
      frameSampler: (_, done) => {
        done({ fps: 42, frames: 21, elapsedMs: 500, droppedFrames: 9 });
        return () => {};
      },
      telemetry: () => {
        throw new Error('offline');
      },
    });
    const { key } = engine.presentCard(river, focused);
    vi.advanceTimersByTime(1600);
    expect(engine.releaseHold(key)).toBe(true);
    vi.runAllTimers();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith('card_presentation_river_window', {
      platform: 'mobile',
      outcome: 'manual',
      budget_ms: 3000,
      elapsed_ms: 1600,
      fps: 42,
      dropped_frames: 9,
      interrupted_before_deadline: false,
      timer_lag_ms: undefined,
    });
  });
});
