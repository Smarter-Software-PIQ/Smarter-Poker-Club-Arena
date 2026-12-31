import { PORTRAIT_TABLE } from './avatarCrownBounds';
import { seatPortrait } from './seatPortrait';
import { NINE_SEAT_PHONE_RAIL_BUST } from './mobileAvatarSize';
import { privateCardLane } from './heroPrivateReservations';
import { topChairRailViewport } from './topChairRail';
import {
  crownActionReservation,
  nineSeatHeroArtRatio,
  permanentAvatarFocusScale,
  restingAvatarBox,
  tableRenderScale,
} from './avatarCrownBounds';
/** Opponent artwork only: the hero, slot dimensions and table tokens stay owned
 * by their existing renderers. Image metadata never changes the source image. */
type Alpha = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  bands?: Alpha[];
  spans?: Alpha[];
  boundsOnly?: boolean;
};
type Box = { left: number; top: number; width: number; height: number };
export type OpponentAvatarState = {
  key: string;
  locked?: boolean;
  shifts: WeakMap<HTMLElement, [number, number]>;
  resolved?: Map<string, Alpha | null>;
  lowerLaneKey?: string;
  captionKey?: string;
  captionPreimages?: WeakMap<HTMLElement, { value: string; priority: string }>;
  idleReservedKey?: string;
};
/** Largest common bust multiplier that leaves the side portrait between its
 * screen edge and the reserved board. Image transforms use their bottom centre. */
export function fixedRailBustLimit(
  paint: Box,
  pivotX: number,
  viewport: Box,
  board: Box,
  air: number,
  /** The largest factor returned. 1 (the default) answers "how far must it
   * shrink"; Infinity also answers "how far may it grow back". */
  cap = 1
) {
  let left = viewport.left + air,
    right = viewport.left + viewport.width - air;
  if (paint.top < board.top + board.height && paint.top + paint.height > board.top) {
    if (pivotX < board.left) right = Math.min(right, board.left - air);
    if (pivotX > board.left + board.width) left = Math.max(left, board.left + board.width + air);
  }
  return Math.min(
    cap,
    paint.left < pivotX ? (pivotX - left) / (pivotX - paint.left) : cap,
    paint.left + paint.width > pivotX ? (right - pivotX) / (paint.left + paint.width - pivotX) : cap
  );
}

/** Original inline facts belong to their DOM node, never to a render revision. */
export function syncOpponentCaptionBoundary(
  state: OpponentAvatarState,
  captions: HTMLElement[],
  key: string
): boolean {
  const preimages = (state.captionPreimages ??= new WeakMap());
  for (const caption of captions)
    if (!preimages.has(caption))
      preimages.set(caption, {
        value: caption.style.getPropertyValue('translate'),
        priority: caption.style.getPropertyPriority('translate'),
      });
  const boundary = state.captionKey !== undefined && state.captionKey !== key;
  state.captionKey = key;
  // Failed nested trials restored their INFO already. Legacy action placement
  // alone is not an accepted caption correction and never forces a new pack.
  const accepted = captions.some((caption) => {
    const original = preimages.get(caption)!;
    return (
      caption.classList.contains('seat__info') &&
      (caption.style.getPropertyValue('translate') !== original.value ||
        caption.style.getPropertyPriority('translate') !== original.priority)
    );
  });
  if (!boundary || !accepted) return false;
  for (const caption of captions) {
    const original = preimages.get(caption)!;
    if (original.value) caption.style.setProperty('translate', original.value, original.priority);
    else caption.style.removeProperty('translate');
  }
  state.key = '';
  state.idleReservedKey = undefined;
  return true;
}

export function opponentCaptionBounds(info: Box, art: Box) {
  const minTop = Math.max(art.top + (art.height * 2) / 3, art.top + art.height - info.height);
  return { info, art, minTop, maxRaise: Math.max(0, info.top - minTop) };
}
/** Nested wager proposals commit or restore all opponent anchors together. */
export function opponentShiftTransaction(
  seats: HTMLElement[],
  shifts: WeakMap<HTMLElement, [number, number]>,
  propose: () => boolean
): boolean {
  const saved = seats.map((seat) => ({
    seat,
    shift: shifts.get(seat),
    captions: Array.from(
      seat.querySelectorAll<HTMLElement>(':scope > .seat__info,:scope > .seat__action')
    ).map((element) => ({
      element,
      value: element.style.getPropertyValue('translate'),
      priority: element.style.getPropertyPriority('translate'),
    })),
    styles: ['--sp-opponent-x', '--sp-opponent-y'].map((name) => ({
      name,
      value: seat.style.getPropertyValue(name),
      priority: seat.style.getPropertyPriority(name),
    })),
  }));
  let accepted = false;
  try {
    accepted = propose();
    if (accepted)
      for (const { seat, shift } of saved) {
        if (!(shifts.get(seat) ?? shift)) continue;
        shifts.set(seat, [
          parseFloat(seat.style.getPropertyValue('--sp-opponent-x')) || 0,
          parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0,
        ]);
      }
    return accepted;
  } finally {
    if (!accepted)
      for (const { seat, shift, styles, captions } of saved) {
        for (const { name, value, priority } of styles) {
          if (value) seat.style.setProperty(name, value, priority);
          else seat.style.removeProperty(name);
        }
        for (const { element, value, priority } of captions) {
          if (value) element.style.setProperty('translate', value, priority);
          else element.style.removeProperty('translate');
        }
        if (shift) shifts.set(seat, shift);
        else shifts.delete(seat);
      }
  }
}
const metadata = new Map<string, Promise<Alpha | null>>();
const resolvedMetadata = new Map<string, Alpha | null>();
const box = (element: Element): Box => {
  // Position badges share the character's gesture wrapper. Their permanent
  // footprint, rather than a breathing/winner frame, owns the lower lane.
  const scaler = element.closest<HTMLElement>('.table-scaler');
  const r =
    element instanceof HTMLElement && element.matches('.seat__position-badge') && scaler
      ? restingAvatarBox(element, tableRenderScale(scaler))
      : element instanceof HTMLImageElement && element.matches('.seat__avatar-img') && scaler
        ? unpaintedImageBox(element, tableRenderScale(scaler))
        : element.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};
/** The portrait image's box with the fixed mobile paint layer's zoom undone.
 * Dan 2026-11-12: the enlarged paint stays displayed through every relayout,
 * so every solver measures the character's own slot, never its zoomed
 * picture; the zoomed footprint enters a solver only through its own
 * reservation (mobileAvatarCardReservation). Without this, a deferred pass
 * read the zoomed image as the obstacle and pushed cards onto chips. */
function unpaintedImageBox(image: HTMLImageElement, _ratio: number): DOMRect {
  const paint = image.closest<HTMLElement>('.seat__avatar-paint');
  const avatar = image.closest<HTMLElement>('.seat__avatar');
  if (!paint || !avatar || !avatar.style.getPropertyValue('--sp-mobile-art-scale'))
    return image.getBoundingClientRect();
  const style = getComputedStyle(paint);
  const k = parseFloat(style.scale) || 1;
  const translate =
    style.translate === 'none' ? [0, 0] : style.translate.split(/\s+/).map(parseFloat);
  const tx = translate[0] || 0,
    ty = translate[1] || 0;
  const r = image.getBoundingClientRect();
  if (!(k > 0) || !image.offsetWidth) return r;
  // Local px to viewport px, read from the zoomed image itself.
  const unit = r.width / (image.offsetWidth * k);
  // The paint layer scales about its own bottom centre (transform-origin
  // 50% 100%), so that point is fixed under the zoom and only translated.
  const p = paint.getBoundingClientRect();
  const originX = p.left + p.width / 2 - tx * unit;
  const originY = p.bottom - ty * unit;
  const left = originX + (r.left - tx * unit - originX) / k;
  const top = originY + (r.top - ty * unit - originY) / k;
  return new DOMRect(left, top, r.width / k, r.height / k);
}
const moved = (r: Box, x: number, y: number): Box => ({ ...r, left: r.left + x, top: r.top + y });
const overlap = (a: Box, b: Box, gap = 3) =>
  a.left < b.left + b.width + gap &&
  a.left + a.width + gap > b.left &&
  a.top < b.top + b.height + gap &&
  a.top + a.height + gap > b.top;

// For a fixed X, only obstacles that overlap a part horizontally can reject a Y.
// Keep overlap's exact floating-point operation order at all contact edges.
function allowedShiftYs(parts: Box[], fixed: Box[], bounds: Box, gap: number, x: number) {
  const contacts: { part: Box; obstacle: Box }[] = [];
  for (const part of parts) {
    const left = part.left + x;
    if (left < bounds.left || left + part.width > bounds.left + bounds.width) return null;
    for (const obstacle of fixed) {
      if (left < obstacle.left + obstacle.width + gap && left + part.width + gap > obstacle.left)
        contacts.push({ part, obstacle });
    }
  }
  return (y: number) => {
    for (const part of parts) {
      const top = part.top + y;
      if (top < bounds.top || top + part.height > bounds.top + bounds.height) return false;
    }
    for (const { part, obstacle } of contacts) {
      const top = part.top + y;
      if (top < obstacle.top + obstacle.height + gap && top + part.height + gap > obstacle.top)
        return false;
    }
    return true;
  };
}

/** Minimum movement among the exact obstacle edges, keeping a chair on its
 * original half of the table. No dimensions are reduced to make it fit. */
function opponentShiftCandidates(
  parts: Box[],
  obstacles: Box[],
  bounds: Box,
  side: number,
  outwardOnly = false,
  hints: Box[] = [],
  gap = 3,
  limit = Infinity
): Array<[number, number]> {
  if (!parts.length) return [[0, 0]];
  const xs = new Set([0]);
  const ys = new Set([0]);
  for (const part of parts) {
    xs.add(bounds.left - part.left);
    xs.add(bounds.left + bounds.width - part.left - part.width);
    ys.add(bounds.top - part.top);
    ys.add(bounds.top + bounds.height - part.top - part.height);
    for (const other of hints) {
      xs.add(other.left - part.left - part.width - gap);
      xs.add(other.left + other.width - part.left + gap);
      ys.add(other.top - part.top - part.height - gap);
      ys.add(other.top + other.height - part.top + gap);
    }
    for (const other of obstacles) {
      if (part.top < other.top + other.height + gap && part.top + part.height + gap > other.top) {
        xs.add(other.left - part.left - part.width - gap);
        xs.add(other.left + other.width - part.left + gap);
      }
      if (part.left < other.left + other.width + gap && part.left + part.width + gap > other.left) {
        ys.add(other.top - part.top - part.height - gap);
        ys.add(other.top + other.height - part.top + gap);
      }
    }
  }
  // The inward clamp and horizontal checks are independent of y. Reject the
  // same candidates once per x without rebuilding every rectangle for each y.
  const inward =
    side < 0
      ? Math.max(0, bounds.left - Math.min(...parts.map((part) => part.left)))
      : Math.max(
          0,
          Math.max(...parts.map((part) => part.left + part.width)) - bounds.left - bounds.width
        );
  let candidates: Array<[number, number]> = [];
  const byCost = (a: [number, number], b: [number, number]) =>
    a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1];
  // Keep the original enumeration order at ties. Prune only after enough
  // closer feasible grid points have already been found.
  const orderedYs = [...ys];
  let cutoff = Infinity;
  for (const x of xs) {
    if (outwardOnly && side && x * side < -inward - 0.01) continue;
    const centre = parts[0].left + parts[0].width / 2 + x;
    if (side && (centre - bounds.left - bounds.width / 2) * side < 0) continue;
    const acceptsY = allowedShiftYs(parts, obstacles, bounds, gap, x);
    if (!acceptsY) continue;
    for (const y of orderedYs) {
      if (x * x + y * y > cutoff) continue;
      if (acceptsY(y)) candidates.push([x, y]);
    }
    if (candidates.length > limit * 2) {
      candidates = candidates.sort(byCost).slice(0, limit);
      const [dx, dy] = candidates[candidates.length - 1];
      cutoff = dx * dx + dy * dy;
    }
  }
  return candidates.sort(byCost).slice(0, limit);
}

export function nearestOpponentShift(
  parts: Box[],
  obstacles: Box[],
  bounds: Box,
  side: number,
  outwardOnly = false
): [number, number] | null {
  return opponentShiftCandidates(parts, obstacles, bounds, side, outwardOnly)[0] ?? null;
}

/* ═══ THE CHAIRS NEVER CHANGE ORDER (Dan 2026-11-05) ═══════════════════════
   Mongo, PLO8 Morning Stack Table 1: BigWade sat in seat 5 (left-high, after
   BUTTONCHAMP) and the engine dealt and acted him there, but the phone drew
   him in the bottom-left corner, BELOW Cali_Duncan, right next to Mongo. The
   whole table read a seat order that was not the real one: "he still acts
   when he should of he was in the other seat".

   The cause was this allocator. Its job is to nudge avatars so broad artwork
   does not overlap; its candidate shifts include "slide to the edge of the
   page", and nothing stopped one chair's nudge from carrying it PAST a
   neighbour. On a dense 9-max phone ring the cheapest legal answer was to
   drop the left-high chair down the whole side column and park it under the
   lower-left chair. Nothing about the game changed - only the picture - but
   the picture is what every player reads the action order from.

   THE RULE. Nudges may move chairs (the 320px ring slides its two top caps
   ~50-70px sideways together, and that is fine), but the clockwise ORDER of
   every chair around the table - occupied, empty and the hero's - must be the
   same after the nudge as on the rail. Passing a neighbour is the only way to
   misreport who acts next, and it is exactly what this forbids. Enforced
   twice: the joint solver never returns a layout that reorders the ring, and
   every applied nudge is re-checked against the real DOM before the frame is
   kept (holdChairs, in createOpponentAvatarLayout). */
export type ChairPoint = { x: number; y: number };
/** Whether `after` lists the same chairs in the same order around `centre`
 * as `before` (index i is the same chair in both). */
