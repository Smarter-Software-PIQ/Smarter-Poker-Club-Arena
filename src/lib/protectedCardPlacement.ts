export interface CardBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Nearest clear position, preserving the row size and the association with its seat. */
export function placeProtectedCardRow(
  row: CardBox,
  protectedBoxes: CardBox[],
  bounds: CardBox,
  gap = 4,
  accept: (box: CardBox) => boolean = () => true
) {
  const { left: rowLeft, top: rowTop, width, height } = row;
  const minX = bounds.left,
    minY = bounds.top,
    maxX = bounds.left + bounds.width,
    maxY = bounds.top + bounds.height;
  // Plain numbers, read once: these are usually DOMRects, whose every field is a
  // call, and a shown hand asked a hundred of them thousands of times (2027-01-02).
  const boxes = protectedBoxes.map((box) => ({
    left: box.left,
    top: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
  }));
  /** What stands in the way of a row at this left edge, or null off the page. */
  const inColumn = (left: number) =>
    left >= minX && left + width <= maxX
      ? boxes.filter((box) => left < box.right + gap && left + width + gap > box.left)
      : null;
  const fits = (left: number, top: number, column: typeof boxes) =>
    top >= minY &&
    top + height <= maxY &&
    column.every((box) => !(top < box.bottom + gap && top + height + gap > box.top));

  const home = inColumn(rowLeft);
  if (home && fits(rowLeft, rowTop, home) && accept(row)) return row;
  const xs = new Set([rowLeft, bounds.left, maxX - width]);
  const ys = new Set([rowTop, bounds.top, maxY - height]);
  for (const box of boxes) {
    xs.add(box.left - width - gap).add(box.right + gap);
    ys.add(box.top - height - gap).add(box.bottom + gap);
  }
  let best: CardBox | null = null;
  let distance = Infinity;
  for (const left of xs) {
    const column = inColumn(left);
    if (!column) continue;
    for (const top of ys) {
      const nextDistance = Math.hypot(left - rowLeft, top - rowTop);
      if (nextDistance >= distance || !fits(left, top, column)) continue;
      const candidate = { ...row, left, top };
      if (accept(candidate)) {
        best = candidate;
        distance = nextDistance;
      }
    }
  }
  return best;
}

export function placeHiddenFans(
  scaler: HTMLElement,
  page: Element,
  pageBox: DOMRect,
  scale: number
) {
  // Closed hands follow the shoulder. On short rings, dense 9/10-max top caps,
  // or constrained desktop viewports a neighbouring plate, avatar, Post-It note,
  // HUD box, wager stack, dealer button, or the board can reach that shoulder
  // after the chairs are locked.
  const sharedDisplays = Array.from(
    page.querySelectorAll(
      '.community-area,.table-brand,.pot-display,.seat__info,.seat__strength,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,.hud-box,.seat__bet-chips,.seat__allin-puck,.seat__wager-group,.dealer-button,.seat__cards--revealed .seat__card,.seat__cards--hero .seat__card,.action-panel,.spectator-footer-bar'
    )
  )
    .map((node) => node.getBoundingClientRect())
    .filter((r) => r.width && r.height);
  const seatAvatars = Array.from(scaler.querySelectorAll('.seat__avatar, .seat__avatar-img'))
    .map((node) => ({
      seat: node.closest('.seat'),
      rect: node.getBoundingClientRect(),
    }))
    .filter((entry) => entry.rect.width && entry.rect.height);
  const placedFans: DOMRect[] = [];
  for (const row of scaler.querySelectorAll<HTMLElement>(
    '.seat__cards--opponent:not(.seat__cards--revealed)'
  )) {
    const cards = Array.from(row.querySelectorAll('.seat__card'))
      .map((card) => card.getBoundingClientRect())
      .filter((r) => r.width && r.height);
    if (!cards.length) continue;
    const ownSeat = row.closest('.seat');
    const neighborAvatars = seatAvatars
      .filter((entry) => entry.seat && entry.seat !== ownSeat)
      .map((entry) => entry.rect);
    const obstacles: CardBox[] = [...sharedDisplays, ...neighborAvatars, ...placedFans];
    const dx = (parseFloat(row.style.getPropertyValue('--sp-fan-clear-x')) || 0) * scale;
    const dy = (parseFloat(row.style.getPropertyValue('--sp-fan-clear-y')) || 0) * scale;
    const left = Math.min(...cards.map((c) => c.left)) - dx;
    const top = Math.min(...cards.map((c) => c.top)) - dy;
    const fan = {
      left,
      top,
      width: Math.max(...cards.map((c) => c.right)) - dx - left,
      height: Math.max(...cards.map((c) => c.bottom)) - dy - top,
    };
    // Keep the complete fan on its own shoulder. Cards keep their size,
    // splay and animations. Subsequent markers avoid its actual position.
    const reach = fan.height;
    const minX = Math.max(pageBox.left, left - reach),
      minY = Math.max(pageBox.top, top - reach);
    const bounds = {
      left: minX,
      top: minY,
      width: Math.min(pageBox.right, left + fan.width + reach) - minX,
      height: Math.min(pageBox.bottom, top + fan.height + reach) - minY,
    };
    // Hardening (2026-12-13): if the seat carries `.seat--cards-left` or
    // `.seat--cards-right`, NEVER allow a candidate shift to push the closed
    // fan inboard toward the table felt (rightward for left seats, leftward
    // for right seats).
    const stayOutboard = (candidate: CardBox): boolean => {
      if (ownSeat?.classList.contains('seat--cards-left')) return candidate.left <= fan.left;
      if (ownSeat?.classList.contains('seat--cards-right')) return candidate.left >= fan.left;
      return true;
    };
    const placed = placeProtectedCardRow(fan, obstacles, bounds, 0.5, stayOutboard) ?? fan;
    for (const [property, offset] of [
      ['--sp-fan-clear-x', placed.left - left],
      ['--sp-fan-clear-y', placed.top - top],
    ] as const) {
      const value = offset ? `${offset / scale}px` : '';
      if (row.style.getPropertyValue(property) !== value) row.style.setProperty(property, value);
    }
    placedFans.push(new DOMRect(placed.left, placed.top, placed.width, placed.height));
  }
}
