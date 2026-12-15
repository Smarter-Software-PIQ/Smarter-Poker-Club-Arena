/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WHERE THE RAIL STARTS - extracted from TournamentStartingTicker 2026-09-05
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The measurement rule and every hard-won reason behind it live in
 * `topChrome.ts`, which is pure and asserted directly. This is the DOM half:
 * measure on mount, on resize, and whenever the chrome itself changes size.
 *
 * It was inline in the component, where it was one of eight jobs that component
 * was doing. Nothing about the behaviour changes here - the effect is the same
 * effect, including late header mount detection, which exists because the
 * global header can mount after the route does and a ResizeObserver cannot
 * observe an element that is not there yet.
 */

import { useLayoutEffect, useState } from 'react';
import { measureTopChromeBottom, TOP_CHROME_SELECTORS } from './topChrome';

/**
 * @param routeKey re-measure when this changes (the pathname, in practice)
 * @returns the y-coordinate the rail should start at, never negative
 */
export function useTopChromeOffset(routeKey: string): number {
  const [headerBottom, setHeaderBottom] = useState(() =>
    typeof document === 'undefined'
      ? 0
      : measureTopChromeBottom((sel) => document.querySelector(sel))
  );

  useLayoutEffect(() => {
    const measure = () => {
      setHeaderBottom(measureTopChromeBottom((sel) => document.querySelector(sel)));
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
    }

    // Track the live set of top-chrome elements across mounts AND unmounts on
    // the same route (e.g. switching between a poker table tab and a Lobby/Hub
    // tab on /table/:id without changing location.pathname). Fast-path O(1)
    // reference comparison avoids layout reads during active hand DOM churn.
    const observed = new Set<Element>();
    const sync = (forceMeasure = false) => {
      const current: Element[] = [];
      for (const sel of TOP_CHROME_SELECTORS) {
        const el = document.querySelector(sel);
        if (el) current.push(el);
      }
      const changed = current.length !== observed.size || current.some((el) => !observed.has(el));
      if (changed) {
        ro?.disconnect();
        observed.clear();
        for (const el of current) {
          observed.add(el);
          ro?.observe(el);
        }
      }
      if (changed || forceMeasure) {
        measure();
      }
    };

    sync(true);
    window.addEventListener('resize', measure, { passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener('resize', measure, { passive: true });
    const onHeaderChange = () => sync(true);
    window.addEventListener('ca-global-header-change', onHeaderChange);

    let mounts: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mounts = new MutationObserver(() => sync(false));
      mounts.observe(document.body, { childList: true, subtree: true });
    }
    // Capture nested lobby scrolls as well as the window scroll, coalesced to
    // one animation frame so continuous scrolling never triggers synchronous
    // layout reads on every scroll tick.
    let scrollRaf: number | null = null;
    const onScroll = () => {
      if (scrollRaf !== null) return;
      if (typeof requestAnimationFrame !== 'function') {
        measure();
        return;
      }
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        measure();
      });
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });

    return () => {
      window.removeEventListener('resize', measure);
      vv?.removeEventListener('resize', measure);
      window.removeEventListener('ca-global-header-change', onHeaderChange);
      document.removeEventListener('scroll', onScroll, true);
      if (scrollRaf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRaf);
      }
      mounts?.disconnect();
      ro?.disconnect();
    };
  }, [routeKey]);

  return headerBottom;
}

export default useTopChromeOffset;
