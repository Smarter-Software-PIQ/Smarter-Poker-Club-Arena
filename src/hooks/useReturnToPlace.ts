import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useNavigationType } from 'react-router-dom';

interface Place {
  page: number;
  list: number;
}

/** Long enough for a lobby to load its games; any touch, key or wheel ends it sooner. */
const SETTLE_MS = 8000;
const places = new Map<string, Place>();

const historyKey = () => `${window.history.state?.idx ?? 0}:${window.location.pathname}`;

/**
 * Back lands exactly where the player left the page (Dan 2026-12-22).
 *
 * Opening a tournament unmounts the list behind it, and the browser's own
 * restoration runs before the rebuilt list has any height, so Back landed at
 * the top. This remembers the place per history entry and holds it while the
 * page loads. A fresh visit still opens at the top.
 *
 * `tabKey` names a lobby inside a "+" tab, whose pages add no history entries.
 */
export function useReturnToPlace(rootRef?: RefObject<HTMLElement | null>, tabKey?: string): void {
  const cameBack = useNavigationType() === 'POP' || tabKey !== undefined;
  const cameBackRef = useRef(cameBack);
  cameBackRef.current = cameBack;
  const key = tabKey ?? historyKey();

  useLayoutEffect(() => {
    const target = cameBackRef.current ? places.get(key) : undefined;
    if (!target) places.delete(key);

    const pageScroller = () =>
      rootRef?.current?.closest<HTMLElement>('.multi-table-page__lobby-tab') ??
      document.scrollingElement;
    const listScroller = () => rootRef?.current?.querySelector<HTMLElement>('.lobby-table-wrap');

    let holding = target !== undefined;
    let frame = 0;
    const release = () => {
      holding = false;
      cancelAnimationFrame(frame);
    };
    const startedAt = performance.now();
    const hold = () => {
      if (!holding || !target) return;
      if (tabKey === undefined && historyKey() !== key) return release();
      const page = pageScroller();
      const list = listScroller();
      if (page && Math.abs(page.scrollTop - target.page) > 1)
        page.scrollTo?.({ top: target.page, behavior: 'instant' });
      if (list && Math.abs(list.scrollTop - target.list) > 1)
        list.scrollTo?.({ top: target.list, behavior: 'instant' });
      if (performance.now() - startedAt > SETTLE_MS) return release();
      frame = requestAnimationFrame(hold);
    };
    hold();

    const remember = () => {
      // The address moves before the old page unmounts: a scroll seen in
      // between belongs to the page being opened, not to this one.
      if (holding || (tabKey === undefined && historyKey() !== key)) return;
      // A hidden tab reads as scrolled to the top.
      if (rootRef && !rootRef.current?.getClientRects().length) return;
      places.set(key, {
        page: pageScroller()?.scrollTop ?? 0,
        list: listScroller()?.scrollTop ?? 0,
      });
    };

    const passive = { capture: true, passive: true } as const;
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    document.addEventListener('scroll', remember, passive);
    inputs.forEach((name) => window.addEventListener(name, release, passive));
    return () => {
      release();
      document.removeEventListener('scroll', remember, passive);
      inputs.forEach((name) => window.removeEventListener(name, release, passive));
    };
  }, [key, rootRef, tabKey]);
}
