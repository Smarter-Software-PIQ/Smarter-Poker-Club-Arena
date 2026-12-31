import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

/** Offsets for the current ordering. A measured height belongs to a player,
 * never a position: Active Now can re-rank a row at any time. */
export function rosterOffsets(
  items: readonly { user_id: string }[],
  measured: ReadonlyMap<string, number>,
  estimate: number
) {
  const offsets = [0];
  for (const { user_id } of items)
    offsets.push(offsets[offsets.length - 1] + (measured.get(user_id) ?? estimate));
  return offsets;
}

export function rosterStart(offsets: readonly number[], top: number, buffer: number) {
  let lo = 0,
    hi = offsets.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (offsets[mid] <= top) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo - buffer);
}

/** Window the directory without forcing every player to occupy the height
 * of a long tournament name or a staff card with extra financial columns. */
export function useRosterWindow<T extends { user_id: string }>(
  items: T[],
  {
    itemHeight,
    viewportHeight,
    buffer,
  }: { itemHeight: number; viewportHeight: number; buffer: number }
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(0);
  // Measurements expire together on a viewport change. Only mounted cards
  // need measuring; unvisited players use the common compact pitch.
  const [measured, setMeasured] = useState(() => new Map<string, number>());
  const offsets = useMemo(
    () => rosterOffsets(items, measured, itemHeight),
    [items, measured, itemHeight]
  );
  const capacity = Math.ceil(viewportHeight / itemHeight) + 2 * buffer;
  const startIndex = Math.min(start, Math.max(0, items.length - capacity));
  const endIndex = Math.min(items.length, startIndex + capacity);
  const visibleItems = useMemo(
    () => items.slice(startIndex, endIndex),
    [items, startIndex, endIndex]
  );

  useLayoutEffect(() => {
    const clear = () => setMeasured(new Map());
    window.addEventListener('resize', clear);
    return () => window.removeEventListener('resize', clear);
  }, []);
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const update = () => setStart(rosterStart(offsets, node.scrollTop, buffer));
    update();
    node.addEventListener('scroll', update, { passive: true });
    return () => node.removeEventListener('scroll', update);
  }, [offsets, buffer]);

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const cards = node.querySelectorAll<HTMLElement>(':scope > .member-row');
    const observer = new ResizeObserver(() => {
      const heights = new Map<string, number>();
      cards.forEach((card, i) => {
        const player = visibleItems[i];
        const height = card.getBoundingClientRect().height;
        if (player && height > 0)
          heights.set(
            player.user_id,
            height + parseFloat(getComputedStyle(card).marginBottom || '0')
          );
      });
      setMeasured((previous) => {
        let next = previous;
        for (const [id, height] of heights) {
          if (Math.abs((previous.get(id) ?? itemHeight) - height) < 0.1) continue;
          if (next === previous) next = new Map(previous);
          next.set(id, height);
        }
        return next;
      });
    });
    cards.forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [visibleItems, itemHeight]);

  const reset = useCallback(() => {
    if (containerRef.current) containerRef.current.scrollTop = 0;
    setStart(0);
    setMeasured(new Map());
  }, []);
  /** Put the list back where the reader left it, and hold it there. Cards paint
   * before their live answers (seat, presence, figures) arrive, and those change
   * a card's height. The browser's scroll anchoring then moves scrollTop to keep
   * the unsettled card still, so the saved position drifted (448 became 425).
   * Anchoring stays off until the reader moves the list, then works as before. */
  const restore = useCallback((top: number) => {
    const node = containerRef.current;
    if (!node) return;
    node.style.setProperty('overflow-anchor', 'none');
    node.scrollTop = top;
    const held = node.scrollTop;
    const release = () => {
      if (node.scrollTop === held) return;
      node.style.removeProperty('overflow-anchor');
      node.removeEventListener('scroll', release);
    };
    node.addEventListener('scroll', release, { passive: true });
    node.dispatchEvent(new Event('scroll'));
  }, []);
  return {
    containerRef,
    visibleItems,
    startIndex,
    endIndex,
    paddingTop: offsets[startIndex],
    paddingBottom: offsets[items.length] - offsets[endIndex],
    reset,
    restore,
  };
}
