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

/** A player on screen and how far the list's top edge is below their card's top
 * edge: positive for a card cut by the edge, negative for the ones under it. */
export interface RosterAnchor {
  user_id: string;
  offset: number;
}

/** How far the list's top edge is below the card's top edge. */
const insetOf = (node: HTMLElement, card: HTMLElement) =>
  node.getBoundingClientRect().top + node.clientTop - card.getBoundingClientRect().top;

/** The saved player the list is held by: the first one still followed by the
 * same neighbour. A player who alone moved (Active Now lifts whoever sits down)
 * must not drag the list along; without an intact pair, the first one present. */
export function rosterAnchorIndex(
  items: readonly { user_id: string }[],
  players: readonly RosterAnchor[]
): { index: number; saved: number } | null {
  const wanted = new Set(players.map((player) => player.user_id));
  const at = new Map<string, number>();
  items.forEach(({ user_id }, index) => {
    if (wanted.has(user_id)) at.set(user_id, index);
  });
  let first: { index: number; saved: number } | null = null;
  for (let saved = 0; saved < players.length; saved += 1) {
    const index = at.get(players[saved].user_id);
    if (index === undefined) continue;
    first ??= { index, saved };
    const next = players[saved + 1];
    if (next && at.get(next.user_id) === index + 1) return { index, saved };
  }
  return first;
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

  /** Set while a returned list is held in place, until the reader scrolls it. */
  const holdRef = useRef<{ players: RosterAnchor[]; top: number; held: number } | null>(null);
  const committedRef = useRef({ items, visibleItems, offsets, buffer });

  const release = useCallback(() => {
    if (!holdRef.current) return;
    holdRef.current = null;
    containerRef.current?.style.removeProperty('overflow-anchor');
  }, []);
  /** Put the held player back at the saved offset. Pixels cannot do this: cards
   * above that were not measured since the page mounted only have an estimate. */
  const place = useCallback(() => {
    const node = containerRef.current;
    const hold = holdRef.current;
    if (!node || !hold) return;
    // The reader moved it and the scroll event is still on its way. Only a list
    // that got shorter moves on its own, and that leaves it at its very end.
    if (node.scrollTop !== hold.held && node.scrollTop < node.scrollHeight - node.clientHeight - 1)
      return release();
    const { items: rows, visibleItems: shown, offsets: tops, buffer: extra } = committedRef.current;
    const anchor = rosterAnchorIndex(rows, hold.players);
    if (anchor) {
      const { user_id, offset } = hold.players[anchor.saved];
      const card =
        node.querySelectorAll<HTMLElement>(':scope > .member-row')[
          shown.findIndex((row) => row.user_id === user_id)
        ];
      hold.top = card ? node.scrollTop - insetOf(node, card) + offset : tops[anchor.index] + offset;
      // By index, not pixels: while cards are unmeasured the two disagree.
      setStart(Math.max(0, anchor.index - anchor.saved - extra));
    }
    // WebKit cuts a fraction off instead of rounding it: a whole pixel lost.
    const top = Math.round(hold.top);
    if (node.scrollTop !== top) node.scrollTop = top;
    hold.held = node.scrollTop;
    if (!anchor) setStart(rosterStart(tops, hold.held, extra));
  }, [release]);
  // Every commit: new rows, a new order, new padding or new card contents.
  useLayoutEffect(() => {
    committedRef.current = { items, visibleItems, offsets, buffer };
    place();
  });

  useLayoutEffect(() => {
    const clear = () => setMeasured(new Map());
    window.addEventListener('resize', clear);
    return () => window.removeEventListener('resize', clear);
  }, []);
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const update = () => {
      // Any position the hold did not set itself is the reader's.
      if (holdRef.current && node.scrollTop !== holdRef.current.held) release();
      if (!holdRef.current) setStart(rosterStart(offsets, node.scrollTop, buffer));
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    return () => node.removeEventListener('scroll', update);
  }, [offsets, buffer, release]);

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const cards = node.querySelectorAll<HTMLElement>(':scope > .member-row');
    const observer = new ResizeObserver(() => {
      // Before this frame is painted, not after the measurements re-render.
      place();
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
  }, [visibleItems, itemHeight, place]);

  const reset = useCallback(() => {
    release();
    if (containerRef.current) containerRef.current.scrollTop = 0;
    setStart(0);
    setMeasured(new Map());
  }, [release]);
  /** The players on screen now, top first: what `restore` puts back. */
  const capture = useCallback((): RosterAnchor[] => {
    const node = containerRef.current;
    if (!node) return [];
    const { visibleItems: shown } = committedRef.current;
    const players: RosterAnchor[] = [];
    node.querySelectorAll<HTMLElement>(':scope > .member-row').forEach((card, i) => {
      const offset = insetOf(node, card);
      if (shown[i] && offset < card.offsetHeight && -offset < node.clientHeight)
        players.push({ user_id: shown[i].user_id, offset });
    });
    return players;
  }, []);
  /** Put the list back where the reader left it, and hold it there. Cards paint
   * before their live answers (seat, presence, figures) arrive, and those change
   * a card's height; cards above are measured only once they mount. The same
   * player stays at the same place through all of it. `top` is used when none of
   * the players is in the list any more. The browser's own scroll anchoring is
   * off until the reader moves the list, then works as before. */
  const restore = useCallback(
    (top: number, players: readonly RosterAnchor[] = []) => {
      const node = containerRef.current;
      if (!node) return;
      node.style.setProperty('overflow-anchor', 'none');
      holdRef.current = { players: [...players], top, held: node.scrollTop };
      place();
    },
    [place]
  );
  return {
    containerRef,
    visibleItems,
    startIndex,
    endIndex,
    paddingTop: offsets[startIndex],
    paddingBottom: offsets[items.length] - offsets[endIndex],
    reset,
    capture,
    restore,
  };
}