export function opponentRingOrderKept(
  before: readonly ChairPoint[],
  after: readonly ChairPoint[],
  centre?: ChairPoint
): boolean {
  if (before.length !== after.length) return false;
  if (after.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return false;
  if (before.length < 3) return true;
  const c = centre ?? {
    x: before.reduce((t, p) => t + p.x, 0) / before.length,
    y: before.reduce((t, p) => t + p.y, 0) / before.length,
  };
  const order = (points: readonly ChairPoint[]) => {
    const ids = points
      .map((p, i) => ({ i, a: Math.atan2(p.y - c.y, p.x - c.x) }))
      .sort((x, y) => x.a - y.a)
      .map((e) => e.i);
    const start = ids.indexOf(0);
    return [...ids.slice(start), ...ids.slice(0, start)];
  };
  const was = order(before);
  const now = order(after);
  return was.every((id, k) => id === now[k]);
}
/** THE PLAYER IS IN HIS OWN SEAT (Dan 2026-11-05, second ruling: "preserving
 * circular order alone is insufficient if players can still shift together
 * into the wrong seat positions"). Order is necessary but not sufficient: a
 * whole column could slide one chair along and still read in order. So every
 * shown chair must also sit nearer its OWN rail position than any other
 * chair's rail position - hero and empty chairs included - which is the same
 * ownership law the dealer button and bet chips already obey. Index i is the
 * same chair in both lists. */
export function opponentSeatsKept(
  rails: readonly ChairPoint[],
  shown: readonly ChairPoint[],
  centre?: ChairPoint
): boolean {
  if (!opponentRingOrderKept(rails, shown, centre)) return false;
  return shown.every((p, i) => {
    const own = Math.hypot(p.x - rails[i].x, p.y - rails[i].y);
    if (own < 0.01) return true;
    return rails.every((r, j) => j === i || own < Math.hypot(p.x - r.x, p.y - r.y));
  });
}
/** THE SMALLEST PHONES (Dan 2026-11-05). On a 320px nine-seat ring there is
 * physically no layout in which every chair keeps its own spot and nothing
 * overlaps: the right-side and top-right chairs have to slide toward each
 * other to stay readable, and forcing them back onto their rails puts bets on
 * the wrong player and plates on top of each other (measured by
 * tests/e2e/table-proportions.spec.ts). Only for a ring where
 * opponentSeatsKept has no answer, this is the rule: the order around the
 * table never changes, and no chair travels further than the distance from
 * its rail to the nearest other chair's rail - so a chair may lean toward a
 * neighbour but never jump past one. Mongo's frame (seat 5 dropped three
 * seats down the column) and the 10-seat 253px drop both fail it. */
export function opponentSeatsCompact(
  rails: readonly ChairPoint[],
  shown: readonly ChairPoint[],
  centre?: ChairPoint
): boolean {
  if (!opponentRingOrderKept(rails, shown, centre)) return false;
  return shown.every((p, i) => {
    const moved = Math.hypot(p.x - rails[i].x, p.y - rails[i].y);
    if (moved < 0.01) return true;
    const gap = Math.min(
      ...rails.map((r, j) => (j === i ? Infinity : Math.hypot(r.x - rails[i].x, r.y - rails[i].y)))
    );
    return moved <= gap * 1.1;
  });
}
const centreOfParts = (parts: Box[]): ChairPoint | null => {
  if (!parts.length) return null;
  const left = Math.min(...parts.map((p) => p.left));
  const top = Math.min(...parts.map((p) => p.top));
  const right = Math.max(...parts.map((p) => p.left + p.width));
  const bottom = Math.max(...parts.map((p) => p.top + p.height));
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
};

/** Jointly place only opponent pods. A finite search avoids freezing a first
 * neighbour where it prevents the remaining rail from fitting. */
export function jointOpponentShifts(
  items: Array<{
    parts: Box[];
    side: number;
    outwardOnly: boolean;
    fixedRow?: boolean;
    maxOutward?: number;
  }>,
  fixed: Box[],
  bounds: Box,
  gap = 3,
  closeVerticalChains = false,
  topLaneBottom?: number,
  lowerLane?: { top: number; bottom: number },
  /** Every OTHER chair on the ring that is not an item here (hero, empty
   * seats), in the same coordinates as the parts. See opponentRingOrderKept. */
  otherChairs: readonly ChairPoint[] = [],
  /** 'own-seat' (opponentSeatsKept) unless the caller has already learned that
   * no own-seat layout exists for this ring (opponentSeatsCompact). */
  seatRule: 'own-seat' | 'compact' = 'own-seat',
  incompatibleGeometries?: Set<string>,
  /** The expanded native tournament fallback has less permanent rail room.
   * Prune impossible existing options before spending its unchanged budget. */
  pruneUnsupported = false
): Array<[number, number]> | null {
  // Both seating rules traverse exactly the same search until a complete geometric
  // assignment is reached. Reuse a failure only when the rule was never consulted.
  const geometryKey = incompatibleGeometries
    ? JSON.stringify([
        items,
        fixed,
        bounds,
        gap,
        closeVerticalChains,
        topLaneBottom,
        lowerLane,
        pruneUnsupported,
      ])
    : undefined;
  if (geometryKey && incompatibleGeometries?.has(geometryKey)) return null;
  if (
    items.every((item) =>
      item.parts.every(
        (part) =>
          part.left >= bounds.left &&
          part.top >= bounds.top &&
          part.left + part.width <= bounds.left + bounds.width &&
          part.top + part.height <= bounds.top + bounds.height &&
          fixed.every((other) => !overlap(part, other, gap))
      )
    ) &&
    items.every((item, i) =>
      items
        .slice(i + 1)
        .every((other) =>
          item.parts.every((part) => other.parts.every((peer) => !overlap(part, peer, gap)))
        )
    )
  )
    return items.map(() => [0, 0]);
  const extents = items.map((item) => {
    const low = Math.min(...item.parts.map((p) => p.top));
    const high = Math.max(...item.parts.map((p) => p.top + p.height));
    const clamp =
      item.side < 0
        ? Math.max(0, bounds.left - Math.min(...item.parts.map((p) => p.left)))
        : Math.max(
            0,
            Math.max(...item.parts.map((p) => p.left + p.width)) - bounds.left - bounds.width
          );
    return { low, high, clamp };
  });
  const withinAuxiliaryLane = (index: number, x: number, y: number) => {
    const item = items[index];
    if (item.fixedRow && y !== 0) return false;
    if (topLaneBottom === undefined || !item.parts.length) return true;
    const { low, high, clamp } = extents[index];
    return (
      Math.abs(y) <= (high - low) / 2 &&
      (!item.outwardOnly ||
        x * item.side >= -clamp - 0.01 ||
        high + y <= topLaneBottom ||
        (lowerLane !== undefined && low + y >= lowerLane.top && high + y <= lowerLane.bottom))
    );
  };
  const options = items.map((item, index) =>
    opponentShiftCandidates(
      item.parts,
      fixed,
      bounds,
      item.side,
      topLaneBottom === undefined && item.outwardOnly,
      items.filter((_, other) => other !== index).flatMap((other) => other.parts),
      gap,
      96
    )
  );
  if (closeVerticalChains) {
    // Three contacts cover a dense side column. Propagate exact translated
    // peer edges, rather than assuming every neighbour remains unmoved.
    const seedYs = items.map(() => new Set<number>());
    for (const side of [-1, 1]) {
      const column = items
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.parts.length > 0 && item.outwardOnly && item.side === side)
        .sort((a, b) => a.item.parts[0].top - b.item.parts[0].top);
      const starts = [
        bounds.top + 0.001,
        ...fixed.map((part) => part.top + part.height + gap + 0.001),
      ];
      for (const start of starts) {
        let top = start;
        for (const { item, index } of column) {
          const low = Math.min(...item.parts.map((part) => part.top));
          const high = Math.max(...item.parts.map((part) => part.top + part.height));
          const y = top - low;
          seedYs[index].add(y);
          top = high + y + gap + 0.001;
        }
      }
      const ends = [bounds.top + bounds.height, ...fixed.map((part) => part.top - gap)];
      for (const end of ends) {
        let bottom = end;
        for (const { item, index } of [...column].reverse()) {
          const low = Math.min(...item.parts.map((part) => part.top));
          const high = Math.max(...item.parts.map((part) => part.top + part.height));
          const y = bottom - high;
          seedYs[index].add(y);
          bottom = low + y - gap - 0.001;
        }
      }
    }
    if (lowerLane)
      items.forEach((item, i) => {
        if (!item.parts.length) return;
        const low = Math.min(...item.parts.map((p) => p.top));
        const high = Math.max(...item.parts.map((p) => p.top + p.height));
        for (const y of [lowerLane.top - low, lowerLane.bottom - high]) seedYs[i].add(y);
      });
    let ys = items.map((item, i) => {
      if (!item.parts.length) return new Set([0]);
      return new Set([
        ...seedYs[i],
        0,
        ...options[i].map((shift) => shift[1]),
        bounds.top - Math.min(...item.parts.map((part) => part.top)),
        bounds.top + bounds.height - Math.max(...item.parts.map((part) => part.top + part.height)),
      ]);
    });
    for (let round = 0; round < 3; round++) {
      const next = ys.map((set) => new Set(set));
      const cutoffs = ys.map((set) => {
        if (set.size < 512) return Infinity;
        return [...set].map(Math.abs).sort((a, b) => a - b)[511];
      });
      for (let i = 0; i < items.length; i++)
        for (let j = 0; j < items.length; j++) {
          if (i === j) continue;
          for (const part of items[i].parts)
            for (const peer of items[j].parts) {
              if (
                part.left >= peer.left + peer.width + gap ||
                part.left + part.width + gap <= peer.left
              )
                continue;
              const add = (candidate: number) => {
                const value = Math.round(candidate * 1e6) / 1e6;
                if (Math.abs(value) > cutoffs[i] || next[i].has(value)) return;
                if (
                  items[i].parts.every(
                    (p) =>
                      p.top + candidate >= bounds.top &&
                      p.top + candidate + p.height <= bounds.top + bounds.height
                  )
                )
                  next[i].add(value);
                if (next[i].size >= 1536) {
                  const nearest = [...next[i]]
                    .sort((a, b) => Math.abs(a) - Math.abs(b))
                    .slice(0, 512);
                  next[i] = new Set(nearest);
                  cutoffs[i] = Math.abs(nearest[511]);
                }
              };
              for (const y of ys[j]) {
                add(peer.top + peer.height + y + gap + 0.001 - part.top);
                add(peer.top + y - gap - 0.001 - part.top - part.height);
              }
            }
        }
      ys = next.map(
        (set, i) =>
          new Set(
            [...set]
              .sort((a, b) => Math.abs(a) - Math.abs(b))
              .slice(0, 512)
              .concat([...seedYs[i]])
          )
      );
    }
    // The shortest ring needs horizontal contacts between moved neighbours,
    // not just the old natural X positions. Derive a bounded flush grid from
    // the unchanged pod widths; no viewport-specific seat coordinates exist.
    const widths = [
      ...new Set(
        items
          .filter((item) => item.parts.length > 0)
          .map(
            (item) =>
              Math.max(...item.parts.map((p) => p.left + p.width)) -
              Math.min(...item.parts.map((p) => p.left))
          )
      ),
    ];
    let anchors = new Set([
      bounds.left,
      bounds.left + bounds.width,
      ...(lowerLane
        ? items
            .filter((item) => item.parts.length > 0)
            .flatMap((item) => [
              Math.min(...item.parts.map((p) => p.left)),
              Math.max(...item.parts.map((p) => p.left + p.width)),
            ])
        : []),
    ]);
    if (topLaneBottom !== undefined)
      for (let round = 0; round < 3; round++) {
        const next = new Set(anchors);
        for (const edge of anchors)
          for (const width of widths)
            for (const x of [edge + width + gap, edge - width - gap])
              if (x >= bounds.left && x <= bounds.left + bounds.width)
                next.add(Math.round(x * 1e6) / 1e6);
        anchors = new Set([...next].slice(0, 256));
      }
    items.forEach((item, i) => {
      if (!item.parts.length) return;
      const low = Math.min(...item.parts.map((p) => p.left)),
        high = Math.max(...item.parts.map((p) => p.left + p.width));
      const xs =
        topLaneBottom === undefined
          ? [0]
          : [...new Set([0, ...[...anchors].flatMap((x) => [x - low, x - high])])];
      const extra: Array<[number, number]> = [];
      const nearestAtEachX: Array<[number, number]> = [];
      for (const x of xs) {
        if (
          item.side &&
          (item.parts[0].left + item.parts[0].width / 2 + x - bounds.left - bounds.width / 2) *
            item.side <
            0
        )
          continue;
        const acceptsY = allowedShiftYs(item.parts, fixed, bounds, gap, x);
        if (!acceptsY) continue;
        const column: Array<[number, number]> = [];
        for (const y of ys[i]) {
          if (!withinAuxiliaryLane(i, x, y) || !acceptsY(y)) continue;
          const shift: [number, number] = [x, y];
          extra.push(shift);
          if (topLaneBottom !== undefined) column.push(shift);
        }
        if (column.length)
          nearestAtEachX.push(...column.sort((a, b) => a[1] * a[1] - b[1] * b[1]).slice(0, 4));
      }
      const seen = new Set<string>();
      const seeds =
        topLaneBottom === undefined
          ? extra.filter((shift) => seedYs[i].has(shift[1]))
          : extra
              .filter(
                ([, y]) => seedYs[i].has(y) || Math.abs(y - (bounds.top - extents[i].low)) < 0.002
              )
              .concat(nearestAtEachX);
      const candidates = [...options[i], ...extra]
        .filter(([x, y]) => withinAuxiliaryLane(i, x, y))
        .sort((a, b) => a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1])
        .filter((shift) => {
          const key = lowerLane
            ? `${Math.round(shift[0] * 64)}:${Math.round(shift[1] * 64)}`
            : shift.join(':');
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      const seedKeys = new Set<string>();
      const uniqueSeeds = seeds.filter((shift) => {
        const key = lowerLane
          ? `${Math.round(shift[0] * 64)}:${Math.round(shift[1] * 64)}`
          : shift.join(':');
        if (seedKeys.has(key) || seedKeys.size >= 384) return false;
        seedKeys.add(key);
        return true;
      });
      options[i] = [
        ...candidates
          .filter(
            (shift) =>
              !seedKeys.has(
                lowerLane
                  ? `${Math.round(shift[0] * 64)}:${Math.round(shift[1] * 64)}`
                  : shift.join(':')
              )
          )
          .slice(0, Math.max(0, 384 - uniqueSeeds.length)),
        ...uniqueSeeds,
      ].sort((a, b) => a[0] * a[0] + a[1] * a[1] - b[0] * b[0] - b[1] * b[1]);
    });
  }
  for (const [i, item] of items.entries()) {
    // A wide gutter can admit an entire extra chair beyond the felt. Keep
    // the original rail anchor inside the plate after every candidate pass,
    // including propagated contacts, so the wager stays beside its owner.
    const limit = item.maxOutward;
    if (item.outwardOnly && limit !== undefined)
      options[i] = options[i].filter(([x]) => x * item.side <= limit);
    if (item.fixedRow) options[i] = options[i].filter(([, y]) => y === 0);
    if (!options[i].length) return null;
  }
  const shapes = items.map((item, i) =>
    options[i].map((shift) => item.parts.map((part) => moved(part, ...shift)))
  );
  // Preserve overlap's addition order while preparing immutable part edges.
  // Union bounds only reject disjoint pairs; every possible contact still
  // checks all parts with the same four strict overlap inequalities.
  const preparedShapes = shapes.map((list) =>
    list.map((parts) =>
      parts.map((p) => ({
        left: p.left,
        top: p.top,
        right: p.left + p.width + gap,
        bottom: p.top + p.height + gap,
      }))
    )
  );
  const shapeExtents = preparedShapes.map((list) =>
    list.map((parts) => ({
      left: Math.min(...parts.map((p) => p.left)),
      top: Math.min(...parts.map((p) => p.top)),
      right: Math.max(...parts.map((p) => p.right)),
      bottom: Math.max(...parts.map((p) => p.bottom)),
    }))
  );
  const boundsTouch = (
    a: (typeof shapeExtents)[number][number],
    b: (typeof shapeExtents)[number][number]
  ) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const seatExtents = shapeExtents.map((list) => ({
    left: Math.min(...list.map((p) => p.left)),
    top: Math.min(...list.map((p) => p.top)),
    right: Math.max(...list.map((p) => p.right)),
    bottom: Math.max(...list.map((p) => p.bottom)),
  }));
  const shapesClear = (
    first: (typeof preparedShapes)[number][number],
    second: (typeof preparedShapes)[number][number]
  ) => {
    for (const part of first)
      for (const peer of second)
        if (
          part.left < peer.right &&
          part.right > peer.left &&
          part.top < peer.bottom &&
          part.bottom > peer.top
        )
          return false;
    return true;
  };
  const costs = options.map((list) => list.map(([x, y]) => x * x + y * y));
  // Pair geometry is immutable for this allocation. Compute it once instead
  // of rebuilding every composite rectangle inside each search branch.
  const compatibility: Array<Array<Uint8Array | undefined>> = items.map(() => []);
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      const table = new Uint8Array(options[i].length * options[j].length);
      if (!boundsTouch(seatExtents[i], seatExtents[j])) {
        table.fill(1);
        compatibility[i][j] = table;
        continue;
      }
      for (let a = 0; a < options[i].length; a++) {
        if (!boundsTouch(shapeExtents[i][a], seatExtents[j])) {
          table.fill(1, a * options[j].length, (a + 1) * options[j].length);
          continue;
        }
        for (let b = 0; b < options[j].length; b++)
          table[a * options[j].length + b] = Number(
            !boundsTouch(shapeExtents[i][a], shapeExtents[j][b]) ||
              shapesClear(preparedShapes[i][a], preparedShapes[j][b])
          );
      }
      compatibility[i][j] = table;
    }
  const compatible = (i: number, a: number, j: number, b: number) =>
    i < j
      ? compatibility[i][j]![a * options[j].length + b] === 1
      : compatibility[j][i]![b * options[i].length + a] === 1;
  const railCentres = items.map((item) => centreOfParts(item.parts));
  const ringCentre = {
    x: bounds.left + bounds.width / 2,
    y: bounds.top + bounds.height / 2,
  };
  const keepsRingOrder = (solution: Array<[number, number]>) => {
    const before: ChairPoint[] = [...otherChairs];
    const after: ChairPoint[] = [...otherChairs];
    railCentres.forEach((rail, i) => {
      if (!rail) return;
      before.push(rail);
      after.push({ x: rail.x + solution[i][0], y: rail.y + solution[i][1] });
    });
    return seatRule === 'compact'
      ? opponentSeatsCompact(before, after, ringCentre)
      : opponentSeatsKept(before, after, ringCentre);
  };
  const supported = options.map((list) => list.map((_, index) => index));
  if (pruneUnsupported) {
    // An option cannot belong to a complete fit if any other chair has no
    // compatible option left. Keep original indices, order and table strides;
    // this only removes dead branches from the existing finite search. Each
    // changed pass deletes an option, so the original domains bound the work.
    let removed = true;
    while (removed) {
      removed = false;
      for (let i = 0; i < items.length; i++)
        for (let j = 0; j < items.length; j++) {
          if (i === j) continue;
          const next = supported[i].filter((a) => supported[j].some((b) => compatible(i, a, j, b)));
          if (next.length === supported[i].length) continue;
          supported[i] = next;
          removed = true;
        }
    }
  }
  const chosen = Array<number>(items.length).fill(-1);
  let best: Array<[number, number]> | null = null;
  let bestCost = Infinity;
  let reachedGeometrySolution = false;
  let budget = 12000;
  const visit = (remaining: number, total: number) => {
    if (--budget < 0 || total >= bestCost) return;
    if (!remaining) {
      reachedGeometrySolution = true;
      const solution = chosen.map((option, i) => options[i][option]);
      // THE CHAIRS NEVER CHANGE ORDER: a cheaper layout that carries a chair
      // past a neighbour is not a layout, keep searching.
      if (!keepsRingOrder(solution)) return;
      best = solution;
      bestCost = total;
      return;
    }
    let index = -1;
    let available: number[] = [];
    let lowerBound = total;
    for (let i = 0; i < items.length; i++) {
      if (chosen[i] >= 0) continue;
      const clear: number[] = [];
      for (const a of supported[i]) {
        if (total + costs[i][a] >= bestCost) continue;
        if (chosen.every((b, j) => b < 0 || compatible(i, a, j, b))) clear.push(a);
      }
      if (!clear.length) return;
      lowerBound += costs[i][clear[0]];
      if (index < 0 || clear.length < available.length) {
        index = i;
        available = clear;
      }
    }
    if (lowerBound >= bestCost) return;
    for (const option of available) {
      chosen[index] = option;
      visit(remaining - 1, total + costs[index][option]);
      chosen[index] = -1;
      if (budget < 0) break;
    }
  };
  visit(items.length, 0);
  if (!reachedGeometrySolution && geometryKey) incompatibleGeometries?.add(geometryKey);
  return best;
}

