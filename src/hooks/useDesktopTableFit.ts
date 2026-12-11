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

function readViewport(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 1024, h: 768 };
  return { w: window.innerWidth, h: window.innerHeight };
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
  const [slot, setSlot] = useState<{ w: number; h: number }>(() => readViewport());
  const [inTileGrid, setInTileGrid] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(isDocumentFullscreen);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const next = readViewport();
      setViewport((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    const onFullscreen = () => setIsFullscreen(isDocumentFullscreen());
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, []);

  useEffect(() => {
    const el = pageRootRef.current;
    if (!el) return;
    const syncSlot = (w: number, h: number) => {
      const insideGrid = Boolean(el.closest('.multi-table-grid__cell'));
      setInTileGrid((prev) => (prev === insideGrid ? prev : insideGrid));
      if (w > 0 && h > 0) {
        setSlot((prev) => (Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }));
      }
    };
    syncSlot(el.clientWidth || viewport.w, el.clientHeight || viewport.h);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r || r.width <= 0 || r.height <= 0) return;
      syncSlot(r.width, r.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [pageRootRef, viewport.w, viewport.h]);

  const fit = useMemo(
    () =>
      computeDesktopTableFit({
        viewportWidth: viewport.w,
        viewportHeight: viewport.h,
        slotWidth: slot.w,
        slotHeight: slot.h,
        mode,
        disabled: disabled || inTileGrid,
      }),
    [viewport.w, viewport.h, slot.w, slot.h, mode, disabled, inTileGrid]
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
        devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
        screenHeight: typeof screen !== 'undefined' ? screen.height : undefined,
        viewportHeight: viewport.h,
        isFullscreen,
      }),
    [fit, hintDismissed, viewport.h, isFullscreen]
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
