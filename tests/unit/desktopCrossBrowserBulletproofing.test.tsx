/**
 * Runtime unit & RTL verification for Phase 5 universal cross-browser
 * bulletproofing (Chrome, Edge, Safari/WebKit, Firefox/Gecko, Brave, Opera).
 */
import React from 'react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetCrossBrowserFitStateForTests,
  _resetDesktopTableFitStoreForTests,
  computeDesktopTableFit,
  DESKTOP_DISPLAY_REPAIR_EVENT,
  evaluateDesktopZoomHint,
  inspectDesktopTableLayoutHealth,
  isDocumentFullscreen,
  isFullscreenSupported,
  markFullscreenExitNow,
  quantizeDesktopScale,
  shouldEnableReducedDesktopEffects,
  subscribeMediaQuery,
  toggleDocumentFullscreen,
  triggerDesktopDisplayRepair,
  wasRecentFullscreenExit,
} from '../../src/lib/desktopTableFit';
import {
  _clearTrackedPopoutWindowsForTests,
  clampPopoutGeometry,
  openTablePopoutWindow,
  postTablePopoutMessage,
  subscribeTablePopoutChannel,
  sweepClosedPopoutWindows,
  TABLE_POPOUT_POSTMESSAGE_KIND,
} from '../../src/lib/desktopMultiTable';
import { useTableKeyboard } from '../../src/hooks/useTableKeyboard';
import { hasSuspendedAudioContext, trackAudioContext } from '../../src/lib/audioContexts';
import {
  cycleDesktopFontScale,
  DEFAULT_DESKTOP_PREFERENCES,
  getDesktopPreferences,
  normalizeDesktopPreferences,
  resetAllDesktopPreferences,
  updateDesktopPreferences,
} from '../../src/lib/desktopPreferences';
import * as openExternal from '../../src/lib/openExternal';