export function opponentFitsLowerLane(
  parts: Box[],
  limits: { top: number; bottom: number },
  heroParts: Box[] = []
): boolean {
  return (
    parts.length > 0 &&
    parts.every(
      (part) =>
        part.top >= limits.top &&
        part.top + part.height <= limits.bottom &&
        heroParts.every((hero) => !overlap(part, hero, 0))
    )
  );
}

/** Full endpoint envelope of the existing idle breath. Only peer contacts
 * reserve this paint; permanent page/header and board geometry stays static. */
export function opponentIdleEnvelope(parts: Box[], origin: [number, number], ratio: number): Box[] {
  return parts.map((part) => {
    const left = origin[0] + (part.left - origin[0]) * 1.008;
    const top = origin[1] + (part.top - origin[1]) * 1.008 - 1.5 * ratio;
    const right = left + part.width * 1.008;
    const bottom = top + part.height * 1.008;
    const x = Math.min(part.left, left),
      y = Math.min(part.top, top);
    return {
      left: x,
      top: y,
      width: Math.max(part.left + part.width, right) - x,
      height: Math.max(part.top + part.height, bottom) - y,
    };
  });
}

/** Retain each contiguous alpha run through the complete idle path, never
 * joining transparent gaps between separate ears or limbs. Cached per trial. */
export function opponentIdleSpans(
  spans: Alpha[],
  content: Box,
  origin: [number, number],
  ratio: number
): Alpha[] {
  const runs = spans.map((span) => ({
    left: content.left + span.left * content.width,
    top: content.top + span.top * content.height,
    width: (span.right - span.left) * content.width,
    height: (span.bottom - span.top) * content.height,
  }));
  return opponentIdleEnvelope(runs, origin, ratio).map((part) => ({
    left: (part.left - content.left) / content.width,
    top: (part.top - content.top) / content.height,
    right: (part.left + part.width - content.left) / content.width,
    bottom: (part.top + part.height - content.top) / content.height,
  }));
}

/** Push only directly intersecting neighbours in the requested direction.
 * This finite contact cascade is part of one wager-placement transaction. */
export function pushOpponentChain(
  items: Array<{
    parts: Box[];
    peerParts?: Box[];
    capBottom?: number;
    laneTop?: number;
    laneBottom?: number;
  }>,
  owner: number,
  deltaY: number,
  fixed: Box[],
  bounds: Box,
  maximumMotion?: number[]
): number[] | null {
  if (!items[owner] || !deltaY || !Number.isFinite(deltaY)) return null;
  const shifts = items.map(() => 0);
  shifts[owner] = deltaY;
  const direction = Math.sign(deltaY);
  const shifted = (i: number, peers = false) =>
    (peers ? (items[i].peerParts ?? items[i].parts) : items[i].parts).map((p) =>
      moved(p, 0, shifts[i])
    );
  const valid = (i: number) =>
    Math.abs(shifts[i]) <= (maximumMotion?.[i] ?? Infinity) &&
    shifted(i).every(
      (p) =>
        p.left >= bounds.left &&
        p.left + p.width <= bounds.left + bounds.width &&
        p.top >= bounds.top &&
        p.top + p.height <= bounds.top + bounds.height &&
        (items[i].capBottom === undefined || p.top + p.height <= items[i].capBottom!) &&
        (items[i].laneTop === undefined || p.top >= items[i].laneTop!) &&
        (items[i].laneBottom === undefined || p.top + p.height <= items[i].laneBottom!) &&
        fixed.every((obstacle) => !overlap(p, obstacle, 0))
    );
  for (let step = 0; step < items.length * items.length * 4; step++) {
    if (!items.every((_, i) => valid(i))) return null;
    let advanced = false;
    for (let i = 0; i < items.length && !advanced; i++) {
      if (!shifts[i]) continue;
      const source = shifted(i, true);
      for (let k = 0; k < items.length; k++) {
        if (i === k) continue;
        const target = shifted(k, true);
        let next = shifts[k];
        for (const p of source)
          for (let q = 0; q < target.length; q++) {
            const peer = target[q];
            // DOMRect compositor coordinates can differ by one float32 ULP
            // at an otherwise exact shared edge (68 vs 67.99999237060547).
            // Such a contact must not trigger a whole-pod vertical cascade.
            if (
              !overlap(p, peer, 0) ||
              Math.min(p.left + p.width, peer.left + peer.width) - Math.max(p.left, peer.left) <=
                1e-4 ||
              Math.min(p.top + p.height, peer.top + peer.height) - Math.max(p.top, peer.top) <= 1e-4
            )
              continue;
            if (k === owner) return null;
            const contact =
              direction > 0
                ? p.top + p.height - (items[k].peerParts ?? items[k].parts)[q].top + 0.001
                : p.top -
                  (items[k].peerParts ?? items[k].parts)[q].top -
                  (items[k].peerParts ?? items[k].parts)[q].height -
                  0.001;
            next = direction > 0 ? Math.max(next, contact) : Math.min(next, contact);
          }
        if (next !== shifts[k]) {
          shifts[k] = next;
          advanced = true;
          break;
        }
      }
    }
    if (!advanced) return shifts;
  }
  return null;
}

/** Noisy uploaded alpha must never create an unbounded precise-footprint
 * cache. An excessive run count discards precision entirely, never pixels. */
export function readOpponentAlphaSpans(
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): Alpha[] | undefined {
  const spans: Alpha[] = [];
  for (let y = 0; y < height; y++) {
    let first = -1;
    for (let x = 0; x <= width; x++) {
      const painted = x < width && pixels[(y * width + x) * 4 + 3] > 12;
      if (painted && first < 0) first = x;
      if (!painted && first >= 0) {
        if (spans.length === 4096) return undefined;
        spans.push({
          left: first / width,
          right: x / width,
          top: y / height,
          bottom: (y + 1) / height,
        });
        first = -1;
      }
    }
  }
  return spans;
}

// A full-height and a chest crop can be open in different tabs at once.
function silhouetteKey(image: HTMLImageElement) {
  const url = image.currentSrc || image.src;
  return image.dataset.portrait && image.closest(PORTRAIT_TABLE)
    ? image.dataset.portrait + ':' + url
    : url;
}

