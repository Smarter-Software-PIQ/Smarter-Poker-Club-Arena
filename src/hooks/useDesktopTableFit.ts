import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefObject,
} from 'react';
import {
  computeDesktopTableFit,
  dismissDesktopZoomHint,
  evaluateDesktopZoomHint,
  getDesktopTableSizeMode,
  isDesktopZoomHintDismissed,
  isDocumentFullscreen,
  subscribeDesktopTableSizeMode,
  subscribeDesktopZoomHintDismissed,
  type DesktopTableFitResult,
  type DesktopTableSizeMode,
  type DesktopZoomHintState,
} from '../lib/desktopTableFit';

export interface UseDesktopTableFitResult {
  readonly fit: DesktopTableFitResult;
  readonly stageStyle: CSSProperties | undefined;
  readonly zoomHint: DesktopZoomHintState;
  readonly dismissZoomHint: () => void;
  readonly slotWidth: number;
  readonly slotHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly isFullscreen: boolean;
}

function readViewport(): {
  w: number;
  h: number;
  outerW: number;
  dpr: number;
  visualScale: number;
  finePointer: boolean;
} {
  if (typeof window === 'undefined') {
    return { w: 1024, h: 768, outerW: 1024, dpr: 1, visualScale: 1, finePointer: false };
  }
  return {
    w: window.innerWidth,
    h: window.innerHeight,
    outerW: window.outerWidth || window.innerWidth,
    dpr: window.devicePixelRatio || 1,
    visualScale: window.visualViewport?.scale ?? 1,
    finePointer: window.matchMedia?.('(pointer: fine)').matches === true,
  };
}

/**
 * Measures this table's actual outer slot (`.table-page`) and computes the
 * desktop canonical auto-fit stage without writing any CSS custom property
 * inside the felt's static reserve graph.
 *
 * Automatically yields on phones, portrait tablets (<= 768px), phone landscape
 * (<= 500px tall), and MultiTablePage tile-view cells.
 */
