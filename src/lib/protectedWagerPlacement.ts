import type { CardBox } from './protectedCardPlacement';

/** Native classic-green artwork has straight sides and elliptical caps. */
export function insideClassicGreen(box: CardBox, canvas: CardBox, air: number): boolean {
  const x0 = ((box.left - canvas.left - air) * 605) / canvas.width;
  const x1 = ((box.left + box.width - canvas.left + air) * 605) / canvas.width;
  const y0 = ((box.top - canvas.top - air) * 1000) / canvas.height;
  const y1 = ((box.top + box.height - canvas.top + air) * 1000) / canvas.height;
  const dx = Math.max(302.5 - x0, x1 - 302.5) / 199;
  const dy = Math.max(275 - y0, y1 - 725, 0) / 184;
  return dx * dx + dy * dy <= 1;
}

/** Nearest inward rest position before the decoded portrait/card pass takes
 * ownership. Keep the whole actual stack and its amount inside the rail. */
export function firstWagerOnFelt(
  box: CardBox,
  canvas: CardBox,
  felt: CardBox,
  air: number,
  gold: boolean,
  board?: CardBox
) {
  const radius = felt.width / 2,
    cx = felt.left + radius,
    cy = felt.top + felt.height / 2;
  const clear = (candidate: CardBox) => {
    const x = Math.max(cx - candidate.left, candidate.left + candidate.width - cx);
    const y = Math.max(
      felt.top + radius - candidate.top,
      candidate.top + candidate.height - (felt.top + felt.height - radius),
      0
    );
    return (
      Math.hypot(x, y) <= radius - air &&
      (!gold || insideClassicGreen(candidate, canvas, air)) &&
      (!board || !wagerBoxesOverlap(candidate, board))
    );
  };
  if (clear(box)) return box;
  // Fixed-height and fixed-width paths protect side and cap ownership. A
  // diagonal path also covers rounded corners. Slide above/below the board
  // if a side chair's direct path would run onto community cards.
  const middle = { left: cx - box.width / 2, top: cy - box.height / 2 };
  const targets = [{ ...middle, top: box.top }, { ...middle, left: box.left }, middle];
  if (board)
    for (const top of [board.top - box.height - 3, board.top + board.height + 3])
      targets.push({ ...middle, top });
  let best = box,
    distance = Infinity;
  for (const target of targets) {
    const dx = target.left - box.left,
      dy = target.top - box.top,
      length = Math.hypot(dx, dy);
    if (!length) continue;
    const steps = Math.ceil(length / 2);
    for (let i = 1; i <= steps && (length * i) / steps < distance; i++) {
      const candidate = {
        width: box.width,
        height: box.height,
        left: box.left + (dx * i) / steps,
        top: box.top + (dy * i) / steps,
      };
      if (clear(candidate)) {
        best = candidate;
        distance = (length * i) / steps;
        break;
      }
    }
  }
  return best;
}

type MarkerCentre = { x: number; y: number };
/** On the upper arc, choose the clear slot with the largest separation from
 * the next player's portrait. A coarse oval grid can skip the entire lane. */
export function capWagerSlot(
  box: CardBox,
  canvas: CardBox,
  felt: CardBox,
  owner: MarkerCentre,
  rivals: MarkerCentre[],
  blockers: CardBox[],
  scale: number,
  gold: boolean
) {
  const r = felt.width / 2,
    cx = felt.left + r,
    margin = 8 * scale;
  const score = (b: CardBox) => {
    const x = b.left + b.width / 2,
      y = b.top + b.height / 2;
    const halfLane = Math.abs(x - cx) + b.width / 2;
    if (
      Math.hypot(
        halfLane,
        Math.max(0, felt.top + r - b.top, b.top + b.height - (felt.top + felt.height) + r)
      ) >
        r - margin ||
      (gold && !insideClassicGreen(b, canvas, margin)) ||
      blockers.some((q) => wagerBoxesOverlap(b, q))
    )
      return -Infinity;
    return (
      Math.min(...rivals.map((p) => Math.hypot(x - p.x, y - p.y))) -
      Math.hypot(x - owner.x, y - owner.y)
    );
  };
  if (score(box) >= 2 * scale) return box;
  let best: CardBox | undefined,
    bestScore = scale;
  for (let x = felt.left + r / 2; x <= felt.left + felt.width - r / 2; x += scale) {
    const dx = Math.abs(x - cx) + box.width / 2;
    const edge = felt.top + r - Math.sqrt(Math.max(0, (r - margin) ** 2 - dx ** 2));
    for (let dy = 0; dy <= 16 * scale; dy += scale) {
      const candidate = {
        left: x - box.width / 2,
        top: edge + dy,
        width: box.width,
        height: box.height,
      };
      const quality = score(candidate);
      if (quality > bestScore) {
        best = candidate;
        bestScore = quality;
      }
    }
  }
  return best;
}

