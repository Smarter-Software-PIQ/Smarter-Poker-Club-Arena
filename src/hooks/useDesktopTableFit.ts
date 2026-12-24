import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from 'react';
import { shouldUseDesktopLandscape } from '../lib/desktopLandscapeGeometry';
import {
  computeDesktopTableFit,
  DESKTOP_DISPLAY_REPAIR_EVENT,
  DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W,
  dismissDesktopZoomHint,
  evaluateDesktopZoomHint,
  getDesktopFitPreferenceForDpr,
  getDesktopTableSizeMode,
  isDesktopZoomHintDismissed,
  isDocumentFullscreen,
  isFullscreenSupported,
  markFullscreenExitNow,
  setDesktopFitPreferenceForDpr,
  subscribeDesktopFitPreference,
  subscribeDesktopTableSizeMode,
  subscribeDesktopZoomHintDismissed,
  subscribeMediaQuery,
  triggerDesktopDisplayRepair,
  type DesktopFitDisplayPreference,
  type DesktopTableFitResult,
  type DesktopTableSizeMode,
  type DesktopZoomHintState,
} from '../lib/desktopTableFit';

export interface UseDesktopTableFitResult {
  readonly fit: DesktopTableFitResult;
  readonly stageStyle: CSSProperties | undefined;
  readonly zoomHint: DesktopZoomHintState;
  readonly dismissZoomHint: () => void;
  readonly fitPreference: DesktopFitDisplayPreference | null;
  readonly saveFitPreference: (preference: DesktopFitDisplayPreference) => void;
  readonly slotWidth: number;
  readonly slotHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly isFullscreen: boolean;
  readonly fullscreenSupported: boolean;
  readonly repairDisplay: () => void;
}

interface ViewportSnapshot {
  w: number;
  h: number;
  outerW: number;
  dpr: number;
  visualScale: number;
  finePointer: boolean;
  hoverCapable: boolean;
  screenWidth: number;
}

function readViewport(): ViewportSnapshot {
  if (typeof window === 'undefined') {
    return {
      w: 1024,
      h: 768,
      outerW: 1024,
      dpr: 1,
      visualScale: 1,
      finePointer: false,
      hoverCapable: false,
      screenWidth: 1024,
    };
  }
  const finePrimary = window.matchMedia?.('(pointer: fine)').matches === true;
  const anyFine = window.matchMedia?.('(any-pointer: fine)').matches === true;
  const hoverCapable =
    window.matchMedia?.('(hover: hover)').matches === true ||
    window.matchMedia?.('(any-hover: hover)').matches === true;
  const screenWidth = typeof screen !== 'undefined' ? screen.width || 0 : 0;
  // Treat 2-in-1 touchscreen Windows laptops with an attached mouse/trackpad
  // as fine-pointer ONLY when hover is also supported on a desktop-sized screen.
  const finePointer =
    finePrimary || (anyFine && hoverCapable && screenWidth >= DESKTOP_SPLIT_SCREEN_MIN_SCREEN_W);
  return {
    w: window.innerWidth,
    h: window.innerHeight,
    outerW: window.outerWidth || window.innerWidth,
    dpr: window.devicePixelRatio || 1,
    visualScale: window.visualViewport?.scale ?? 1,
    finePointer,
    hoverCapable,
    screenWidth,
  };
}

function sameViewport(prev: ViewportSnapshot, next: ViewportSnapshot): boolean {
  return (
    prev.w === next.w &&
    prev.h === next.h &&
    prev.outerW === next.outerW &&
    prev.dpr === next.dpr &&
    prev.visualScale === next.visualScale &&
    prev.finePointer === next.finePointer &&
    prev.hoverCapable === next.hoverCapable &&
    prev.screenWidth === next.screenWidth
  );
}

function readTileModeFor(el: HTMLDivElement | null): 'none' | 'legacy' | 'interactive' {
  if (!el) return 'none';
  const tileCell = el.closest('.multi-table-grid__cell');
  if (!tileCell) return 'none';
  return tileCell.classList.contains('multi-table-grid__cell--interactive')
    ? 'interactive'
    : 'legacy';
}

