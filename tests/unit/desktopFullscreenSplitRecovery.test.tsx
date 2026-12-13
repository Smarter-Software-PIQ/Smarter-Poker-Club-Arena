import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { useRef } from 'react';
import {
  computeDesktopTableFit,
  isDesktopViewportEligible,
  DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W,
  DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W,
  DESKTOP_STAGE_MIN_VIEWPORT_W,
  resetDesktopTableSizeMode,
} from '../../src/lib/desktopTableFit';
import {
  useDesktopTableFit,
  type UseDesktopTableFitResult,
} from '../../src/hooks/useDesktopTableFit';
import { fitSeatToViewport, seatPodPx } from '../../src/components/table/tableGeometry';
import { seatLayoutFor, rotateSeatsForHero } from '../../src/lib/tableSeatGeometry';

function setWindowMetrics(opts: {
  innerWidth: number;
  innerHeight: number;
  screenWidth?: number;
  finePointer?: boolean;
  hoverCapable?: boolean;
  fullscreenElement?: Element | null;
}) {
  Object.defineProperty(window, 'innerWidth', { value: opts.innerWidth, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: opts.innerHeight, configurable: true });
  Object.defineProperty(window, 'outerWidth', { value: opts.innerWidth, configurable: true });
  Object.defineProperty(window, 'screen', {
    value: { width: opts.screenWidth ?? 1920, height: 1080 },
    configurable: true,
  });
  Object.defineProperty(document, 'fullscreenElement', {
    value: opts.fullscreenElement ?? null,
    configurable: true,
  });
  const fine = opts.finePointer ?? true;
  const hover = opts.hoverCapable ?? true;
  window.matchMedia = vi.fn((query: string) => ({
    matches:
      query === '(pointer: fine)' || query === '(any-pointer: fine)'
        ? fine
        : query === '(hover: hover)' || query === '(any-hover: hover)'
          ? hover
          : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

describe('PR 4D — Fullscreen -> split-screen & narrow desktop recovery', () => {
  beforeEach(() => {
    resetDesktopTableSizeMode();
    vi.useFakeTimers();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      return window.setTimeout(() => cb(performance.now()), 16);
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      window.clearTimeout(id);
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('activates desktop Auto-Fit on narrow Windows half-screen split-screen windows (640/683/768px) with stageWidthPx >= 769', () => {
    const cases = [
      { label: '1080p @ 150% half-screen', w: 640, h: 570, screenW: 1280 },
      { label: '768p laptop half-screen', w: 683, h: 618, screenW: 1366 },
      { label: '1080p @ 125% half-screen', w: 768, h: 714, screenW: 1536 },
      { label: 'Tall 1080p half-screen', w: 683, h: 1040, screenW: 1920 },
      { label: 'Tall 768px split-screen', w: 768, h: 980, screenW: 1920 },
    ];

    for (const c of cases) {
      expect(
        isDesktopViewportEligible({
          viewportWidth: c.w,
          viewportHeight: c.h,
          finePointer: true,
          hoverCapable: true,
          screenWidth: c.screenW,
        }),
        c.label
      ).toBe(true);

      const fit = computeDesktopTableFit({
        viewportWidth: c.w,
        viewportHeight: c.h,
        slotWidth: c.w,
        slotHeight: c.h - 49,
        mode: 'auto',
        finePointer: true,
        hoverCapable: true,
        screenWidth: c.screenW,
      });
      expect(fit.eligible, `${c.label} eligible`).toBe(true);
      expect(fit.active, `${c.label} active`).toBe(true);
      expect(fit.stageWidthPx, `${c.label} stageWidthPx >= 769`).toBeGreaterThanOrEqual(
        DESKTOP_STAGE_MIN_VIEWPORT_W
      );
      expect(fit.stageClass, `${c.label} stageClass`).toContain('table-page--desktop-stage');
      expect(fit.scale, `${c.label} scale < 1`).toBeLessThan(1);
    }
  });

  it('keeps phones, iPads, and mobile/tablet emulations 100% untouched', () => {
    const mobileCases = [
      { label: 'iPad portrait', w: 768, h: 1024, fine: false, hover: false, screenW: 768 },
      { label: 'iPad Mini portrait', w: 744, h: 1133, fine: false, hover: false, screenW: 744 },
      {
        label: 'Playwright tablet emulation (screenWidth === viewport)',
        w: 768,
        h: 1024,
        fine: true,
        hover: true,
        screenW: 768,
      },
      { label: 'iPhone 14 Pro Max', w: 430, h: 932, fine: false, hover: false, screenW: 430 },
      {
        label: 'Sub-481px window even on 1920 monitor',
        w: DESKTOP_SPLIT_SCREEN_MIN_VIEWPORT_W - 1,
        h: 700,
        fine: true,
        hover: true,
        screenW: DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W,
      },
      { label: 'Coarse phone landscape', w: 844, h: 390, fine: false, hover: false, screenW: 844 },
    ];

    for (const c of mobileCases) {
      expect(
        isDesktopViewportEligible({
          viewportWidth: c.w,
          viewportHeight: c.h,
          finePointer: c.fine,
          hoverCapable: c.hover,
          screenWidth: c.screenW,
        }),
        c.label
      ).toBe(false);

      const fit = computeDesktopTableFit({
        viewportWidth: c.w,
        viewportHeight: c.h,
        slotWidth: c.w,
        slotHeight: c.h - 49,
        mode: 'auto',
        finePointer: c.fine,
        hoverCapable: c.hover,
        screenWidth: c.screenW,
      });
      expect(fit.eligible, `${c.label} eligible`).toBe(false);
      expect(fit.active, `${c.label} active`).toBe(false);
    }
  });

  it('prevents right-side seats from clamping onto the felt when stageWidthPx exceeds outer viewportWidth', () => {
    // 900x700 split-screen -> stageWidthPx = 1382, unscaled scaler 428x707 centered at offsetLeft 477.
    const rotated = rotateSeatsForHero(seatLayoutFor(9), 1);
    const rightSeats = rotated.filter(({ pos }) => pos.x > 85);
    expect(rightSeats.length).toBeGreaterThan(0);

    for (const { pos } of rightSeats) {
      // Buggy path (outer viewport 900 with stage offsetLeft 477) clamped right seats inward!
      const buggy = fitSeatToViewport(
        pos,
        { w: 428, h: 707 },
        900,
        seatPodPx(900, false, 428, { seats: 9, canvasHeightPx: 707 }),
        477,
        9
      );
      expect(buggy.x).toBeLessThan(pos.x);

      // Fixed path (stageWidthPx 1382 with stage offsetLeft 477) keeps exact ring x!
      const fixed = fitSeatToViewport(
        pos,
        { w: 428, h: 707 },
        1382,
        seatPodPx(1382, false, 428, { seats: 9, canvasHeightPx: 707 }),
        477,
        9
      );
      expect(fixed.x).toBeCloseTo(pos.x, 4);
    }
  });

  it('useDesktopTableFit re-syncs across fullscreenchange -> split-screen -> hidden tab return without stale dimensions', () => {
    setWindowMetrics({ innerWidth: 900, innerHeight: 700, screenWidth: 1920 });
    let latest: UseDesktopTableFitResult | null = null;
    let elementRect = { w: 900, h: 651 };

    function Harness({ isVisible }: { isVisible: boolean }) {
      const ref = useRef<HTMLDivElement | null>(null);
      const setRef = (node: HTMLDivElement | null) => {
        ref.current = node;
        if (node) {
          Object.defineProperty(node, 'clientWidth', {
            get: () => (isVisible ? elementRect.w : 0),
            configurable: true,
          });
          Object.defineProperty(node, 'clientHeight', {
            get: () => (isVisible ? elementRect.h : 0),
            configurable: true,
          });
        }
      };
      latest = useDesktopTableFit(ref, false, isVisible);
      return <div ref={setRef} className="table-page" />;
    }

    const { rerender } = render(<Harness isVisible={true} />);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(latest!.fit.active).toBe(true);
    expect(latest!.slotWidth).toBe(900);
    expect(latest!.slotHeight).toBe(651);
    expect(latest!.isFullscreen).toBe(false);

    // 1. Player enters Fullscreen (1920x1080)
    elementRect = { w: 1920, h: 1031 };
    setWindowMetrics({
      innerWidth: 1920,
      innerHeight: 1080,
      screenWidth: 1920,
      fullscreenElement: document.documentElement,
    });
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'));
      vi.advanceTimersByTime(400);
    });
    expect(latest!.isFullscreen).toBe(true);
    expect(latest!.fit.active).toBe(false);
    expect(latest!.slotWidth).toBe(1920);
    expect(latest!.slotHeight).toBe(1031);

    // 2. Player exits Fullscreen back to narrow Windows split-screen (683x618)
    // Even if fullscreenchange fires BEFORE resize or without a resize event,
    // useDesktopTableFit's fullscreenchange handler + settle re-measures recover cleanly!
    elementRect = { w: 683, h: 569 };
    setWindowMetrics({
      innerWidth: 683,
      innerHeight: 618,
      screenWidth: 1366,
      fullscreenElement: null,
    });
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'));
      vi.advanceTimersByTime(400);
    });
    expect(latest!.isFullscreen).toBe(false);
    expect(latest!.viewportWidth).toBe(683);
    expect(latest!.slotWidth).toBe(683);
    expect(latest!.slotHeight).toBe(569);
    expect(latest!.fit.active).toBe(true);
    expect(latest!.fit.stageWidthPx).toBeGreaterThanOrEqual(769);

    // 3. Tab becomes hidden (`display: none` -> clientWidth/Height = 0) while window resizes
    rerender(<Harness isVisible={false} />);
    setWindowMetrics({
      innerWidth: 1280,
      innerHeight: 700,
      screenWidth: 1920,
      fullscreenElement: null,
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(400);
    });
    // Must NOT overwrite measured slot with full un-embedded viewport height (700 instead of 651)!
    expect(latest!.slotHeight).not.toBe(700);

    // 4. Player switches back to the previously working tab (`isVisible: true`, exact slot 1280x651)
    elementRect = { w: 1280, h: 651 };
    rerender(<Harness isVisible={true} />);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(latest!.slotWidth).toBe(1280);
    expect(latest!.slotHeight).toBe(651);
    expect(latest!.fit.active).toBe(true);
    expect(latest!.fit.stageWidthPx).toBeGreaterThanOrEqual(1280);
  });
});