export function wagerBoxesOverlap(a: CardBox, b: CardBox): boolean {
  return (
    a.left < b.left + b.width + 2 &&
    a.left + a.width > b.left - 2 &&
    a.top < b.top + b.height + 2 &&
    a.top + a.height > b.top - 2
  );
}

/** A landed tower can grow upward when chips are added, and the board can
 * expand on a runout. Both the saved slot and its alternatives must leave
 * clearance around the current community cards. */
export function clearsWagerBoard(candidate: CardBox, board: CardBox | undefined): boolean {
  return !board || !wagerBoxesOverlap(candidate, board);
}

/** Finite minimum-remaining-options assignment; a greedy first slot may be
 * another player's only clear rail slot. Candidates already exclude chrome.
 */
export function assignProtectedWagers(
  options: ReadonlyArray<ReadonlyArray<CardBox>>
): CardBox[] | null {
  const result: Array<CardBox | undefined> = options.map(() => undefined);
  let budget = 2000;
  const visit = (remaining: number): boolean => {
    if (!remaining) return true;
    if (--budget < 0) return false;
    let index = -1;
    let available: ReadonlyArray<CardBox> = [];
    for (let i = 0; i < options.length; i++) {
      if (result[i]) continue;
      const candidates = options[i].filter((candidate) =>
        result.every((placed) => !placed || !wagerBoxesOverlap(candidate, placed))
      );
      if (!candidates.length) return false;
      if (index < 0 || candidates.length < available.length) {
        index = i;
        available = candidates;
      }
    }
    for (const candidate of available) {
      result[index] = candidate;
      if (visit(remaining - 1)) return true;
    }
    result[index] = undefined;
    return false;
  };
  return visit(options.length) ? (result as CardBox[]) : null;
}

/**
 * The joint answer on a squeezed felt, where the search above runs out of
 * budget while a solution exists: tankoutlaw's puck, his chips and the next
 * chair's bet fit side by side only one way. It takes each wager's spots that
 * get in the others' way LEAST first, which reaches a packing in a handful of
 * steps, then lets every wager slide back to its nearest spot the packing
 * still allows. Wagers that can never touch are solved apart, so one crowded
 * corner cannot spend the whole table's budget. Each list is nearest first.
 */
export function packProtectedWagers(
  options: ReadonlyArray<ReadonlyArray<CardBox>>
): CardBox[] | null {
  if (options.some((list) => !list.length)) return null;
  const reach = options.map((list) => {
    const left = Math.min(...list.map((b) => b.left));
    const top = Math.min(...list.map((b) => b.top));
    return {
      left,
      top,
      width: Math.max(...list.map((b) => b.left + b.width)) - left,
      height: Math.max(...list.map((b) => b.top + b.height)) - top,
    };
  });
  const result: CardBox[] = new Array(options.length);
  const waiting = new Set(options.keys());
  while (waiting.size) {
    const group = [waiting.values().next().value as number];
    waiting.delete(group[0]);
    for (let i = 0; i < group.length; i++)
      for (const other of [...waiting])
        if (wagerBoxesOverlap(reach[group[i]], reach[other])) {
          group.push(other);
          waiting.delete(other);
        }
    const chosen = packGroup(group.map((index) => options[index]));
    if (!chosen) return null;
    group.forEach((index, i) => (result[index] = chosen[i]));
  }
  return result;
}