describe('Phase 5 universal cross-browser desktop bulletproofing', () => {
  beforeEach(() => {
    _resetDesktopTableFitStoreForTests();
    _resetCrossBrowserFitStateForTests();
    _clearTrackedPopoutWindowsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('scale quantization & Firefox zoom detection', () => {
    it('quantizeDesktopScale snaps strictly downward to whole physical pixels without overflowing slotHeight', () => {
      const slotHeight = 570;
      const canonicalH = 900;
      const rawScale = slotHeight / canonicalH; // 0.633333...
      for (const dpr of [1, 1.25, 1.5, 2]) {
        const q = quantizeDesktopScale(rawScale, canonicalH, dpr);
        expect(q).toBeLessThanOrEqual(rawScale + 1e-9);
        expect(canonicalH * q).toBeLessThanOrEqual(slotHeight + 0.001);
        expect(q).toBeGreaterThanOrEqual(0.5);
      }
    });

    it('computeDesktopTableFit uses devicePixelRatio quantization and stays within slotHeight', () => {
      const fit = computeDesktopTableFit({
        viewportWidth: 1280,
        viewportHeight: 618,
        slotWidth: 1280,
        slotHeight: 540,
        mode: 'auto',
        finePointer: true,
        hoverCapable: true,
        screenWidth: 1920,
        devicePixelRatio: 1.25,
      });
      expect(fit.active).toBe(true);
      expect(fit.stageHeightPx * fit.scale).toBeLessThanOrEqual(540 + 0.01);
    });

    it('evaluateDesktopZoomHint detects Firefox fractional zoom even when outerWidth/innerWidth stays 1.0', () => {
      const fit = computeDesktopTableFit({
        viewportWidth: 1120,
        viewportHeight: 620,
        slotWidth: 1120,
        slotHeight: 542,
        mode: 'auto',
        finePointer: true,
        hoverCapable: true,
        screenWidth: 1920,
        devicePixelRatio: 1.3333,
      });
      const hint = evaluateDesktopZoomHint({
        fit,
        devicePixelRatio: 1.3333,
        outerWidth: 1120,
        innerWidth: 1120,
        isFullscreen: false,
        dismissed: false,
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
      });
      expect(hint.showHint).toBe(true);
      expect(hint.reason).toBe('browser_zoom');
    });
  });

  describe('Safari webkit fullscreen, capability gating & Escape grace', () => {
    it('detects webkitFullscreenElement and dispatches webkitRequestFullscreen / webkitExitFullscreen', async () => {
      const reqSpy = vi.fn();
      const exitSpy = vi.fn();
      const doc = document as unknown as Record<string, unknown>;
      const el = document.documentElement as unknown as Record<string, unknown>;
      const origFsEnabled = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled');
      const origReq = el.requestFullscreen;
      const origExit = doc.exitFullscreen;

      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        value: undefined,
      });
      doc.webkitFullscreenEnabled = true;
      doc.webkitFullscreenElement = null;
      doc.exitFullscreen = undefined;
      doc.webkitExitFullscreen = exitSpy;
      el.requestFullscreen = undefined;
      el.webkitRequestFullscreen = reqSpy;

      try {
        expect(isFullscreenSupported()).toBe(true);
        expect(isDocumentFullscreen()).toBe(false);

        const entered = await toggleDocumentFullscreen();
        expect(entered).toBe(true);
        expect(reqSpy).toHaveBeenCalledTimes(1);

        doc.webkitFullscreenElement = document.documentElement;
        expect(isDocumentFullscreen()).toBe(true);

        const exited = await toggleDocumentFullscreen();
        expect(exited).toBe(false);
        expect(exitSpy).toHaveBeenCalledTimes(1);
      } finally {
        if (origFsEnabled) {
          Object.defineProperty(document, 'fullscreenEnabled', origFsEnabled);
        } else {
          delete doc.fullscreenEnabled;
        }
        delete doc.webkitFullscreenEnabled;
        delete doc.webkitFullscreenElement;
        delete doc.webkitExitFullscreen;
        doc.exitFullscreen = origExit;
        el.requestFullscreen = origReq;
        delete el.webkitRequestFullscreen;
      }
    });

    it('returns false from isFullscreenSupported in sandboxed iframes / iOS Safari without fullscreen API', () => {
      const doc = document as unknown as Record<string, unknown>;
      const el = document.documentElement as unknown as Record<string, unknown>;
      const origFsEnabled = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled');
      const origReq = el.requestFullscreen;

      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
      doc.webkitFullscreenEnabled = false;
      el.requestFullscreen = undefined;
      el.webkitRequestFullscreen = undefined;

      try {
        expect(isFullscreenSupported()).toBe(false);
      } finally {
        if (origFsEnabled) {
          Object.defineProperty(document, 'fullscreenEnabled', origFsEnabled);
        } else {
          delete doc.fullscreenEnabled;
        }
        delete doc.webkitFullscreenEnabled;
        el.requestFullscreen = origReq;
        delete el.webkitRequestFullscreen;
      }
    });

    it('prevents Escape from disarming armed pre-action within 180ms of exiting fullscreen', () => {
      const onDisarmPreAction = vi.fn();
      const onClosePanel = vi.fn();
      renderHook(() =>
        useTableKeyboard({
          isActive: true,
          isHeroTurn: false,
          isSpectator: false,
          isModalOpen: false,
          isSizingOpen: false,
          onDisarmPreAction,
          onClosePanel,
        })
      );

      markFullscreenExitNow(Date.now());
      expect(wasRecentFullscreenExit()).toBe(true);

      act(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      expect(onDisarmPreAction).not.toHaveBeenCalled();
      expect(onClosePanel).toHaveBeenCalledTimes(1);

      // Once outside the 180ms grace window, Escape disarms pre-actions normally.
      markFullscreenExitNow(Date.now() - 500);
      expect(wasRecentFullscreenExit()).toBe(false);

      act(() => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      expect(onDisarmPreAction).toHaveBeenCalledTimes(1);
    });
  });

  describe('legacy MediaQueryList, Fix Display Alt+0, reduced effects & layout health inspector', () => {
    it('subscribeMediaQuery falls back cleanly to legacy addListener / removeListener', () => {
      const addListener = vi.fn();
      const removeListener = vi.fn();
      const legacyMql = {
        matches: false,
        media: '(pointer: fine)',
        addListener,
        removeListener,
      } as unknown as MediaQueryList;
      const cb = vi.fn();
      const unsub = subscribeMediaQuery(legacyMql, cb);
      expect(addListener).toHaveBeenCalledWith(cb);
      unsub();
      expect(removeListener).toHaveBeenCalledWith(cb);
    });

    it('Alt+0 invokes onFixDisplay and triggerDesktopDisplayRepair emits DESKTOP_DISPLAY_REPAIR_EVENT', () => {
      const onFixDisplay = vi.fn();
      const repairSpy = vi.fn();
      window.addEventListener(DESKTOP_DISPLAY_REPAIR_EVENT, repairSpy);

      try {
        renderHook(() =>
          useTableKeyboard({
            isActive: true,
            isHeroTurn: false,
            isSpectator: false,
            isModalOpen: false,
            isSizingOpen: false,
            onFixDisplay,
          })
        );
        act(() => {
          fireEvent.keyDown(window, { key: 'º', code: 'Digit0', altKey: true });
        });
        expect(onFixDisplay).toHaveBeenCalledTimes(1);

        triggerDesktopDisplayRepair();
        expect(repairSpy).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener(DESKTOP_DISPLAY_REPAIR_EVENT, repairSpy);
      }
    });

    it('shouldEnableReducedDesktopEffects activates on reduced-transparency, software GPU, or low-core tiled grids', () => {
      expect(
        shouldEnableReducedDesktopEffects({
          isTiledGrid: false,
          prefersReducedTransparency: true,
          softwareRenderer: false,
        })
      ).toBe(true);
      expect(
        shouldEnableReducedDesktopEffects({
          isTiledGrid: false,
          prefersReducedTransparency: false,
          softwareRenderer: true,
        })
      ).toBe(true);
      expect(
        shouldEnableReducedDesktopEffects({
          isTiledGrid: true,
          hardwareConcurrency: 2,
          deviceMemory: 8,
          prefersReducedTransparency: false,
          softwareRenderer: false,
        })
      ).toBe(true);
      expect(
        shouldEnableReducedDesktopEffects({
          isTiledGrid: true,
          hardwareConcurrency: 8,
          deviceMemory: 16,
          prefersReducedTransparency: false,
          softwareRenderer: false,
        })
      ).toBe(false);
    });

    it('inspectDesktopTableLayoutHealth flags clipped ActionPanel and severely occluded opponent card backs', () => {
      const root = document.createElement('div');
      const ap = document.createElement('div');
      ap.className = 'action-panel';
      ap.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 680,
          right: 900,
          bottom: 760,
          width: 900,
          height: 80,
          x: 0,
          y: 680,
          toJSON: () => ({}),
        }) as DOMRect;
      root.appendChild(ap);

      const seat = document.createElement('div');
      seat.className = 'seat seat--in-hand';
      const info = document.createElement('div');
      info.className = 'seat__info';
      info.getBoundingClientRect = () =>
        ({
          left: 200,
          top: 200,
          right: 320,
          bottom: 260,
          width: 120,
          height: 60,
          x: 200,
          y: 200,
          toJSON: () => ({}),
        }) as DOMRect;
      const cards = document.createElement('div');
      cards.className = 'seat__cards seat__cards--opponent';
      cards.getBoundingClientRect = () =>
        ({
          left: 210,
          top: 205,
          right: 270,
          bottom: 255,
          width: 60,
          height: 50,
          x: 210,
          y: 205,
          toJSON: () => ({}),
        }) as DOMRect;
      seat.appendChild(info);
      seat.appendChild(cards);
      root.appendChild(seat);

      const report = inspectDesktopTableLayoutHealth(root, {
        viewportWidth: 1280,
        viewportHeight: 720,
        dpr: 1,
        scale: 0.8,
        isFullscreen: false,
        mode: 'auto',
      });
      expect(report.anomalyCount).toBe(2);
      expect(report.anomalies).toContain('action_panel_clipped_bottom');
      expect(report.anomalies).toContain('opponent_cards_occluded');
    });
  });

  describe('pop-out ghost-monitor clamp, 3rd postMessage tier, closed sweep & audio unlock', () => {
    it('clampPopoutGeometry clamps strictly onto primary monitor when isExtended is false', () => {
      const clamped = clampPopoutGeometry(
        { left: 2200, top: 100, width: 620, height: 900 },
        { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, isExtended: false }
      );
      expect(clamped.left).toBeGreaterThanOrEqual(0);
      expect(clamped.left + clamped.width).toBeLessThanOrEqual(1920);
      expect(clamped.top).toBeGreaterThanOrEqual(0);
      expect(clamped.top + clamped.height).toBeLessThanOrEqual(1040);
    });

    it('delivers same-origin window.postMessage relay messages, rejects cross-origin, and deduplicates twin transports', () => {
      const received: Array<{ type: string; tableId: string }> = [];
      const unsub = subscribeTablePopoutChannel((msg) => {
        received.push({ type: msg.type, tableId: msg.tableId });
      });

      try {
        // Cross-origin message must be strictly rejected
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://evil.example.com',
            data: {
              kind: TABLE_POPOUT_POSTMESSAGE_KIND,
              msg: { type: 'POPOUT_FOCUS', tableId: 't-spoof', senderId: 's1' },
            },
          })
        );
        expect(received).toHaveLength(0);

        // Same-origin postMessage delivers cleanly
        const msg = { type: 'POPOUT_CLOSED' as const, tableId: 't-1', senderId: 'pop-1' };
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: { kind: TABLE_POPOUT_POSTMESSAGE_KIND, msg },
          })
        );
        expect(received).toHaveLength(1);
        expect(received[0]).toEqual({ type: 'POPOUT_CLOSED', tableId: 't-1' });
      } finally {
        unsub();
      }
    });

    it('tracks opened pop-out windows, forwards postMessage to them, and sweeps closed child handles', () => {
      const fakeChild = {
        closed: false,
        focus: vi.fn(),
        postMessage: vi.fn(),
      } as unknown as Window;
      vi.spyOn(openExternal, 'openNamedWindow').mockReturnValue(fakeChild);

      const res = openTablePopoutWindow('tbl-safari-1', 'main');
      expect(res.opened).toBe(true);
      expect(fakeChild.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: TABLE_POPOUT_POSTMESSAGE_KIND,
          msg: expect.objectContaining({ type: 'POPOUT_OPENED', tableId: 'tbl-safari-1' }),
        }),
        window.location.origin
      );

      postTablePopoutMessage({
        type: 'POPOUT_MUTE_SYNC',
        tableId: 'tbl-safari-1',
        muted: true,
        senderId: 'main',
      });
      expect(fakeChild.postMessage).toHaveBeenCalledTimes(2);

      expect(sweepClosedPopoutWindows()).toEqual([]);
      (fakeChild as unknown as { closed: boolean }).closed = true;
      expect(sweepClosedPopoutWindows()).toEqual(['tbl-safari-1']);
      expect(sweepClosedPopoutWindows()).toEqual([]);
    });

    it('hasSuspendedAudioContext reports true when a tracked AudioContext is suspended', () => {
      const fakeCtx = {
        state: 'suspended',
        resume: vi.fn().mockResolvedValue(undefined),
      } as unknown as AudioContext;
      trackAudioContext(fakeCtx);
      expect(hasSuspendedAudioContext()).toBe(true);
      (fakeCtx as unknown as { state: string }).state = 'running';
      expect(hasSuspendedAudioContext()).toBe(false);
    });
  });

  describe('SeatSlot & ActionPanel runtime cross-browser contracts', () => {
    it('renders deterministic .seat__wager-group--allin, translate="no", and dismisses hover-inspect on window blur', async () => {
      const { default: SeatSlot } = await import('../../src/components/table/SeatSlot');
      const { container } = render(
        <SeatSlot
          seatNumber={2}
          maxPlayers={6}
          bigBlind={100}
          player={{
            id: 'opp-1',
            seat: 2,
            name: 'Villain',
            stack: 0,
            isHero: false,
            status: 'all_in',
            cards: [],
          }}
          isActive={false}
          isDealer={false}
          position="UTG"
          lastAction="all_in"
          lastBetAmount={500}
          hasNote={false}
          onQuickNote={() => {}}
        />
      );
      expect(container.querySelector('.seat__wager-group.seat__wager-group--allin')).not.toBeNull();
      expect(container.querySelector('.seat__allin-puck')?.getAttribute('translate')).toBe('no');
      expect(container.querySelector('.seat__position-badge')?.getAttribute('translate')).toBe(
        'no'
      );
      expect(container.querySelector('.seat__stack')?.getAttribute('translate')).toBe('no');

      const info = container.querySelector('.seat__info') as HTMLElement;
      fireEvent.pointerEnter(info, { pointerType: 'mouse' });
      expect(container.querySelector('.seat__hover-inspect')).not.toBeNull();

      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      expect(container.querySelector('.seat__hover-inspect')).toBeNull();
    });

    it('persists, sanitizes, cycles, and resets desktopFontScale preference cleanly', () => {
      resetAllDesktopPreferences('user-font-test');
      expect(getDesktopPreferences('user-font-test').desktopFontScale).toBe('standard');
      expect(cycleDesktopFontScale('standard')).toBe('large');
      expect(cycleDesktopFontScale('large')).toBe('xlarge');
      expect(cycleDesktopFontScale('xlarge')).toBe('standard');

      updateDesktopPreferences({ desktopFontScale: 'large' }, 'user-font-test');
      expect(getDesktopPreferences('user-font-test').desktopFontScale).toBe('large');
      expect(
        normalizeDesktopPreferences({ ...DEFAULT_DESKTOP_PREFERENCES, desktopFontScale: 'giant' })
          .desktopFontScale
      ).toBe('standard');

      resetAllDesktopPreferences('user-font-test');
      expect(getDesktopPreferences('user-font-test').desktopFontScale).toBe('standard');
    });
  });
});