function alpha(image: HTMLImageElement): Promise<Alpha | null> {
  const source = image.currentSrc || image.src;
  const key = silhouetteKey(image);
  const lane = image.dataset.portrait;
  const cached = metadata.get(key);
  if (cached) return cached;
  const read = (input: HTMLImageElement): Alpha | null => {
    const canvas = document.createElement('canvas');
    const reduction = Math.min(1, 512 / Math.max(input.naturalWidth, input.naturalHeight));
    canvas.width = Math.round(input.naturalWidth * reduction);
    // Project the same crown-to-chest window as object-fit: cover before
    // recording the silhouette. Hidden torsos cannot push bets off the rail.
    const crop = key === source ? undefined : seatPortrait(source, lane);
    const fraction = crop?.height ?? 1;
    const start = crop?.start ?? 0;
    canvas.height = Math.round(input.naturalHeight * reduction * fraction);
    if (!canvas.width || !canvas.height) return null;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(
      input,
      0,
      start * input.naturalHeight,
      input.naturalWidth,
      fraction * input.naturalHeight,
      0,
      0,
      canvas.width,
      canvas.height
    );
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rows = Array.from({ length: canvas.height }, () => [canvas.width, 0]);
    let left = canvas.width,
      top = canvas.height,
      right = 0,
      bottom = 0;
    for (let y = 0; y < canvas.height; y++)
      for (let x = 0; x < canvas.width; x++) {
        if (pixels[(y * canvas.width + x) * 4 + 3] <= 12) continue;
        rows[y][0] = Math.min(rows[y][0], x);
        rows[y][1] = Math.max(rows[y][1], x + 1);
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + 1);
        bottom = Math.max(bottom, y + 1);
      }
    // Keep decoded contiguous runs for wager narrow-phase queries only.
    // The pod solver continues using its five bounded conservative strips.
    const spans = readOpponentAlphaSpans(pixels, canvas.width, canvas.height);
    // The crown is narrower than the lower bust. Five conservative strips
    // retain every painted pixel while leaving its transparent corners free.
    // The small first strip matters where an unchanged name plate meets a crown.
    const cuts = [0, 1 / 32, 1 / 8, 1 / 3, 2 / 3, 1];
    const bands: Alpha[] = [];
    if (bottom > top)
      for (let i = 1; i < cuts.length; i++) {
        const y0 = top + Math.floor((bottom - top) * cuts[i - 1]);
        const y1 = top + Math.floor((bottom - top) * cuts[i]);
        const strip = rows.slice(y0, y1).filter(([l, r]) => r > l);
        if (!strip.length) continue;
        bands.push({
          left: Math.min(...strip.map(([l]) => l)) / canvas.width,
          right: Math.max(...strip.map(([, r]) => r)) / canvas.width,
          top: y0 / canvas.height,
          bottom: y1 / canvas.height,
        });
      }
    return bottom > top
      ? {
          left: left / canvas.width,
          top: top / canvas.height,
          right: right / canvas.width,
          bottom: bottom / canvas.height,
          bands,
          spans,
        }
      : null;
  };
  // A decoded, visible portrait can deny canvas reads. That is final for
  // this source, not an image still loading. Reserve the entire image
  // footprint (including every transparent gap) so one blocked outline
  // cannot leave every other chair waiting for metadata forever.
  const wholeImage = { left: 0, top: 0, right: 1, bottom: 1 };
  const recordResolved = (outline: Alpha | null) => {
    const result = outline ?? {
      ...wholeImage,
      boundsOnly: true,
      bands: [wholeImage],
      spans: [wholeImage],
    };
    if (resolvedMetadata.size >= 256)
      resolvedMetadata.delete(resolvedMetadata.keys().next().value!);
    resolvedMetadata.set(key, result);
    return result;
  };
  const pending = new Promise<Alpha | null>((resolve) => {
    try {
      resolve(recordResolved(read(image)));
      return;
    } catch {
      /* Read the same public bytes with CORS, without changing the shown image. */
    }
    const probe = new Image();
    const timer = window.setTimeout(() => finish(null), 5000);
    const finish = (result: Alpha | null) => {
      clearTimeout(timer);
      probe.onload = null;
      probe.onerror = null;
      resolve(recordResolved(result));
    };
    probe.crossOrigin = 'anonymous';
    probe.onload = () => {
      try {
        finish(read(probe));
      } catch {
        finish(null);
      }
    };
    probe.onerror = () => finish(null);
    probe.src = source;
  });
  if (metadata.size >= 256) metadata.delete(metadata.keys().next().value!);
  metadata.set(key, pending);
  return pending;
}

/** Cached decoded spans preserve gaps between ears in wager narrow phases. */
export function opponentPaintSpansTouch(
  spans: Alpha[],
  content: Box,
  target: Box,
  gap = 0
): boolean {
  const left = (target.left - gap - content.left) / content.width;
  const right = (target.left + target.width + gap - content.left) / content.width;
  const top = (target.top - gap - content.top) / content.height;
  const bottom = (target.top + target.height + gap - content.top) / content.height;
  return spans.some(
    (span) => span.left < right && span.right > left && span.top < bottom && span.bottom > top
  );
}

function subject(
  image: HTMLImageElement,
  a: Alpha,
  rendered: boolean,
  override?: Box,
  includeFocus = true
): Box {
  const style = getComputedStyle(image);
  // offsetWidth/Height round fractional proportional slots to whole pixels.
  // Normalize to the actual unchanged reference, not that rounded surrogate.
  const layoutPixels = (value: string, fallback: number) =>
    value.endsWith('px') && Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback;
  const rect = rendered
    ? (override ?? box(image))
    : {
        left: 0,
        top: 0,
        width: layoutPixels(style.width, image.offsetWidth),
        height: layoutPixels(style.height, image.offsetHeight),
      };
  const fit =
    style.objectFit === 'contain'
      ? Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight)
      : Math.max(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  const w =
      image.dataset.portrait && style.objectFit === 'cover' ? rect.width : image.naturalWidth * fit,
    h =
      image.dataset.portrait && style.objectFit === 'cover'
        ? rect.height
        : image.naturalHeight * fit;
  const x = rect.left + (rect.width - w) / 2;
  const y = rect.top + (rect.height - h) * (style.objectPosition.endsWith('100%') ? 1 : 0.5);
  let left = x + a.left * w,
    top = y + a.top * h;
  let right = x + a.right * w,
    bottom = y + a.bottom * h;
  const half = parseFloat(style.getPropertyValue('--portrait-half'));
  if (image.dataset.portrait && half > 0) {
    const center = rect.left + rect.width / 2;
    left = Math.max(left, center - half * rect.height);
    right = Math.min(right, center + half * rect.height);
  }
  if (!image.closest('.seat__avatar--bust')) {
    left = Math.max(left, rect.left);
    right = Math.min(right, rect.left + rect.width);
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.top + rect.height);
  }
  if (!rendered) {
    // A library crop already defines the crown-to-chest height. Its four
    // transparent safety rows represent a different percentage of each crop.
    // Do not magnify the shorter window a second time. Collision detection
    // still uses the decoded painted silhouette in the rendered branch.
    if (image.dataset.portrait && style.objectFit === 'cover') {
      top = 0;
      bottom = rect.height;
    }
    const transform =
      (style.transform === 'none' ? 1 : new DOMMatrix(style.transform).d) *
      (includeFocus ? permanentAvatarFocusScale(image) : 1);
    top = rect.height + (top - rect.height) * transform;
    bottom = rect.height + (bottom - rect.height) * transform;
  }
  return { left, top, width: right - left, height: bottom - top };
}