function packGroup(lists: ReadonlyArray<ReadonlyArray<CardBox>>): CardBox[] | null {
  if (lists.length === 1) return [lists[0][0]];
  // How much of the others' room each spot takes, sampled evenly.
  const samples = lists.map((list) => {
    const stride = Math.max(1, Math.ceil(list.length / 60));
    return list.filter((_, i) => i % stride === 0);
  });
  const ordered = lists.map((list, i) =>
    list
      .map((box) => ({
        box,
        blocks: samples.reduce(
          (sum, sample, j) =>
            j === i
              ? sum
              : sum +
                sample.reduce((n, other) => n + Number(wagerBoxesOverlap(box, other)), 0) /
                  sample.length,
          0
        ),
      }))
      .sort((a, b) => a.blocks - b.blocks)
      .map(({ box }) => box)
  );
  const placed: Array<CardBox | undefined> = lists.map(() => undefined);
  let budget = 600;
  const visit = (pools: CardBox[][], left: number): boolean => {
    if (!left) return true;
    if (--budget < 0) return false;
    let next = -1;
    for (let i = 0; i < pools.length; i++) {
      if (placed[i]) continue;
      if (!pools[i].length) return false;
      if (next < 0 || pools[i].length < pools[next].length) next = i;
    }
    for (const box of pools[next]) {
      placed[next] = box;
      const rest = pools.map((pool, i) =>
        placed[i] ? pool : pool.filter((other) => !wagerBoxesOverlap(box, other))
      );
      if (rest.every((pool, i) => placed[i] || pool.length) && visit(rest, left - 1)) return true;
      if (budget < 0) break;
    }
    placed[next] = undefined;
    return false;
  };
  if (!visit(ordered, lists.length)) return null;
  const packed = placed as CardBox[];
  for (let pass = 0; pass < 3; pass++)
    lists.forEach((list, i) => {
      packed[i] =
        list.find((box) => packed.every((other, j) => j === i || !wagerBoxesOverlap(box, other))) ??
        packed[i];
    });
  return packed;
}

function leastCovering(
  candidates: ReadonlyArray<CardBox>,
  placed: ReadonlyArray<CardBox | undefined>
): CardBox | undefined {
  let best: CardBox | undefined;
  let least = Infinity;
  for (const box of candidates) {
    let covered = 0;
    for (const other of placed)
      if (other)
        covered +=
          Math.max(
            0,
            Math.min(box.left + box.width, other.left + other.width) -
              Math.max(box.left, other.left)
          ) *
          Math.max(
            0,
            Math.min(box.top + box.height, other.top + other.height) - Math.max(box.top, other.top)
          );
    if (covered < least) {
      least = covered;
      best = box;
    }
  }
  return best;
}

/** Fallback when no joint assignment exists: most-constrained wager first,
 * each taking its best candidate clear of the wagers already placed. When none
 * is clear of them, it takes the one that covers least of them: each candidate
 * still clears every player, the board and the pot, and an ALL IN puck that
 * touches a chip is readable where one lying on the amount is not. A wager
 * with no candidate at all is left where it is (undefined). */
export function greedyProtectedWagers(
  options: ReadonlyArray<ReadonlyArray<CardBox>>
): Array<CardBox | undefined> {
  const result: Array<CardBox | undefined> = options.map(() => undefined);
  const order = options.map((_, i) => i).sort((a, b) => options[a].length - options[b].length);
  for (const index of order) {
    result[index] =
      options[index].find((candidate) =>
        result.every((placed) => !placed || !wagerBoxesOverlap(candidate, placed))
      ) ?? leastCovering(options[index], result);
  }
  return result;
}