export function useDesktopTableFit(
  pageRootRef: RefObject<HTMLDivElement | null>,
  disabled = false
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
  const [slot, setSlot] = useState<{ w: number; h: number }>(() => {
    const initial = readViewport();
    return { w: initial.w, h: initial.h };
  });
  const [tileMode, setTileMode] = useState<'none' | 'legacy' | 'interactive'>('none');
  const [isFullscreen, setIsFullscreen] = useState(isDocumentFullscreen);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let rafId: number | null = null;
    const syncViewport = () => {
      rafId = null;
      const next = readViewport();
      setViewport((prev) =>
        prev.w === next.w &&
        prev.h === next.h &&
        prev.outerW === next.outerW &&
        prev.dpr === next.dpr &&
        prev.visualScale === next.visualScale &&
        prev.finePointer === next.finePointer
          ? prev
          : next
      );
      setIsFullscreen(isDocumentFullscreen());
    };
    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(syncViewport);
    };
    const onFullscreen = () => setIsFullscreen(isDocumentFullscreen());

    window.addEventListener('resize', scheduleSync);
    document.addEventListener('fullscreenchange', onFullscreen);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', scheduleSync);

    // Sync browser F11 fullscreen transitions via display-mode media query.
    const fsMql = window.matchMedia?.('(display-mode: fullscreen)');
    fsMql?.addEventListener?.('change', onFullscreen);

    // Multi-monitor DPI change listener: re-arms whenever window.devicePixelRatio
    // shifts (e.g. dragging Chrome between a 150% laptop screen and 100% monitor).
    let dprMql: MediaQueryList | null = null;
    let activeDprHandler: (() => void) | null = null;
    let disposed = false;
    const armDprWatch = () => {
      if (disposed || !window.matchMedia) return;
      const dpr = window.devicePixelRatio || 1;
      dprMql = window.matchMedia(`(resolution: ${dpr}dppx)`);
      const onDprChange = () => {
        if (dprMql && activeDprHandler) {
          dprMql.removeEventListener?.('change', activeDprHandler);
        }
        activeDprHandler = null;
        scheduleSync();
        armDprWatch();
      };
      activeDprHandler = onDprChange;
      dprMql.addEventListener?.('change', onDprChange);
    };
    armDprWatch();

    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (dprMql && activeDprHandler) {
        dprMql.removeEventListener?.('change', activeDprHandler);
      }
      window.removeEventListener('resize', scheduleSync);
      document.removeEventListener('fullscreenchange', onFullscreen);
      vv?.removeEventListener('resize', scheduleSync);
      fsMql?.removeEventListener?.('change', onFullscreen);
    };
  }, []);

  useEffect(() => {
    const el = pageRootRef.current;
    if (!el) return;
    let cancelled = false;

    const readTileMode = (): 'none' | 'legacy' | 'interactive' => {
      const tileCell = el.closest('.multi-table-grid__cell');
      if (!tileCell) return 'none';
      return tileCell.classList.contains('multi-table-grid__cell--interactive')
        ? 'interactive'
        : 'legacy';
    };

    const syncSlot = (w: number, h: number) => {
      if (cancelled) return;
      const nextTileMode = readTileMode();
      setTileMode((prev) => (prev === nextTileMode ? prev : nextTileMode));
      if (w > 0 && h > 0) {
        setSlot((prev) => (Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }));
      }
    };

    const initialTileMode = readTileMode();
    const initialW =
      el.clientWidth > 0 ? el.clientWidth : initialTileMode === 'none' ? readViewport().w : 0;
    const initialH =
      el.clientHeight > 0 ? el.clientHeight : initialTileMode === 'none' ? readViewport().h : 0;
    syncSlot(initialW, initialH);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        if (cancelled) return;
        const r = entries[0]?.contentRect;
        if (!r || r.width <= 0 || r.height <= 0) return;
        syncSlot(r.width, r.height);
      });
      ro.observe(el);
    }

    let mo: MutationObserver | null = null;
    const tileCell = el.closest('.multi-table-grid__cell');
    if (tileCell && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => {
        if (cancelled) return;
        syncSlot(el.clientWidth, el.clientHeight);
      });
      mo.observe(tileCell, { attributes: true, attributeFilter: ['class'] });
    }

    return () => {
      cancelled = true;
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [pageRootRef]);

  // Re-check tileMode when the viewport resizes across desktop grid breakpoints
  // without tearing down the ResizeObserver on every pixel of drag-resize.
  useEffect(() => {
    const el = pageRootRef.current;
    if (!el) return;
    const tileCell = el.closest('.multi-table-grid__cell');
    const nextTileMode: 'none' | 'legacy' | 'interactive' = !tileCell
      ? 'none'
      : tileCell.classList.contains('multi-table-grid__cell--interactive')
        ? 'interactive'
        : 'legacy';
    setTileMode((prev) => (prev === nextTileMode ? prev : nextTileMode));
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      setSlot((prev) =>
        Math.abs(prev.w - el.clientWidth) < 1 && Math.abs(prev.h - el.clientHeight) < 1
          ? prev
          : { w: el.clientWidth, h: el.clientHeight }
      );
    } else if (nextTileMode === 'none' && viewport.w > 0 && viewport.h > 0) {
      setSlot((prev) =>
        Math.abs(prev.w - viewport.w) < 1 && Math.abs(prev.h - viewport.h) < 1
          ? prev
          : { w: viewport.w, h: viewport.h }
      );
    }
  }, [pageRootRef, viewport.w, viewport.h]);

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
      }),
    [viewport.w, viewport.h, viewport.finePointer, slot.w, slot.h, mode, disabled, tileMode]
  );

  const stageStyle = useMemo<CSSProperties | undefined>(() => {
    if (!fit.active) return undefined;
    return {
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
      viewport.dpr,
      viewport.h,
      viewport.outerW,
      viewport.w,
      viewport.visualScale,
      isFullscreen,
    ]
  );

  return {
    fit,
    stageStyle,
    zoomHint,
    dismissZoomHint: dismissDesktopZoomHint,
    slotWidth: slot.w,
    slotHeight: slot.h,
    viewportWidth: viewport.w,
    viewportHeight: viewport.h,
    isFullscreen,
  };
}