export function createOpponentAvatarLayout(
  scaler: HTMLElement,
  page: HTMLElement,
  state: OpponentAvatarState,
  schedule: () => void
) {
  let active = true;
  const observedAnimations = new WeakSet<Animation>();
  const resolved = (state.resolved ??= new Map<string, Alpha | null>());
  const pending = new Set<string>();
  const source = silhouetteKey;
  let spacingReady = false;
  const images = () => Array.from(scaler.querySelectorAll<HTMLImageElement>('.seat__avatar-img'));
  // Spectating changes no player's identity. The occupied bottom chair is only
  // the visual reference, and keeps its existing art and rail position.
  const anchorImage = () =>
    images().find((image) => image.closest('.seat--hero')) ??
    images().find((image) => image.closest('.seat-wrapper--hero'));
  const anchorSeat = () => anchorImage()?.closest<HTMLElement>('.seat');
  const isDesktopStage = () => page.classList.contains('table-page--desktop-stage');
  const fixedNinePhoneRail = () =>
    !isDesktopStage() &&
    page.dataset.seats === '9' &&
    matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches;
  // Six-max cash has fixed side stations too, at every phone height. The board
  // mask trims only the inner shoulder. Searching below the board for the
  // entire unmasked canvas pushed both lower chairs down beside the hero.
  // Until 2026-12-31 a page under 1121px still searched, so on a 320x568
  // phone the same watched table drew its lower chairs at 67% or at 82% of
  // the felt, depending on the characters seated when it opened.
  const fixedPhoneRail = () =>
    fixedNinePhoneRail() ||
    (!isDesktopStage() &&
      page.dataset.seats === '6' &&
      !page.classList.contains('table-page--tournament') &&
      matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches);
  // SeatSlot.css compacts non-hero side seats to 52px on portrait phones for
  // 7-, 8-, 9-, and 10-seat rings alike (:where([data-seats='7']..['10'])).
  const densePhoneSideRing = () =>
    !isDesktopStage() &&
    ['7', '8', '9', '10'].includes(page.dataset.seats ?? '') &&
    matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches;
  /* EVERY UPRIGHT DESKTOP RING STANDS ON ITS RAIL (2026-12-17). The desktop
     ring is placed whole by fitTableSeats, which reserves each pod. The
     per-character search below was written for phones: on a heads-up desktop
     table it found no room under the tab bar for the top chair's crown and
     moved that chair 806px across the window, off the table. Every seat
     count is now held on its rail here, as seven to nine seats already were,
     so no measurement can carry a chair away from its own seat. */
  const fixedDesktopRail = () =>
    page.classList.contains('table-page--desktop-ui') &&
    !page.classList.contains('table-page--desktop-landscape');
  /** The first pixel a chair may paint on: below the table tab bar when the
   * table sits in a multi-table window, otherwise the table page's own top. */
  const desktopStageTop = (): number => {
    const header = page
      .closest('.multi-table-page')
      ?.querySelector('.multi-table-page__tab-bar-wrapper');
    const headerBottom = header ? box(header).top + box(header).height : -Infinity;
    return Math.max(box(page).top, headerBottom);
  };
  /* A desktop top chair whose crown would start above the stage steps
     straight down by exactly that much, and by nothing else. The crown is the
     seat box's resting top less `--sp-art-rise`, which SeatSlot.tsx computes
     from layout offsets and the art's DECLARED scale (never a transformed
     box, never painted pixels, never an action pill that comes and goes), so
     every pass during a hand computes the same answer and the chair is placed
     once. Side and bottom chairs never step. */
  // The last crown drop the rail chose for each chair (see space()).
  const railDrops = new WeakMap<HTMLElement, number>();
  const desktopCrownDrop = (seat: HTMLElement, stageTop: number, ratio: number): number => {
    if (!seat.closest('.seat-wrapper--cap,.seat-wrapper--top') || !(ratio > 0)) return 0;
    // One owner per chair. Full rings (7 to 10) have their caps reserved by
    // fitTableSeats' desktop rail and are measured by painted crown in the
    // Cobalt suite; six-max's top pod is raised by useProtectedCardLayout to
    // the tab bar with only the crown clipped (Dan 2026-10-26). This step is
    // for the short rings (2 to 5 seats) that nothing else places.
    const seats = Number(page.dataset.seats);
    if (!(seats >= 2 && seats <= 5)) return 0;
    const current = (parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0) * ratio;
    const seatBox = box(seat);
    if (!(seatBox.height > 0)) return 0;
    const rise = parseFloat(getComputedStyle(seat).getPropertyValue('--sp-art-rise')) || 0;
    const crown = seatBox.top - current - Math.max(0, rise) * ratio;
    // Two pixels of rounding are tolerated so a ring that already clears the
    // header is never nudged by a sub-pixel difference.
    const deficit = stageTop - crown;
    return deficit > 2 ? Math.ceil(deficit) / ratio : 0;
  };
  // The two lower opponents share a rail row. Reserve their vertical position
  // before allocating space for wagers and captions around them.
  const fixedLowerRow = (seat: HTMLElement) => {
    if (
      isDesktopStage() ||
      page.dataset.seats !== '6' ||
      page.dataset.hero !== 'true' ||
      !matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches
    )
      return false;
    const wrapper = seat.closest<HTMLElement>('.seat-wrapper');
    return !!wrapper && parseFloat(wrapper.style.top) > 50 && parseFloat(wrapper.style.left) !== 50;
  };
  /* EVERY TOP CHAIR STANDS ON THE RAIL (Dan 2026-11-22, topChairRail.ts).
     On a portrait phone or tablet a top chair is placed by its rail station
     alone and is never nudged: not by the joint solver, not by a wager making
     room. This allocator used to hold its crown (and, on six-max, the caption
     lane above it) under the tab bar and clear of the jackpot plate, and the
     only way to do that was to push the whole pod, plate first, down onto the
     felt. The chair is a fixed fact for every other chair instead: they keep
     clear of it exactly as they keep clear of the board, and it keeps its
     place in the ring order. */
  const railCapSeat = (seat: HTMLElement) =>
    !isDesktopStage() &&
    topChairRailViewport(window.innerWidth, window.innerHeight) &&
    seat !== anchorSeat() &&
    !!seat.closest('.seat-wrapper--cap,.seat-wrapper--top');
  const railCapSeats = () =>
    Array.from(scaler.querySelectorAll<HTMLElement>('.seat')).filter(
      (seat) => !seat.classList.contains('seat--empty') && railCapSeat(seat)
    );
  /** Chairs the allocator may nudge: every opponent but a rail-placed one. */
  const spacedSeats = () => movableSeats().filter((seat) => !railCapSeat(seat));
  const movableSeats = (includeEmpty = false) => {
    const anchor = anchorSeat();
    return Array.from(scaler.querySelectorAll<HTMLElement>('.seat')).filter(
      (seat) => seat !== anchor && (includeEmpty || !seat.classList.contains('seat--empty'))
    );
  };
  /* The rail position of every chair that is NOT being spaced (the hero's
     own and every empty seat), for opponentRingOrderKept. A `.seat` box is
     its wrapper's layout box, so an unshifted chair's box centre IS its rail
     position. */
  const otherChairs = (): ChairPoint[] =>
    Array.from(scaler.querySelectorAll<HTMLElement>('.seat'))
      .filter(
        (seat) =>
          seat === anchorSeat() || seat.classList.contains('seat--empty') || railCapSeat(seat)
      )
      .map((seat) => box(seat))
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }));
  /* THE BACKSTOP. Whatever path set a chair's nudge (the joint solver, a
     wager making room, the observer footer fit), the frame is only kept if the
     chairs still read in their real order around the table. The rail position
     comes from each chair's WRAPPER, which a nudge never moves (the translate
     is on `.seat`), so this reads the truth from the DOM rather than trusting
     any one solver. If the order is broken every nudge is withdrawn and the
     chairs sit exactly on their rails: an overlapping avatar is cosmetic, a
     player drawn in the wrong seat misreports the action order to the whole
     table. Returns true when it had to withdraw anything. */
  const holdChairs = (): boolean => {
    const ratio = tableRenderScale(scaler);
    const chairs = Array.from(scaler.querySelectorAll<HTMLElement>('.seat'))
      .map((seat) => {
        const wrapper = seat.closest<HTMLElement>('.seat-wrapper');
        const r = wrapper ? box(wrapper) : null;
        return r && r.width > 0 && r.height > 0
          ? { seat, rail: { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
          : null;
      })
      .filter((c): c is { seat: HTMLElement; rail: ChairPoint } => c !== null);
    const nudge = (seat: HTMLElement): [number, number] => [
      (parseFloat(seat.style.getPropertyValue('--sp-opponent-x')) || 0) * ratio,
      (parseFloat(seat.style.getPropertyValue('--sp-opponent-y')) || 0) * ratio,
    ];
    const frame = box(scaler);
    const centre =
      frame.width > 0 && frame.height > 0
        ? { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 }
        : undefined;
    const railPoints = chairs.map((c) => c.rail);
    const shownPoints = chairs.map(({ seat, rail }) => {
      const [x, y] = nudge(seat);
      return { x: rail.x + x, y: rail.y + y };
    });
    /* The solver only reaches for the compact rule on a ring with no own-seat
       layout, so the backstop accepts either; what it refuses is any frame
       that reorders the ring or carries a chair past a neighbour, whoever
       wrote it. */
    const kept =
      opponentSeatsKept(railPoints, shownPoints, centre) ||
      opponentSeatsCompact(railPoints, shownPoints, centre);
    if (kept) return false;
    let reset = false;
    for (const { seat } of chairs) {
      const [x, y] = nudge(seat);
      if (Math.abs(x) < 0.01 && Math.abs(y) < 0.01) continue;
      seat.style.setProperty('--sp-opponent-x', '0px');
      seat.style.setProperty('--sp-opponent-y', '0px');
      delete seat.dataset.opponentLane;
      if (state.shifts.has(seat)) state.shifts.set(seat, [0, 0]);
      reset = true;
    }
    return reset;
  };
  const futureCaption = (seat: HTMLElement | null | undefined): Box[] => {
    if (
      isDesktopStage() ||
      !seat ||
      seat.classList.contains('seat--empty') ||
      !['6', '9'].includes(page.dataset.seats || '') ||
      window.innerWidth <= 480 ||
      window.innerWidth > 640 ||
      window.innerHeight <= window.innerWidth
    )
      return [];
    // A revealed hand may use the existing compact caption position above its
    // card row. Its caption and animation occupy that translated lane only.
    const action = seat.querySelector<HTMLElement>(':scope > .seat__action');
    const translated =
      action?.style.translate && seat.querySelector('.seat__cards--revealed')
        ? action.style.translate
        : null;
    const [dx, dy] = translated ? translated.split(/\s+/).map(parseFloat) : [0, 0];
    const scale = tableRenderScale(scaler);
    const rect = box(seat);
    const style = getComputedStyle(seat);
    // A rail-placed top chair's lane is clamped under the tab bar (SeatSlot.css).
    const drop = parseFloat(seat.style.getPropertyValue('--sp-rail-caption-drop')) || 0;
    return [
      crownActionReservation({
        seatLeft: rect.left + (dx || 0) * scale,
        seatTop: rect.top + ((dy || 0) + drop) * scale,
        seatWidth: rect.width,
        rise: parseFloat(style.getPropertyValue('--sp-art-rise')) || 0,
        tagHeight: parseFloat(style.getPropertyValue('--sp-tag-h')) || 20,
        scale,
      }),
    ];
  };
  const fixedHeroCards = () => {
    const seat = anchorSeat();
    if (
      isDesktopStage() ||
      !seat?.classList.contains('seat--hero') ||
      !['6', '9'].includes(page.dataset.seats || '') ||
      !matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches
    )
      return [];
    return privateCardLane(scaler, page, seat, tableRenderScale(scaler)).boxes;
  };
  const anchorFacts = () =>
    Array.from(
      anchorSeat()?.querySelectorAll(
        '.seat__info,.seat__action,.seat__bounty,.seat__position-badge,.seat__cards .seat__card'
      ) ?? []
    );

  const paintedParts = (image: HTMLImageElement, permanent = true): Box[] => {
    const own = resolved.get(source(image));
    if (!own) return [];
    const ratio = tableRenderScale(scaler);
    const rect = permanent ? restingAvatarBox(image, ratio) : undefined;
    const wrap = image.closest<HTMLElement>('.seat__avatar-wrap');
    const transforms = [
      getComputedStyle(image).transform,
      wrap ? getComputedStyle(wrap).getPropertyValue('--sp-avatar-rest-transform').trim() : '',
    ];
    const axisAligned = transforms.every((transform) => {
      if (!transform || transform === 'none') return true;
      const matrix = new DOMMatrix(transform);
      return Math.abs(matrix.b) < 1e-8 && Math.abs(matrix.c) < 1e-8;
    });
    return (axisAligned && own.bands?.length ? own.bands : [own])
      .map((part) => subject(image, part, true, rect))
      .filter((part) => part.width > 0 && part.height > 0);
  };
  const idleOrigin = (image: HTMLImageElement): [number, number] | null => {
    const wrap = image.closest<HTMLElement>('.seat__avatar-wrap');
    const seat = image.closest<HTMLElement>('.seat');
    if (
      !wrap ||
      !seat ||
      getComputedStyle(wrap).getPropertyValue('--sp-avatar-rest-transform').trim()
    )
      return null;
    const ratio = tableRenderScale(scaler);
    const origin = getComputedStyle(wrap).transformOrigin.split(/\s+/).map(parseFloat);
    let x = origin[0] || 0,
      y = origin[1] || 0;
    let node: HTMLElement | null = wrap;
    while (node && node !== seat) {
      const parent = node.offsetParent as HTMLElement | null;
      x += node.offsetLeft + (parent?.clientLeft || 0);
      y += node.offsetTop + (parent?.clientTop || 0);
      node = parent;
    }
    if (node !== seat) return null;
    const anchor = box(seat);
    return [anchor.left + x * ratio, anchor.top + y * ratio];
  };
  const peerPaint = (image: HTMLImageElement) => {
    const parts = paintedParts(image),
      origin = idleOrigin(image);
    return origin ? opponentIdleEnvelope(parts, origin, tableRenderScale(scaler)) : parts;
  };
  // Snapshot DOM geometry once for each finite wager-placement trial. The
  // returned narrow-phase query only reads decoded runs and numeric boxes.
  const preparePaintedTouch = (image: HTMLImageElement, permanent = true, restBox?: Box) => {
    const ratio = tableRenderScale(scaler);
    const fallback = permanent ? (restBox ?? restingAvatarBox(image, ratio)) : box(image);
    const origin = permanent ? idleOrigin(image) : null;
    const conservative = origin ? opponentIdleEnvelope([fallback], origin, ratio)[0] : fallback;
    const refuse = (target: Box, gap = 0) => overlap(conservative, target, gap);
    if (!permanent) return refuse;
    const own = resolved.get(source(image));
    if (!own) return refuse;
    const wrap = image.closest<HTMLElement>('.seat__avatar-wrap');
    const transforms = [
      getComputedStyle(image).transform,
      wrap ? getComputedStyle(wrap).getPropertyValue('--sp-avatar-rest-transform').trim() : '',
    ];
    const axisAligned = transforms.every((transform) => {
      if (!transform || transform === 'none') return true;
      const matrix = new DOMMatrix(transform);
      return matrix.is2D && Math.abs(matrix.b) < 1e-8 && Math.abs(matrix.c) < 1e-8;
    });
    if (!axisAligned || !own.spans?.length || !image.closest('.seat__avatar--bust')) return refuse;
    const clipped = subject(image, { left: 0, top: 0, right: 1, bottom: 1 }, true, fallback);
    // Alpha coordinates span the original image. The shoulder mask clips
    // them horizontally without compressing them toward the centre.
    const content =
      image.dataset.portrait && getComputedStyle(image).objectFit === 'cover' ? fallback : clipped;
    const visible = origin ? opponentIdleEnvelope([clipped], origin, ratio)[0] : clipped;
    const spans = origin ? opponentIdleSpans(own.spans, content, origin, ratio) : own.spans;
    return (target: Box, gap = 0) =>
      overlap(visible, target, gap) && opponentPaintSpansTouch(spans, content, target, gap);
  };
  const lowerLaneLimits = (rounding = 0): { top: number; bottom: number } | null => {
    const board = page.querySelector('.community-area');
    const hero = anchorImage();
    const heroParts = [
      ...(hero ? paintedParts(hero) : []),
      ...futureCaption(anchorSeat()),
      ...anchorFacts()
        .map(box)
        .filter((part) => part.width > 0 && part.height > 0),
    ];
    if (!board || !heroParts.length) return null;
    const boardBox = box(board);
    const top = boardBox.top + boardBox.height + 3 + rounding;
    const bottom = Math.min(...heroParts.map((part) => part.top)) - 3 - rounding;
    return bottom > top ? { top, bottom } : null;
  };
  const captions = () =>
    movableSeats().flatMap((seat) =>
      Array.from(seat.querySelectorAll<HTMLElement>(':scope > .seat__info,:scope > .seat__action'))
    );
  const fullRingShowdown = () => {
    const rows = Array.from(
      scaler.querySelectorAll('.seat__cards--opponent.seat__cards--revealed')
    );
    return (
      !scaler.querySelector('.seat__allin-puck') &&
      rows.length > 0 &&
      rows.every((row) => row.querySelectorAll('.seat__card').length === 5)
    );
  };
  const compactAllIn = () =>
    page.getAttribute('data-seats') === '9' &&
    window.innerWidth <= 340 &&
    page.clientWidth <= 340 &&
    (Boolean(scaler.querySelector('.seat__allin-puck')) || fullRingShowdown()) &&
    Boolean(scaler.querySelector('.seat__cards--revealed > :nth-child(5)'));
  const prepare = (_handKey = 'current') => {
    syncOpponentCaptionBoundary(
      state,
      captions(),
      `${window.innerHeight > window.innerWidth ? 'portrait' : 'landscape'}:${scaler.clientWidth}:${scaler.clientHeight}:${page.clientWidth}:${page.clientHeight}:${images().map(source).join('|')}`
    );
    spacingReady = false;
    const all = images().filter((image) => image.complete && image.naturalWidth > 0);
    if (!all.length) {
      state.key = '';
      state.locked = false;
      state.shifts = new WeakMap();
      state.lowerLaneKey = undefined;
      scaler.querySelectorAll<HTMLElement>('.seat,.seat__avatar').forEach((element) => {
        delete element.dataset.opponentLane;
        for (const name of ['--sp-opponent-art-scale', '--sp-opponent-x', '--sp-opponent-y'])
          element.style.removeProperty(name);
      });
      captions()
        .filter((caption) => caption.matches('.seat__action'))
        .forEach((action) => action.style.removeProperty('translate'));
      return false;
    }
    for (const image of all) {
      const url = source(image);
      if (!resolved.has(url) && !pending.has(url)) {
        pending.add(url);
        if (resolvedMetadata.has(url)) {
          // Already decoded on this session: populate on the existing microtask
          // boundary so initial mount still reserves card/wager slots before
          // metadata rebasing, while avoiding any second canvas decode.
          const cachedValue = resolvedMetadata.get(url)!;
          void Promise.resolve(cachedValue).then((value) => {
            if (active) {
              resolved.set(url, value);
              schedule();
            }
          });
        } else if (image.complete && image.naturalWidth) {
          void alpha(image).then((value) => {
            // Decoded bytes belong to the URL, not the DOM node that began
            // the read. A roster/profile render can replace that node while a
            // current portrait still needs the same pending metadata.
            if (active) {
              resolved.set(url, value);
              schedule();
            }
          });
        }
      }
    }
    if (all.some((image) => !resolved.has(source(image)))) return false;
    const anchor = anchorImage();
    if (anchor && !all.includes(anchor)) return false;
    // An empty bottom chair supplies no display reference. Match the largest
    // native decoded subject without turning that side chair into a Hero.
    const hero =
      anchor ??
      all.reduce<HTMLImageElement | undefined>((largest, image) => {
        const own = resolved.get(source(image));
        if (!own) return largest;
        const previous = largest && resolved.get(source(largest));
        return !largest ||
          !previous ||
          subject(image, own, false, undefined, false).height >
            subject(largest, previous, false, undefined, false).height
          ? image
          : largest;
      }, undefined);
    if (!hero) return false;
    const heroAlpha = resolved.get(source(hero));
    if (!heroAlpha) return false; // Preserve existing visible artwork if its public metadata is unavailable.
    // Side portraits share the regular seat diameter. Using the enlarged
    // hero as their target makes the side-clearance limit shrink the whole
    // ring, cancelling the hero's gain on the actual painted character.
    // An empty bottom chair still has the seated table's full-size slot.
    // A side chair supplies the decoded artwork, never its compact diameter.
    // Cash and tournament alike, across every dense portrait phone ring
    // (7/8/9/10 seats, matching SeatSlot.css:5168): when the bottom chair is
    // open, a 52px side chair supplies the decoded artwork, never its compact
    // diameter.
    const observerReference = !anchor && densePhoneSideRing();
    const referenceGain = observerReference
      ? Math.min(124, Math.max(50, scaler.clientWidth * 0.158)) /
        parseFloat(getComputedStyle(hero.closest('.seat__avatar')!).height)
      : 1;
    const heroPremium = nineSeatHeroArtRatio(page, hero);
    const target = (subject(hero, heroAlpha, false).height * referenceGain) / heroPremium;
    const baseTarget =
      (subject(hero, heroAlpha, false, undefined, false).height * referenceGain) / heroPremium;
    /* THE HERO'S CIRCLE IS THE CEILING (Dan 2026-11-09).
       Dan, with a PLO4 Lightning screenshot: "the 'hero' avatar is smaller then
       all the other avatars at the table, it should always be the same size."

       --sp-opponent-art-scale is consumed by `.seat__avatar` - the circle, its
       2.5px ring, its gradient backing AND the portrait, all at once - so a
       factor derived purely from painted-subject heights also decides how big
       an opponent's VISIBLE CIRCLE is. Measured with
       scripts/dev/measure-seat-avatar-art.mjs on 2026-11-09, 9-max at 375px:

         declared hero slot      66.67px  (50 * 1.3333, the 2026-08-15 ruling)
         declared villain slot   37.66px
         character-art hero      factor 1.7709 -> villain circle 66.68px  (equal)
         photo hero              factor 1.9871 -> villain circle 74.80px  (+12.2%)

       Every scene any e2e beat renders gives the hero character art, whose
       painted subject carries transparent margins, and the factor lands the
       opponent circle on the hero's to within 0.02px - which is why nobody saw
       this. A real human player has a PHOTOGRAPH: opaque edge to edge, so its
       painted subject IS its whole circle, the target grows ~12%, and every
       opponent circle outgrows the hero's on every phone width. The hero
       becomes the smallest avatar at the table, exactly as reported.

       So the subject match is capped by the one thing it was never allowed to
       change: an opponent's rendered circle may match the hero's and may be
       smaller, never larger. The cap reads DECLARED slot heights (`scale:` does
       not participate in layout, so these are feedback-free) and binds only
       when the uncapped factor would overgrow the hero. Where it binds, the
       opponent lands on the hero's own circle - the same appearance the
       character-art tables have always had.
       tests/the-hero-avatar-is-never-the-smallest.law.test.ts */
    const slotHeight = (avatar: HTMLElement) => {
      const declared = getComputedStyle(avatar).height;
      return declared.endsWith('px') && Number.isFinite(parseFloat(declared))
        ? parseFloat(declared)
        : avatar.offsetHeight;
    };
    const heroSlot = slotHeight(hero.closest<HTMLElement>('.seat__avatar')!) * referenceGain;
    const scales: string[] = [];
    for (const image of all) {
      const avatar = image.closest<HTMLElement>('.seat__avatar')!;
      const seat = image.closest<HTMLElement>('.seat')!;
      if (image === hero && !observerReference) {
        avatar.style.removeProperty('--sp-opponent-art-scale');
        continue;
      }
      const own = resolved.get(source(image));
      if (!own) continue;
      const ownSlot = slotHeight(avatar);
      const ceiling = heroSlot > 0 && ownSlot > 0 ? heroSlot / ownSlot : Infinity;
      // A conservative collision rectangle includes transparent padding.
      // It cannot measure the character. Match the declared seat diameter.
      const factor =
        own.boundsOnly && Number.isFinite(ceiling)
          ? ceiling
          : Math.min(target / subject(image, own, false).height, ceiling);
      const value = factor.toFixed(6);
      if (avatar.style.getPropertyValue('--sp-opponent-art-scale') !== value) {
        avatar.style.setProperty('--sp-opponent-art-scale', value);
        seat.dispatchEvent(new Event('opponentavatarresize'));
      }
      const baseValue = (baseTarget / subject(image, own, false, undefined, false).height).toFixed(
        6
      );
      scales.push(`${seat.dataset.playerId}:${image.currentSrc || image.src}:${baseValue}`);
    }
    // Set the baseline before cards, captions or wagers are allocated. The
    // later paint fitter only enlarges, so it cannot repair a wide native bust.
    // Dan 2026-11-18: one wide portrait used to shrink the WHOLE ring, and for
    // the rest of the session: the shared `--sp-nine-rail-bust` started from
    // its own last value and could only ever be multiplied down. Now the ring
    // always takes the approved base, and a portrait whose own art is too
    // wide for the rail beside the board takes the largest size that clears,
    // on its own chair only. Each chair's value is a function of its own
    // portrait and the table geometry, so it is the same on every pass,
    // nobody else's size moves when a player comes or goes, and it returns to
    // the base when that player leaves the chair.
    // tests/mobile-avatars-never-ratchet-smaller.law.test.ts
    if (fixedNinePhoneRail()) {
      const board = scaler.querySelector('.community-area')?.getBoundingClientRect();
      if (board && board.width) {
        const viewport = page.getBoundingClientRect(),
          ratio = tableRenderScale(scaler);
        for (const image of all) {
          const wrapper = image.closest<HTMLElement>('.seat-wrapper');
          const own = resolved.get(source(image));
          if (!wrapper || !own || !image.closest('.seat__avatar--bust')) continue;
          // alignPortraitRail already clips this shoulder at the board. Scaling
          // from that clipped edge alternates between two sizes with seat zero
          // empty and prevents the observer's layout from settling.
          if (
            page.classList.contains('table-page--tournament') &&
            image.dataset.portrait &&
            wrapper.dataset.boardSide === 'true'
          ) {
            wrapper.style.removeProperty('--sp-seat-rail-bust');
            continue;
          }
          const current =
            parseFloat(wrapper.style.getPropertyValue('--sp-seat-rail-bust')) ||
            NINE_SEAT_PHONE_RAIL_BUST;
          const rect = restingAvatarBox(image, ratio);
          const paint = subject(image, own, true, rect);
          const limit = fixedRailBustLimit(
            paint,
            rect.left + rect.width / 2,
            viewport,
            board,
            2 * ratio,
            Infinity
          );
          if (!Number.isFinite(limit) || limit <= 0) continue;
          // The 2px of air is a cushion, not a display. A portrait that would
          // only enter the cushion at the base keeps the base, so the ring
          // stays one size; only one that would actually reach the screen edge
          // or the board takes its own smaller size.
          const touch = fixedRailBustLimit(
            paint,
            rect.left + rect.width / 2,
            viewport,
            board,
            0,
            Infinity
          );
          const next =
            current * touch >= NINE_SEAT_PHONE_RAIL_BUST
              ? NINE_SEAT_PHONE_RAIL_BUST
              : Math.min(NINE_SEAT_PHONE_RAIL_BUST, Math.floor(current * limit * 1000) / 1000);
          if (next >= NINE_SEAT_PHONE_RAIL_BUST - 0.0005)
            wrapper.style.removeProperty('--sp-seat-rail-bust');
          else if (Math.abs(next - current) >= 0.001)
            wrapper.style.setProperty('--sp-seat-rail-bust', String(next));
        }
        // A chair left empty keeps no portrait's size.
        for (const wrapper of scaler.querySelectorAll<HTMLElement>('.seat-wrapper'))
          if (!wrapper.querySelector('.seat:not(.seat--empty) .seat__avatar--bust'))
            wrapper.style.removeProperty('--sp-seat-rail-bust');
      }
    }
    if (state.lowerLaneKey && !state.locked) {
      const limits = lowerLaneLimits();
      const signature = limits ? `${limits.top}:${limits.bottom}` : '';
      if (signature !== state.lowerLaneKey) {
        const lowerSeats = Array.from(
          scaler.querySelectorAll<HTMLElement>('.seat[data-opponent-lane="lower"]')
        );
        const heroParts = [
          ...(anchor ? paintedParts(anchor) : []),
          ...futureCaption(anchorSeat()),
          ...anchorFacts()
            .map(box)
            .filter((part) => part.width > 0 && part.height > 0),
        ];
        const stillClear =
          limits &&
          lowerSeats.every((seat) => {
            const image = seat.querySelector<HTMLImageElement>('.seat__avatar-img');
            const parts = [
              ...(image ? paintedParts(image) : []),
              ...futureCaption(seat),
              ...Array.from(
                seat.querySelectorAll(
                  ':scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge'
                )
              )
                .map(box)
                .filter((part) => part.width > 0 && part.height > 0),
            ];
            return opponentFitsLowerLane(parts, limits, heroParts);
          });
        // A changed caption/board boundary does not move an already clear pod.
        // Only an actual obstruction returns to the existing finite allocator.
        if (!stillClear) state.key = '';
        state.lowerLaneKey = stillClear && lowerSeats.length ? signature : undefined;
      }
    }
    const key = `${scaler.clientWidth}:${scaler.clientHeight}:${page.clientWidth}:${page.clientHeight}:${Math.round(tableRenderScale(scaler) * 1000)}:${page.classList.contains('table-page--desktop-stage') ? 'stage' : 'native'}:${hero.closest<HTMLElement>('.seat')?.dataset.playerId}:${source(hero)}:${anchor ? 'anchor' : 'native'}:${baseTarget.toFixed(2)}:${scales.join('|')}`;
    const replacedChair =
      state.locked &&
      all.some((image) => {
        const seat = image.closest<HTMLElement>('.seat')!;
        return seat !== anchorSeat() && !state.shifts.has(seat);
      });
    let ringChanged = false;
    if (state.key !== key || replacedChair) {
      ringChanged = true;
      state.key = key;
      state.locked = false;
      state.shifts = new WeakMap();
      state.lowerLaneKey = undefined;
      state.idleReservedKey = undefined;
      captions()
        .filter((caption) => caption.matches('.seat__action'))
        .forEach((action) => action.style.removeProperty('translate'));
      scaler.querySelectorAll<HTMLElement>('.seat').forEach((seat) => {
        delete seat.dataset.opponentLane;
        seat.style.removeProperty('--sp-opponent-x');
        seat.style.removeProperty('--sp-opponent-y');
      });
    }
    // SeatSlot measures caption clearance on the existing animation frame.
    // Allocate once that permanent artwork rise has reached its caption.
    spacingReady = !ringChanged;
    if (ringChanged) schedule();
    return ringChanged;
  };
  /** Everything a rail-placed chair draws, as fixed facts for the others. */
  const railCapFacts = (): Box[] =>
    railCapSeats().flatMap((seat) => {
      const image = seat.querySelector<HTMLImageElement>('.seat__avatar-img');
      return [
        ...(image && resolved.get(source(image)) ? peerPaint(image) : []),
        ...futureCaption(seat),
        ...Array.from(
          seat.querySelectorAll(
            ':scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge'
          )
        ).map(box),
      ].filter((r) => r.width > 0 && r.height > 0);
    });
  /** A rail-placed chair carries no nudge, whatever an earlier layout left. */
  const holdRailCapSeats = () => {
    for (const seat of railCapSeats()) {
      delete seat.dataset.opponentLane;
      if (seat.style.getPropertyValue('--sp-opponent-x') !== '0px')
        seat.style.setProperty('--sp-opponent-x', '0px');
      if (seat.style.getPropertyValue('--sp-opponent-y') !== '0px')
        seat.style.setProperty('--sp-opponent-y', '0px');
      state.shifts.set(seat, [0, 0]);
    }
  };
  const tryShiftOwnerForWager = (seat: HTMLElement, deltaY: number, accept: () => boolean) => {
    const old = state.shifts.get(seat);
    if (
      fixedPhoneRail() ||
      railCapSeat(seat) ||
      state.locked ||
      !old ||
      !Number.isFinite(deltaY) ||
      seat === anchorSeat()
    )
      return false;
    const ratio = tableRenderScale(scaler);
    const parts = (owner: HTMLElement): Box[] => {
      const image = owner.querySelector<HTMLImageElement>('.seat__avatar-img');
      const own = image && resolved.get(source(image));
      return [
        ...(image && own ? paintedParts(image) : []),
        ...futureCaption(owner),
        ...Array.from(
          owner.querySelectorAll(
            ':scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge'
          )
        )
          .map(box)
          .filter((r) => r.width > 0 && r.height > 0),
      ];
    };
    const pageBox = box(page);
    const header = page
      .closest('.multi-table-page')
      ?.querySelector('.multi-table-page__tab-bar-wrapper');
    const top = header ? box(header).top + box(header).height + 0.5 : pageBox.top + 0.5;
    // The control rows are fixed outside the wrapper's flow. Protect their
    // actual painted boxes too: a tall tournament dock can leave the wrapper
    // below the buttons, and that occupied lane must never receive a player.
    const fixed = Array.from(
      page.querySelectorAll(
        '.community-area,.bbj-widget,.bbj-mini-plate,.mtp-lobby-btn,.chat-collapsed,.action-panel-wrapper,.pre-action-bar,.action-panel:not(.action-panel--raise),.tournament-dock,.tournament-hud,.hud-bl-row .prev-hand-card,.hud-bl-row .tbc-widget,.hud-bl-row .rabbit-hunt__button,.hud-bl-row .lth--hud'
      )
    )
      .concat(anchorFacts())
      .map(box)
      .filter((r) => r.width > 0 && r.height > 0);
    const hero = anchorImage();
    if (hero && resolved.get(source(hero))) fixed.push(...paintedParts(hero));
    fixed.push(...futureCaption(anchorSeat()), ...fixedHeroCards(), ...railCapFacts());
    const seats = spacedSeats();
    if (seats.some((other) => !state.shifts.has(other))) return false;
    const board = page.querySelector('.community-area');
    const lowerLane = lowerLaneLimits();
    if (!lowerLane && seats.some((other) => other.dataset.opponentLane === 'lower')) return false;
    const pods = seats.map((other) => ({
      parts: parts(other),
      peerParts: (() => {
        const image = other.querySelector<HTMLImageElement>('.seat__avatar-img');
        const staticParts = parts(other);
        const count = image ? paintedParts(image).length : 0;
        return image ? [...peerPaint(image), ...staticParts.slice(count)] : staticParts;
      })(),
      laneTop: other.dataset.opponentLane === 'lower' ? lowerLane?.top : undefined,
      laneBottom: other.dataset.opponentLane === 'lower' ? lowerLane?.bottom : undefined,
      capBottom:
        board &&
        (other.dataset.opponentLane === 'cap' ||
          (page.getAttribute('data-seats') === '9' &&
            other.closest('.seat-wrapper--cap,.seat-wrapper--top')))
          ? box(board).top
          : undefined,
    }));
    // A wager may make room locally, never move a chair to another row or
    // leap over the board. The same bound applies to each contacted peer.
    const maximumMotion = pods.map(({ parts }, index) =>
      !fixedLowerRow(seats[index]) && parts.length
        ? (Math.max(...parts.map((p) => p.top + p.height)) - Math.min(...parts.map((p) => p.top))) /
          2
        : 0
    );
    const changes = pushOpponentChain(
      pods,
      seats.indexOf(seat),
      deltaY,
      fixed,
      {
        left: pageBox.left + 2,
        top,
        width: pageBox.width - 4,
        height: pageBox.top + pageBox.height - top - 3,
      },
      maximumMotion
    );

    if (!changes) return false;
    return opponentShiftTransaction(seats, state.shifts, () => {
      for (let i = 0; i < seats.length; i++) {
        if (!changes[i]) continue;
        const other = seats[i];
        // Compose with an outer uncommitted proposal's actual position.
        const current = parseFloat(other.style.getPropertyValue('--sp-opponent-y')) || 0;
        other.style.setProperty('--sp-opponent-y', `${current + changes[i] / ratio}px`);
      }
      // A wager may make room; it may never seat a player in another chair.
      if (holdChairs()) return false;
      return accept();
    });
  };
  const captionRaiseBounds = (seat: HTMLElement) => {
    if (state.locked || !compactAllIn() || seat === anchorSeat()) return null;
    const info = seat.querySelector<HTMLElement>(':scope > .seat__info');
    const image = seat.querySelector<HTMLImageElement>('.seat__avatar-img');
    const parts = image ? paintedParts(image) : [];
    if (!info || !parts.length) return null;
    const top = Math.min(...parts.map((part) => part.top));
    const bottom = Math.max(...parts.map((part) => part.top + part.height));
    const left = Math.min(...parts.map((part) => part.left));
    const right = Math.max(...parts.map((part) => part.left + part.width));
    return opponentCaptionBounds(box(info), {
      left,
      top,
      width: right - left,
      height: bottom - top,
    });
  };
  const tryRaiseCaptionForWager = (
    seat: HTMLElement,
    wagerTop: number,
    accept: () => boolean
  ): boolean => {
    if (state.locked) return false;
    const limits = captionRaiseBounds(seat);
    // wagerTop is the future wager's top edge, not the requested INFO top.
    // A caller staging a pod movement subtracts that movement from wagerTop.
    if (!limits || !Number.isFinite(wagerTop)) return false;
    const raise = Math.max(0, limits.info.top + limits.info.height + 2 - wagerTop);
    if (raise <= 0.0001 || raise > limits.maxRaise + 0.0001) return false;
    const seats = movableSeats();
    const info = seat.querySelector<HTMLElement>(':scope > .seat__info')!;
    const action = seat.querySelector<HTMLElement>(':scope > .seat__action');
    const ratio = tableRenderScale(scaler);
    const shift = (element: HTMLElement, delta: number) => {
      const axes = element.style.getPropertyValue('translate').split(/\s+/).map(parseFloat);
      element.style.setProperty(
        'translate',
        `${axes[0] || 0}px ${(axes[1] || 0) + delta / ratio}px`
      );
    };
    const originalPot = Array.from(page.querySelectorAll('.pot-display,.pot-display__pile')).map(
      box
    );
    const area = (a: Box, b: Box) =>
      Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
    const potAreas = originalPot.map((pot) => area(limits.info, pot));
    return opponentShiftTransaction(seats, state.shifts, () => {
      shift(info, -raise);
      if (action) {
        const a = box(action),
          p = box(info);
        const delta = Math.min(0, p.top - a.height - 3 - a.top);
        if (delta) shift(action, delta);
        if (fullRingShowdown()) {
          const cards = Array.from(seat.querySelectorAll('.seat__cards--revealed .seat__card'))
            .map(box)
            .filter((card) => card.width > 0 && card.height > 0);
          const current = box(action);
          if (cards.some((card) => overlap(current, card, 0)))
            shift(
              action,
              Math.min(...cards.map((card) => card.top)) - current.height - 3 - current.top
            );
        }
      }
      if (!accept()) return false;
      const finalLimits = captionRaiseBounds(seat);
      if (!finalLimits || box(info).top < finalLimits.minTop - 0.0001) return false;
      const pageBox = box(page);
      const header = page
        .closest('.multi-table-page')
        ?.querySelector('.multi-table-page__tab-bar-wrapper');
      const top = header ? box(header).top + box(header).height + 0.5 : pageBox.top + 0.5;
      const visible = (element: Element) => {
        const style = getComputedStyle(element);
        return (
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          parseFloat(style.opacity) !== 0
        );
      };
      const fixed = Array.from(
        page.querySelectorAll(
          '.community-area,.bbj-widget,.bbj-mini-plate,.mtp-lobby-btn,.chat-collapsed,.action-panel-wrapper,.pre-action-bar,.action-panel:not(.action-panel--raise),.tournament-dock,.tournament-hud,.hud-bl-row .prev-hand-card,.hud-bl-row .tbc-widget,.hud-bl-row .rabbit-hunt__button,.hud-bl-row .lth--hud,.dealer-button,.seat__cards--revealed .seat__card'
        )
      )
        .concat(anchorFacts().filter((fact) => fact.matches('.seat__card')))
        .filter(visible)
        .map(box)
        .filter((r) => r.width > 0 && r.height > 0);
      const foreign = Array.from(
        scaler.querySelectorAll<HTMLElement>(
          '.seat__info,.seat__action,.seat__bounty,.seat__position-badge'
        )
      )
        .filter((element) => element !== info && element !== action && visible(element))
        .map(box)
        .filter((r) => r.width > 0 && r.height > 0);
      const peerTests = images()
        .filter((image) => !seat.contains(image) && visible(image))
        .map((image) => preparePaintedTouch(image));
      const facts = [info, ...(action ? [action] : [])];
      for (const fact of facts) {
        const r = box(fact);
        if (
          r.left < pageBox.left + 2 - 0.0001 ||
          r.left + r.width > pageBox.left + pageBox.width - 2 + 0.0001 ||
          r.top < top - 0.0001 ||
          r.top + r.height > pageBox.top + pageBox.height - 3 + 0.0001
        )
          return false;
        if (
          [...fixed, ...foreign].some(
            (other) =>
              Math.min(r.left + r.width, other.left + other.width) - Math.max(r.left, other.left) >
                0.0001 &&
              Math.min(r.top + r.height, other.top + other.height) - Math.max(r.top, other.top) >
                0.0001
          )
        )
          return false;
        if (peerTests.some((touches) => touches(r, 0))) return false;
        if (fact === action && originalPot.some((pot) => overlap(r, pot, 0))) return false;
      }
      // Preserve existing raw-width pot/name overlap; never create more of it.
      if (originalPot.some((pot, i) => area(box(info), pot) > potAreas[i] + 0.001)) return false;
      return true;
    });
  };
  const reservePeerIdle = () => {
    if (!compactAllIn() || !state.key || state.idleReservedKey === state.key) return false;
    const seats = movableSeats();
    if (seats.some((seat) => !state.shifts.has(seat))) return false;
    state.idleReservedKey = state.key;
    let changed = false;
    // One finite contact pass belongs to this original compact allocation.
    for (let pass = 0; pass < seats.length; pass++) {
      let advanced = false;
      for (const seat of seats) {
        const image = seat.querySelector<HTMLImageElement>('.seat__avatar-img');
        if (!image) continue;
        const touches = preparePaintedTouch(image);
        const targets = seats
          .filter((peer) => peer !== seat)
          .flatMap((peer) =>
            Array.from(
              peer.querySelectorAll(
                ':scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge'
              )
            ).map(box)
          )
          .filter((r) => r.width > 0 && r.height > 0);
        const target = targets.find((r) => touches(r, 0));
        if (!target) continue;
        const parts = peerPaint(image).filter((part) => overlap(part, target, 0));
        if (!parts.length) continue;
        const centre =
          parts.reduce((sum, part) => sum + part.top + part.height / 2, 0) / parts.length;
        const down = centre >= target.top + target.height / 2;
        const delta = down
          ? Math.max(...parts.map((part) => target.top + target.height - part.top)) + 0.001
          : Math.min(...parts.map((part) => target.top - part.top - part.height)) - 0.001;
        if (tryShiftOwnerForWager(seat, delta, () => !preparePaintedTouch(image)(target, 0))) {
          changed = true;
          advanced = true;
          break;
        }
      }
      if (!advanced) break;
    }
    return changed;
  };
  const space = () => {
    if (!state.key || !spacingReady || state.locked) return false;
    // An arriving caption/character has no resting rectangle yet. Let its
    // existing animationend event request the first allocation; infinite
    // breathing remains visible and never delays the permanent layout.
    const entering = movableSeats(true).some((seat) => {
      if (state.shifts.has(seat)) return false;
      const animations = [
        ...seat.getAnimations(),
        ...Array.from(
          seat.querySelectorAll<HTMLElement>('.seat__avatar-wrap,.seat__action')
        ).flatMap((element) => element.getAnimations({ subtree: true })),
      ].filter(
        (animation) =>
          animation.playState === 'running' &&
          Number.isFinite(animation.effect?.getComputedTiming().iterations)
      );
      for (const animation of animations)
        if (!observedAnimations.has(animation)) {
          observedAnimations.add(animation);
          // WAAPI entry animations have no DOM animationend. Resume this
          // finite placement once, only while its owning table is mounted.
          const completed = () => {
            if (active) schedule();
          };
          void animation.finished.then(completed, completed);
        }
      return animations.length > 0;
    });
    if (entering) {
      spacingReady = false;
      return false;
    }
    let changed = false;
    const ratio = tableRenderScale(scaler);
    // Fit the observer reference only during the original allocation, after
    // SeatSlot's caption clearance has settled. Include the current offset so
    // another initial pass cannot undo or compound an already applied fit.
    const referenceSeat = anchorSeat();
    const footer = page.querySelector('.spectator-footer-bar');
    if (referenceSeat && !referenceSeat.classList.contains('seat--hero') && footer) {
      const panel = referenceSeat.querySelector(':scope > .seat__info');
      if (panel) {
        const panelBox = box(panel);
        const footerBox = box(footer);
        const overlapsFooter =
          panelBox.left < footerBox.left + footerBox.width &&
          panelBox.left + panelBox.width > footerBox.left;
        const intrusion = overlapsFooter ? panelBox.top + panelBox.height + 3 - footerBox.top : 0;
        if (intrusion > 0) {
          const current = parseFloat(referenceSeat.style.getPropertyValue('--sp-opponent-y')) || 0;
          referenceSeat.style.setProperty('--sp-opponent-y', `${current - intrusion / ratio}px`);
          changed = true;
        }
      }
    }
    // The fixed phone chairs belong to the mirrored rail. A player joining,
    // an action caption or a wager must not send a chair across the felt.
    // The upright desktop ring already reserves the entire pod in
    // fitSeatToViewport. A second per-character search here made opposite
    // chairs land at different distances from the same rail.
    if (fixedPhoneRail() || fixedDesktopRail()) {
      const stageTop = desktopStageTop();
      for (const seat of movableSeats()) {
        const drop = fixedPhoneRail() ? 0 : desktopCrownDrop(seat, stageTop, ratio);
        // Only the rail's own decision counts as a change. A wager owner
        // shift (tryShiftOwnerForWager) is overwritten here exactly as it
        // always was, without asking for another pass: reporting that reset
        // as a change re-ran the wager allocator, which shifted the chair
        // again, so a nine-seat all-in scene never settled (WebKit CI,
        // 2026-12-17). The crown drop is stable, so it reports once.
        if ((railDrops.get(seat) ?? 0) !== drop) changed = true;
        railDrops.set(seat, drop);
        seat.style.setProperty('--sp-opponent-x', '0px');
        seat.style.setProperty('--sp-opponent-y', `${drop}px`);
        state.shifts.set(seat, [0, drop]);
      }
      return changed;
    }
    const pageBox = box(page);
    const header = page
      .closest('.multi-table-page')
      ?.querySelector('.multi-table-page__tab-bar-wrapper');
    const top = header ? box(header).top + box(header).height + 0.5 : pageBox.top + 0.5;
    const bounds = {
      left: pageBox.left + 2,
      top,
      width: pageBox.width - 4,
      height: pageBox.top + pageBox.height - top - 3,
    };
    const fixed = Array.from(
      page.querySelectorAll(
        '.community-area,.bbj-widget,.bbj-mini-plate,.mtp-lobby-btn,.chat-collapsed,.action-panel-wrapper,.pre-action-bar,.action-panel:not(.action-panel--raise),.tournament-dock,.tournament-hud,.hud-bl-row .prev-hand-card,.hud-bl-row .tbc-widget,.hud-bl-row .rabbit-hunt__button,.hud-bl-row .lth--hud'
      )
    )
      .concat(anchorFacts())
      .map(box)
      .filter((r) => r.width > 0 && r.height > 0);
    const heroImage = anchorImage();
    if (heroImage && resolved.get(source(heroImage))) fixed.push(...paintedParts(heroImage));
    fixed.push(...futureCaption(anchorSeat()), ...fixedHeroCards(), ...railCapFacts());
    holdRailCapSeats();
    const seats = spacedSeats();
    const parts = (seat: HTMLElement) => {
      const image = seat.querySelector<HTMLImageElement>('.seat__avatar-img');
      const own = image && resolved.get(source(image));
      return [
        ...(image && own ? paintedParts(image) : []),
        ...futureCaption(seat),
        ...Array.from(
          seat.querySelectorAll(
            ':scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge'
          )
        )
          .map(box)
          .filter((r) => r.width > 0 && r.height > 0),
      ];
    };
    // A late pot-amount paint may grow after the ring was cached. Move only
    // an obstructed compact caption, inside its own unchanged character/plate
    // extent; never turn the whole pot into an avatar-body exclusion.
    const clearPotCaptions = () => {
      const pots = Array.from(page.querySelectorAll('.pot-display,.pot-display__pile'))
        .map(box)
        .filter((p) => p.width > 0 && p.height > 0);
      let movedCaption = false;
      for (const seat of seats) {
        const action = seat.querySelector<HTMLElement>(':scope > .seat__action');
        if (!action?.style.translate || !pots.some((pot) => overlap(box(action), pot, 0))) continue;
        const image = seat.querySelector<HTMLImageElement>('.seat__avatar-img');
        const own = [
          ...(image ? paintedParts(image) : []),
          ...Array.from(seat.querySelectorAll(':scope > .seat__info')).map(box),
        ].filter((p) => p.width > 0 && p.height > 0);
        if (!own.length) continue;
        const left = Math.max(bounds.left, Math.min(...own.map((p) => p.left)));
        const top = Math.max(bounds.top, Math.min(...own.map((p) => p.top)));
        const right = Math.min(
          bounds.left + bounds.width,
          Math.max(...own.map((p) => p.left + p.width))
        );
        const bottom = Math.min(
          bounds.top + bounds.height,
          Math.max(...own.map((p) => p.top + p.height))
        );
        const obstacles = [
          ...fixed,
          ...pots,
          ...Array.from(page.querySelectorAll('.seat__cards--revealed .seat__card')).map(box),
          ...seats
            .filter((other) => other !== seat)
            .flatMap((other) => {
              const art = other.querySelector<HTMLImageElement>('.seat__avatar-img');
              return [
                ...(art ? peerPaint(art) : []),
                ...Array.from(
                  other.querySelectorAll(
                    ':scope > .seat__info,:scope > .seat__action,:scope > .seat__bounty,.seat__position-badge'
                  )
                ).map(box),
              ];
            }),
        ].filter((p) => p.width > 0 && p.height > 0);
        const shift = opponentShiftCandidates(
          [box(action)],
          obstacles,
          { left, top, width: right - left, height: bottom - top },
          0,
          false,
          [],
          0.5
        )[0];
        if (!shift) continue;
        const current = action.style.translate.split(/\s+/).map(parseFloat);
        action.style.translate = `${(current[0] || 0) + shift[0] / ratio}px ${(current[1] || 0) + shift[1] / ratio}px`;
        movedCaption = true;
      }
      return movedCaption;
    };
    if (seats.every((seat) => state.shifts.has(seat))) {
      const facts = clearPotCaptions();
      return reservePeerIdle() || facts;
    }
    // Retry a not-yet-fitted ring from its original captions, so a fallback
    // displacement is never compounded by another metadata/layout event.
    for (const seat of seats)
      seat.querySelector<HTMLElement>(':scope > .seat__action')?.style.removeProperty('translate');
    // Stable top-first input makes equal-cost solutions reproducible.
    const ordered = seats
      .map((seat) => ({ seat, parts: parts(seat) }))
      .filter((item) => item.parts.length > 0)
      .sort((a, b) => a.parts[0].top - b.parts[0].top || a.parts[0].left - b.parts[0].left);
    for (const seat of seats) {
      if (!ordered.some((item) => item.seat === seat)) {
        delete seat.dataset.opponentLane;
        seat.style.setProperty('--sp-opponent-x', '0px');
        seat.style.setProperty('--sp-opponent-y', '0px');
        state.shifts.set(seat, [0, 0]);
      }
    }
    if (!ordered.length) return false;
    const sideGutter = (pageBox.width - box(scaler).width) / 2;
    const describe = () =>
      ordered.map(({ seat }) => ({
        fixedRow: fixedLowerRow(seat),
        maxOutward:
          sideGutter > box(seat).width
            ? (seat.querySelector(':scope > .seat__info')?.getBoundingClientRect().width ?? 0) /
                2 || undefined
            : undefined,
        parts: parts(seat),
        side:
          page.getAttribute('data-seats') === '6' &&
          seat.closest('.seat-wrapper--top,.seat-wrapper--cap')
            ? 0
            : Math.sign(box(seat).left + box(seat).width / 2 - pageBox.left - pageBox.width / 2),
        outwardOnly: !seat.closest('.seat-wrapper--cap,.seat-wrapper--top'),
      }));
    const board = page.querySelector('.community-area');
    const topLaneBottom = board ? box(board).top : top;
    let lowerLane: { top: number; bottom: number } | undefined;
    const incompatibleGeometries = new Set<string>();
    const pruneCompactTournament =
      !isDesktopStage() &&
      page.classList.contains('table-page--tournament') &&
      page.dataset.hero === 'true' &&
      page.dataset.seats === '9' &&
      page.dataset.tdock === 'expanded' &&
      matchMedia('(max-width: 480px) and (orientation: portrait)').matches;
    const solve = (rule: 'own-seat' | 'compact') => {
      let shifts: Array<[number, number]> | null = jointOpponentShifts(
        describe(),
        fixed,
        bounds,
        3,
        false,
        undefined,
        undefined,
        otherChairs(),
        rule,
        incompatibleGeometries
      );
      if (!shifts) {
        // Only the compact ring needs this fallback: the same caption fits
        // above its own plate on the lower bust, retaining all existing sizes.
        for (const { seat } of ordered) {
          const action = seat.querySelector<HTMLElement>(':scope > .seat__action');
          const info = seat.querySelector<HTMLElement>(':scope > .seat__info');
          // Enlarged phone portraits reserve captions above their crowns.
          // The compact raw-width fallback would put them over the inward
          // card fan, and its inline translate survives a failed ring solve.
          const crownCaption =
            matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)')
              .matches && ['6', '9'].includes(page.dataset.seats || '');
          // A crowded showdown still needs its compact allocation, but its
          // caption must clear the revealed row as well as the name plate.
          if (action && info && (!crownCaption || seat.querySelector('.seat__cards--revealed'))) {
            const a = box(action),
              p = box(info);
            const cardTops = crownCaption
              ? Array.from(seat.querySelectorAll('.seat__cards--revealed .seat__card'))
                  .map(box)
                  .filter((card) => card.width > 0 && card.height > 0)
                  .map((card) => card.top)
              : [];
            action.style.translate = `0px ${(Math.min(p.top, ...cardTops) - a.height - 3 - a.top) / ratio}px`;
          }
        }
        shifts = jointOpponentShifts(
          describe(),
          fixed,
          bounds,
          0.5,
          true,
          undefined,
          undefined,
          otherChairs(),
          rule,
          incompatibleGeometries,
          pruneCompactTournament
        );
      }
      if (!shifts) {
        // Last compact fit: plates may meet edge to edge. An edge chair can
        // join the top lane only with its whole pod above the unchanged board.
        shifts = jointOpponentShifts(
          describe(),
          fixed,
          bounds,
          0,
          true,
          topLaneBottom,
          undefined,
          otherChairs(),
          rule,
          incompatibleGeometries,
          pruneCompactTournament
        );
      }
      if (!shifts) {
        // Broad characters can need the clear lane below the board. Preserve
        // three pixels at both ends plus two CSS layout quanta for round-trip
        // positioning. Hero, cards, table and panel sizes remain unchanged.
        lowerLane = lowerLaneLimits(1 / 32) ?? undefined;
        if (lowerLane)
          shifts = jointOpponentShifts(
            describe(),
            fixed,
            bounds,
            3,
            true,
            topLaneBottom,
            lowerLane,
            otherChairs(),
            rule,
            incompatibleGeometries,
            pruneCompactTournament
          );
      }
      return shifts;
    };
    // Every player in his own seat first; the compact rule only for a ring
    // that has no such layout (opponentSeatsCompact), each from the original
    // captions so a failed first search leaves nothing behind.
    let shifts = solve('own-seat');
    if (!shifts) {
      for (const seat of seats)
        seat
          .querySelector<HTMLElement>(':scope > .seat__action')
          ?.style.removeProperty('translate');
      lowerLane = undefined;
      shifts = solve('compact');
    }
    if (!shifts) {
      /* NO LAYOUT KEEPS EVERY PLAYER IN HIS OWN SEAT (Dan 2026-11-05). Every
         chair then sits exactly on its rail. This used to leave the ring
         "not ready", which also held back every bet, button and tag placement
         behind it until the next full re-measure; a table that cannot be
         spaced must still be complete and stable. Recording the rail as this
         ring's answer means the next pass short-circuits instead of
         re-searching, so it cannot oscillate between attempts. */
      shifts = ordered.map((): [number, number] => [0, 0]);
    }
    const descriptions = describe();
    for (let i = 0; i < ordered.length; i++) {
      const seat = ordered[i].seat;
      const item = descriptions[i];
      if (!item.parts.length) {
        delete seat.dataset.opponentLane;
        seat.style.setProperty('--sp-opponent-x', '0px');
        seat.style.setProperty('--sp-opponent-y', '0px');
        state.shifts.set(seat, [0, 0]);
        continue;
      }
      const clamp =
        item.side < 0
          ? Math.max(0, bounds.left - Math.min(...item.parts.map((p) => p.left)))
          : Math.max(
              0,
              Math.max(...item.parts.map((p) => p.left + p.width)) - bounds.left - bounds.width
            );
      const inward = item.outwardOnly && shifts[i][0] * item.side < -clamp - 0.01;
      const high = Math.max(...item.parts.map((p) => p.top + p.height + shifts[i][1]));
      const low = Math.min(...item.parts.map((p) => p.top + shifts[i][1]));
      if (inward && high <= topLaneBottom) seat.dataset.opponentLane = 'cap';
      else if (inward && lowerLane && low >= lowerLane.top && high <= lowerLane.bottom)
        seat.dataset.opponentLane = 'lower';
      else delete seat.dataset.opponentLane;
      const local: [number, number] = [shifts[i][0] / ratio, shifts[i][1] / ratio];
      seat.style.setProperty('--sp-opponent-x', `${local[0]}px`);
      seat.style.setProperty('--sp-opponent-y', `${local[1]}px`);
      state.shifts.set(seat, local);
      changed ||= Math.abs(local[0]) > 0.01 || Math.abs(local[1]) > 0.01;
    }
    const usedLowerLane = ordered.some(({ seat }) => seat.dataset.opponentLane === 'lower');
    const currentLimits = usedLowerLane ? lowerLaneLimits() : null;
    state.lowerLaneKey = currentLimits ? `${currentLimits.top}:${currentLimits.bottom}` : undefined;
    const facts = clearPotCaptions();
    return reservePeerIdle() || facts || changed;
  };
  return {
    prepare,
    space: () => {
      const changed = space();
      return holdChairs() || changed;
    },
    lock: () => {
      const seats = movableSeats();
      if (spacingReady && state.key && seats.every((seat) => state.shifts.has(seat)))
        state.locked = true;
    },
    ready: () => spacingReady && Boolean(state.key),
    // Locked chairs reject every spacing proposal; do not construct those
    // transactions again when only cards, bets or the street changed.
    canMove: () => spacingReady && Boolean(state.key) && !state.locked,
    awaitingMetadata: () =>
      images().some(
        (image) => !image.complete || (image.naturalWidth > 0 && !resolved.has(source(image)))
      ),
    // The original metadata rebase reserves one caption-measurement frame.
    // Marker candidates must use the completed chair geometry, not that
    // temporary normalized-but-unpositioned frame.
    awaitingInitialLayout: () => Boolean(state.key) && !spacingReady,
    // A zero-candidate wager may need its own opponent to leave a little
    // room on the felt. This belongs to the original allocation transaction:
    // no timer, retry event, or independent layout pass is scheduled here.
    tryShiftOwnerForWager,
    captionRaiseBounds,
    tryRaiseCaptionForWager,
    preparePaintedTouch,
    paintedTouches: (image: HTMLImageElement, target: Box, gap = 0, permanent = true): boolean =>
      preparePaintedTouch(image, permanent)(target, gap),
    paintedParts,
    paintedRuns: (image: HTMLImageElement): Box[] => {
      const own = resolved.get(source(image));
      if (!own?.spans?.length) return [];
      const ratio = tableRenderScale(scaler);
      const wrap = image.closest<HTMLElement>('.seat__avatar-wrap');
      const transforms = [
        getComputedStyle(image).transform,
        wrap ? getComputedStyle(wrap).getPropertyValue('--sp-avatar-rest-transform').trim() : '',
      ];
      if (
        !transforms.every((transform) => {
          if (!transform || transform === 'none') return true;
          const matrix = new DOMMatrix(transform);
          return matrix.is2D && Math.abs(matrix.b) < 1e-8 && Math.abs(matrix.c) < 1e-8;
        })
      )
        return [];
      const rect = restingAvatarBox(image, ratio);
      const content = subject(image, { left: 0, top: 0, right: 1, bottom: 1 }, true, rect);
      const origin = idleOrigin(image);
      const spans = origin ? opponentIdleSpans(own.spans, content, origin, ratio) : own.spans;
      return spans
        .map((part) => subject(image, part, true, rect))
        .filter((part) => part.width > 0 && part.height > 0);
    },
    anchorCards: () => anchorFacts().filter((fact) => fact.matches('.seat__card')),
    paintedBox: (image: HTMLImageElement, permanent = false, restBox?: Box) => {
      const own = resolved.get(source(image));
      const ratio = tableRenderScale(scaler);
      return own
        ? subject(
            image,
            own,
            true,
            permanent ? (restBox ?? restingAvatarBox(image, ratio)) : undefined
          )
        : null;
    },
    paintedObstacles: () =>
      images().flatMap((image) => {
        const own = resolved.get(source(image));
        return own ? [subject(image, own, true)] : [];
      }),
    stop: () => {
      active = false;
    },
  };
}