/**
 * Measures this table's actual outer slot (`.table-page`) and computes the
 * desktop canonical auto-fit stage. Its viewport-only scale is also exposed
 * to keep the tournament gap at two rendered pixels; no control or dock
 * measurement enters the felt's static reserve graph.
 *
 * Automatically yields on phones, portrait tablets (<= 768px), phone landscape
 * (<= 500px tall), and MultiTablePage legacy tile-view cells. Synchronizes cleanly
 * across fullscreen enter/exit, Windows Snap split-screen animations, and hidden
 * multi-table tab switches (`display: none -> visible`).
 */
export function useDesktopTableFit(
  pageRootRef: RefObject<HTMLDivElement | null>,
  disabled = false,
  isVisible = true,
  landscapeOvalPref = false
): UseDesktopTableFitResult {
  const mode = useSyncExternalStore<DesktopTableSizeMode>(
    subscribeDesktopTableSizeMode,
    getDesktopTableSizeMode,
    () => 'auto'
  );
  const hintDismissed = useSyncExternalStore(
    subscribeDesktopZoomHintDismissed,
    isDesktopZoomHintDismissed,
    () => false
  );

  const [viewport, setViewport] = useState(readViewport);
  const fitPreference = useSyncExternalStore<DesktopFitDisplayPreference | null>(
    subscribeDesktopFitPreference,
    () => getDesktopFitPreferenceForDpr(viewport.dpr),
    () => null
  );
  const [slot, setSlot] = useState<{ w: number; h: number }>(() => {
    const initial = readViewport();
    return { w: initial.w, h: initial.h };
  });
  const [tileMode, setTileMode] = useState<'none' | 'legacy' | 'interactive'>('none');
  const [isFullscreen, setIsFullscreen] = useState(isDocumentFullscreen);
  const [fullscreenSupported, setFullscreenSupported] = useState(isFullscreenSupported);
  const hasMeasuredElementRef = useRef(false);
  const lastFocusMetricsRef = useRef<ViewportSnapshot>(viewport);
  const wasFullscreenRef = useRef(isFullscreen);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let rafId: number | null = null;
    const settleTimers = new Set<number>();

    const clearSettleTimers = () => {
      for (const id of settleTimers) window.clearTimeout(id);
      settleTimers.clear();
    };

    const syncViewportAndElement = () => {
      rafId = null;
      const next = readViewport();
      lastFocusMetricsRef.current = next;
      setViewport((prev) => (sameViewport(prev, next) ? prev : next));
      const nowFs = isDocumentFullscreen();
      if (wasFullscreenRef.current && !nowFs) {
        markFullscreenExitNow();
      }
      wasFullscreenRef.current = nowFs;
      setIsFullscreen(nowFs);
      setFullscreenSupported(isFullscreenSupported());
      const el = pageRootRef.current;
      if (el) {
        const nextTileMode = readTileModeFor(el);
        setTileMode((prev) => (prev === nextTileMode ? prev : nextTileMode));
        if (el.clientWidth > 0 && el.clientHeight > 0) {
          hasMeasuredElementRef.current = true;
          const w = el.clientWidth;
          const h = el.clientHeight;
          setSlot((prev) =>
            Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }
          );
        }
      }
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(syncViewportAndElement);
    };

    // Bounded one-shot post-transition settle re-measures for OS fullscreen
    // exit / Windows Snap animations where final clientWidth/clientHeight land
    // 100–320ms after `fullscreenchange` or the last `resize` event.
    const scheduleSettledSync = (delays: readonly number[]) => {
      scheduleSync();
      clearSettleTimers();
      for (const delay of delays) {
        const id = window.setTimeout(() => {
          settleTimers.delete(id);
          scheduleSync();
        }, delay);
        settleTimers.add(id);
      }
    };

    const onResize = () => scheduleSettledSync([160]);
    const onFullscreen = () => {
      const nowFs = isDocumentFullscreen();
      if (wasFullscreenRef.current && !nowFs) {
        markFullscreenExitNow();
      }
      wasFullscreenRef.current = nowFs;
      scheduleSettledSync([120, 320]);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        scheduleSettledSync([120, 320]);
      }
    };
    const onPageShow = () => scheduleSettledSync([120, 320]);
    // USB-C / HDMI dock hot-plug & OS sleep/wake recovery: only trigger a
    // bounded settle pass when display metrics actually shifted since last read.
    const onWindowFocus = () => {
      const current = readViewport();
      if (!sameViewport(lastFocusMetricsRef.current, current)) {
        scheduleSettledSync([120, 320]);
      }
    };
    const onDisplayRepair = () => scheduleSettledSync([60, 180]);

    window.addEventListener('resize', onResize);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener(DESKTOP_DISPLAY_REPAIR_EVENT, onDisplayRepair);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('webkitfullscreenchange', onFullscreen);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', scheduleSync);
    vv?.addEventListener('scroll', scheduleSync);
    const screenOrientation = typeof screen !== 'undefined' ? screen.orientation : undefined;
    screenOrientation?.addEventListener?.('change', onFullscreen);

    // Sync browser F11 fullscreen and live hybrid input (Surface/iPad Magic Keyboard)
    // media queries with legacy Safari < 14 addListener fallback.
    const unsubFsMql = subscribeMediaQuery(
      window.matchMedia?.('(display-mode: fullscreen)'),
      onFullscreen
    );
    const unsubPointerMql = subscribeMediaQuery(
      window.matchMedia?.('(pointer: fine)'),
      scheduleSync
    );
    const unsubAnyPointerMql = subscribeMediaQuery(
      window.matchMedia?.('(any-pointer: fine)'),
      scheduleSync
    );
    const unsubHoverMql = subscribeMediaQuery(window.matchMedia?.('(hover: hover)'), scheduleSync);
    const unsubAnyHoverMql = subscribeMediaQuery(
      window.matchMedia?.('(any-hover: hover)'),
      scheduleSync
    );

    // Multi-monitor DPI change listener: re-arms whenever window.devicePixelRatio
    // shifts (e.g. dragging Chrome between a 150% laptop screen and 100% monitor).
    let unsubDprMql: (() => void) | null = null;
    let disposed = false;
    const armDprWatch = () => {
      if (disposed || !window.matchMedia) return;
      const dpr = window.devicePixelRatio || 1;
      unsubDprMql = subscribeMediaQuery(window.matchMedia(`(resolution: ${dpr}dppx)`), () => {
        unsubDprMql?.();
        unsubDprMql = null;
        scheduleSettledSync([120, 320]);
        armDprWatch();
      });
    };
    armDprWatch();

    return () => {
      disposed = true;
      clearSettleTimers();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      unsubDprMql?.();
      unsubFsMql();
      unsubPointerMql();
      unsubAnyPointerMql();
      unsubHoverMql();
      unsubAnyHoverMql();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener(DESKTOP_DISPLAY_REPAIR_EVENT, onDisplayRepair);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('webkitfullscreenchange', onFullscreen);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      vv?.removeEventListener('resize', scheduleSync);
      vv?.removeEventListener('scroll', scheduleSync);
      screenOrientation?.removeEventListener?.('change', onFullscreen);
    };
  }, [pageRootRef]);

  useEffect(() => {
    const el = pageRootRef.current;
    if (!el) return;
    let cancelled = false;

    const syncSlot = (w: number, h: number, measuredFromElement: boolean) => {
      if (cancelled) return;
      const nextTileMode = readTileModeFor(el);
      setTileMode((prev) => (prev === nextTileMode ? prev : nextTileMode));
      if (w > 0 && h > 0) {
        if (measuredFromElement) hasMeasuredElementRef.current = true;
        setSlot((prev) => (Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }));
      }
    };

    const initialTileMode = readTileModeFor(el);
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      syncSlot(el.clientWidth, el.clientHeight, true);
    } else if (isVisible && initialTileMode === 'none' && !hasMeasuredElementRef.current) {
      const initialVp = readViewport();
      syncSlot(initialVp.w, initialVp.h, false);
    }

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        if (cancelled) return;
        const r = entries[0]?.contentRect;
        if (!r || r.width <= 0 || r.height <= 0) return;
        syncSlot(r.width, r.height, true);
      });
      ro.observe(el);
    }

    let mo: MutationObserver | null = null;
    const tileCell = el.closest('.multi-table-grid__cell');
    if (tileCell && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => {
        if (cancelled) return;
        syncSlot(el.clientWidth, el.clientHeight, el.clientWidth > 0 && el.clientHeight > 0);
      });
      mo.observe(tileCell, { attributes: true, attributeFilter: ['class'] });
    }

    return () => {
      cancelled = true;
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [pageRootRef, isVisible]);

  // Synchronously re-measure on visibility return (`display: none` -> visible),
  // fullscreen transitions, or viewport changes so switching back to any
  // previously opened tab immediately recovers exact visible slot dimensions
  // without ever letting a `display: none` (`0x0`) tab clobber `slot`.
  useLayoutEffect(() => {
    if (!isVisible) return;
    const el = pageRootRef.current;
    if (!el) return;

    const measureNow = () => {
      const nextVp = readViewport();
      setViewport((prev) => (sameViewport(prev, nextVp) ? prev : nextVp));
      setIsFullscreen(isDocumentFullscreen());
      const nextTileMode = readTileModeFor(el);
      setTileMode((prev) => (prev === nextTileMode ? prev : nextTileMode));
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        hasMeasuredElementRef.current = true;
        const w = el.clientWidth;
        const h = el.clientHeight;
        setSlot((prev) => (Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }));
      } else if (
        nextTileMode === 'none' &&
        !hasMeasuredElementRef.current &&
        nextVp.w > 0 &&
        nextVp.h > 0
      ) {
        setSlot((prev) =>
          Math.abs(prev.w - nextVp.w) < 1 && Math.abs(prev.h - nextVp.h) < 1
            ? prev
            : { w: nextVp.w, h: nextVp.h }
        );
      }
    };

    measureNow();
    if (typeof window === 'undefined') return;
    const rafId = window.requestAnimationFrame(measureNow);
    return () => window.cancelAnimationFrame(rafId);
  }, [pageRootRef, isVisible, isFullscreen, viewport.w, viewport.h]);

  const fit = useMemo(
    () =>
      computeDesktopTableFit({
        viewportWidth: viewport.w,
        viewportHeight: viewport.h,
        slotWidth: slot.w,
        slotHeight: slot.h,
        mode: tileMode === 'interactive' ? 'auto' : mode,
        disabled: disabled || tileMode === 'legacy',
        allowCompactSlot: tileMode === 'interactive',
        finePointer: viewport.finePointer,
        hoverCapable: viewport.hoverCapable,
        screenWidth: viewport.screenWidth,
        devicePixelRatio: viewport.dpr,
        landscapeOvalActive: shouldUseDesktopLandscape({
          enabled: landscapeOvalPref,
          viewportWidth: viewport.w,
          viewportHeight: viewport.h,
          isMultiTable: tileMode !== 'none',
        }),
      }),
    [
      viewport.w,
      viewport.h,
      viewport.dpr,
      viewport.finePointer,
      viewport.hoverCapable,
      viewport.screenWidth,
      slot.w,
      slot.h,
      mode,
      disabled,
      tileMode,
      landscapeOvalPref,
    ]
  );

  const stageStyle = useMemo<
    (CSSProperties & { '--sp-desktop-fit-scale': number }) | undefined
  >(() => {
    if (!fit.active) return undefined;
    return {
      '--sp-desktop-fit-scale': fit.scale,
      width: `${fit.stageWidthPx}px`,
      height: `${fit.stageHeightPx}px`,
      transform: `scale(${fit.scale})`,
      transformOrigin: 'top left',
    };
  }, [fit.active, fit.stageWidthPx, fit.stageHeightPx, fit.scale]);

  const zoomHint = useMemo(
    () =>
      evaluateDesktopZoomHint({
        fit,
        dismissed: hintDismissed,
        savedPreference: fitPreference,
        devicePixelRatio: viewport.dpr,
        screenHeight: typeof screen !== 'undefined' ? screen.height : undefined,
        viewportHeight: viewport.h,
        outerWidth: viewport.outerW,
        innerWidth: viewport.w,
        visualViewportScale: viewport.visualScale,
        isFullscreen,
      }),
    [
      fit,
      hintDismissed,
      fitPreference,
      viewport.dpr,
      viewport.h,
      viewport.outerW,
      viewport.w,
      viewport.visualScale,
      isFullscreen,
    ]
  );

  const saveFitPreference = useMemo(
    () => (preference: DesktopFitDisplayPreference) =>
      setDesktopFitPreferenceForDpr(preference, viewport.dpr),
    [viewport.dpr]
  );

  return {
    fit,
    stageStyle,
    zoomHint,
    dismissZoomHint: dismissDesktopZoomHint,
    fitPreference,
    saveFitPreference,
    slotWidth: slot.w,
    slotHeight: slot.h,
    viewportWidth: viewport.w,
    viewportHeight: viewport.h,
    isFullscreen,
    fullscreenSupported,
    repairDisplay: triggerDesktopDisplayRepair,
  };
}