/**
 * THE POST-IT IS NEVER UNDER A WAGER (2026-12-03).
 *
 * On a portrait phone the wager solver treats the seat's post-it
 * (`.seat__note-marker`) as one more box to keep clear. Everywhere else a
 * wager rests where the seat geometry puts it, and no solver runs: on a
 * desktop full ring the mid-side chairs' rest point is the inboard shoulder,
 * which is where the post-it stands, so an all-in puck covered it.
 *
 * This is the smallest correction for that layout: how far to slide a wager,
 * along one axis, so its box clears the post-it by `air`. It answers 0, 0
 * for a wager that already clears it (so a seat with no post-it, or a wager
 * that is nowhere near one, rests exactly where it did). Of the four straight
 * moves it takes the shortest whose box touches none of `blockers` (the
 * plates, tags, badges, board, pot and other wagers); when every move touches
 * one, the shortest move, because the post-it comes first.
 */
export function slideClearOfNoteMarker(
  wager: CardBox,
  marker: CardBox,
  blockers: readonly CardBox[],
  air = 3
): { dx: number; dy: number } {
  const touches = (a: CardBox, b: CardBox, gap: number) =>
    a.left < b.left + b.width + gap &&
    a.left + a.width > b.left - gap &&
    a.top < b.top + b.height + gap &&
    a.top + a.height > b.top - gap;
  // `air - 0.5`: a wager resting exactly `air` away is clear, not a move.
  if (!touches(wager, marker, air - 0.5)) return { dx: 0, dy: 0 };
  const moves = [
    { dx: marker.left + marker.width + air - wager.left, dy: 0 },
    { dx: marker.left - air - (wager.left + wager.width), dy: 0 },
    { dx: 0, dy: marker.top + marker.height + air - wager.top },
    { dx: 0, dy: marker.top - air - (wager.top + wager.height) },
  ].sort((a, b) => Math.abs(a.dx) + Math.abs(a.dy) - (Math.abs(b.dx) + Math.abs(b.dy)));
  const clear = moves.find((move) => {
    const moved = { ...wager, left: wager.left + move.dx, top: wager.top + move.dy };
    return !blockers.some((blocker) => touches(moved, blocker, 0));
  });
  return clear ?? moves[0];
}

/** Project a wide wager onto nearby obstacle edges. A straight slide can
 * reach the wrong side of a chair when a button blocks the inward move.
 * Include diagonal contacts and keep the wager centre inside the canvas. */
export function clearWagerPosition(
  rest: CardBox,
  plates: CardBox[],
  obstacles: CardBox[],
  canvas: CardBox,
  air: number,
  owner?: CardBox,
  chairs: CardBox[] = []
) {
  const touches = (a: CardBox, b: CardBox) =>
    a.left < b.left + b.width + air / 2 &&
    a.left + a.width > b.left - air / 2 &&
    a.top < b.top + b.height + air / 2 &&
    a.top + a.height > b.top - air / 2;
  if (!plates.some((p) => touches(rest, p))) return rest;
  const xs = new Set([rest.left]),
    ys = new Set([rest.top]);
  for (const b of [...plates, ...obstacles]) {
    xs.add(b.left - rest.width - air).add(b.left + b.width + air);
    ys.add(b.top - rest.height - air).add(b.top + b.height + air);
  }
  let best = rest,
    cost = Infinity;
  for (const left of xs) {
    const x = left + rest.width / 2;
    if (x < canvas.left || x > canvas.left + canvas.width) continue;
    for (const top of ys) {
      if (top < canvas.top || top + rest.height > canvas.top + canvas.height) continue;
      const distance = Math.hypot(left - rest.left, top - rest.top);
      if (distance >= cost) continue;
      const candidate = { width: rest.width, height: rest.height, left, top };
      if (plates.some((p) => touches(candidate, p))) continue;
      const chairDistance = (chair: CardBox) =>
        Math.hypot(
          x - chair.left - chair.width / 2,
          top + rest.height / 2 - chair.top - chair.height / 2
        );
      if (owner && chairs.some((chair) => chairDistance(chair) < chairDistance(owner))) continue;
      const score = distance + (obstacles.some((b) => touches(candidate, b)) ? rest.height : 0);
      if (score < cost) {
        best = candidate;
        cost = score;
      }
    }
  }
  return best;
}
