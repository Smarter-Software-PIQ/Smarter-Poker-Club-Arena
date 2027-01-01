import { tableRenderScale } from './avatarCrownBounds';

// Use the same layout boundary as the enlarged mobile chip and bounty styles.
// A narrow desktop window still has the compact desktop rail and card lanes.
export const enlargedPhoneLayout = () =>
  typeof matchMedia === 'function' && matchMedia('(max-width:768px) and (pointer:coarse)').matches;

/** Reserve the whole row, including the turn and river slots before they fill.
 * Work in viewport coordinates until writing a translation to a local layer. */
export function boardClearance(root: Element, scale: number) {
  const area = root.querySelector('.community-area');
  const row = area?.getBoundingClientRect();
  if (!row?.width || !row.height) return;
  const gap = 8 * scale;
  // The short heads-up grid already budgets its in-flow rank beside the pot.
  const label = area?.querySelector('.community-cards__rank');
  const rank =
    label && getComputedStyle(label).position === 'absolute' ? label.getBoundingClientRect() : null;
  const top = rank?.height ? Math.min(row.top, rank.top) : row.top;
  return new DOMRect(row.left - gap, top - gap, row.width + 2 * gap, row.bottom - top + 2 * gap);
}

/** Showdown headers wrap as each run finishes. Use only the free
 * space below the top chair to lift the pot, then fit the entire award
 * stack below the lowest chip and above the bottom player. */
export function fitWinningBoards(scaler: HTMLElement) {
  const board = scaler.querySelector<HTMLElement>('.community-area');
  if (
    !board?.querySelector(
      '.community-area__run-winner,.community-cards__rank,.community-cards__result'
    )
  )
    return null;
  board.style.removeProperty('scale');
  board.style.removeProperty('translate');
  const pot = scaler.querySelector<HTMLElement>('.pot-area');
  pot?.style.removeProperty('translate');
  const stack = board.getBoundingClientRect();
  const felt = board.parentElement!.getBoundingClientRect();
  if (!stack.height || !felt.height) return null;
  const scale = tableRenderScale(scaler);
  let potTop = Infinity;
  let potBottom = -Infinity;
  for (const part of pot?.querySelectorAll(
    '.pot-display,.pot-display__pile,.pot-display__pile-chip,.pot-display__total,.pot-display__side-pot'
  ) ?? []) {
    const box = part.getBoundingClientRect();
    if (box.width && box.height) {
      potTop = Math.min(potTop, box.top);
      potBottom = Math.max(potBottom, box.bottom);
    }
  }
  let top = felt.top;
  let bottom = felt.bottom;
  const mid = felt.top + felt.height / 2;
  for (const part of scaler.querySelectorAll(
    '.seat__info,.seat__card,.seat__avatar-img,.hud-box'
  )) {
    const box = part.getBoundingClientRect();
    if (!box.width || !box.height || box.left >= stack.right || box.right <= stack.left) continue;
    if (box.bottom <= mid) top = Math.max(top, box.bottom + 3 * scale);
    if (box.top >= mid && box.top > top) bottom = Math.min(bottom, box.top - 3 * scale);
  }
  if (pot && Number.isFinite(potTop)) {
    const floor = potBottom + 8 * scale;
    const lift = Math.max(0, Math.min(potTop - top, floor - stack.top));
    if (lift) pot.style.translate = `0px ${-lift / scale}px`;
    top = Math.max(top, floor - lift);
  }
  if (bottom <= top) bottom = felt.bottom;
  if (bottom > top && (stack.top < top || stack.bottom > bottom)) {
    const ratio = Math.min(1, (bottom - top) / stack.height);
    if (ratio < 1) board.style.scale = String(ratio);
    const drawn = board.getBoundingClientRect();
    const y = Math.max(top, Math.min(drawn.top, bottom - drawn.height));
    const dx = stack.left + stack.width / 2 - drawn.left - drawn.width / 2;
    board.style.translate = `${dx / scale}px ${(y - drawn.top) / scale}px`;
  }
  return board;
}

/** A pile hangs below the pot, outside its flex box. Position the entire
 * column before seating bets and computing their collection destinations. */
export function clearPotFromBoard(scaler: HTMLElement) {
  const pot = scaler.querySelector<HTMLElement>('.pot-area');
  if (!pot) return;
  if (!enlargedPhoneLayout() && !scaler.querySelector('.community-cards__rank')) {
    pot.style.removeProperty('translate');
    return;
  }
  const scale = tableRenderScale(scaler);
  const board = boardClearance(scaler, scale);
  let lift = 0;
  if (board) {
    // A zero collected pot has no pile element yet. Reserve its footprint
    // from the same chip diameter before landing any all-in markers. Include
    // the 5px gap and the maximum 12% vertical scatter in PotDisplay.
    const chip = scaler.querySelector<HTMLElement>('.pot-display__pile-chip,.cp-chip');
    const pile = chip ? 5 + Math.ceil(chip.offsetHeight * 1.12) : 0;
    const prior = parseFloat(pot.style.translate.split(' ')[1]) || 0;
    for (const part of pot.querySelectorAll(
      '.pot-display,.pot-display__pile,.pot-display__total,.pot-display__side-pot'
    )) {
      const box = part.getBoundingClientRect();
      const reserve = part.matches('.pot-display') ? pile : 0;
      if (box.width && box.height)
        lift = Math.max(lift, Math.ceil((box.bottom - board.top) / scale - prior + reserve));
    }
  }
  const next = lift ? '0px -' + lift + 'px' : '';
  if (pot.style.translate !== next) pot.style.translate = next;
}

/** Moving chips can cross the board even when both endpoints are clear.
 * Exclude its padded rectangle from the animation layer for the whole flight. */
export function protectBoardDuringFlight(layer: HTMLElement, board: DOMRect | undefined) {
  const rect = layer.getBoundingClientRect();
  if (!board || !rect.width || !rect.height) {
    layer.style.removeProperty('clip-path');
    return;
  }
  const x = (n: number) => ((n - rect.left) * 100) / rect.width + '%';
  const y = (n: number) => ((n - rect.top) * 100) / rect.height + '%';
  const l = x(board.left),
    r = x(board.right),
    t = y(board.top),
    b = y(board.bottom);
  layer.style.clipPath = `polygon(evenodd, -5000px -5000px, 5000px -5000px, 5000px 5000px, -5000px 5000px, -5000px -5000px, ${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b}, ${l} ${t})`;
}

/* The plate owns the bounty. A move, resize or seat change must not
 * send the amount up to the previous player's crown. */
export function placePhoneBounties(scaler: HTMLElement, page: Element, scale: number) {
  const badges = scaler.querySelectorAll<HTMLElement>('.seat > .seat__bounty');
  if (!badges.length || scale <= 0) return;
  const bounds = page.getBoundingClientRect();
  const board = boardClearance(scaler, scale);
  const ceiling =
    page.closest('.multi-table-page')?.querySelector('.table-tab-bar')?.getBoundingClientRect()
      .bottom ?? bounds.top;
  for (const badge of badges) {
    const seat = badge.parentElement!;
    const plate = seat.querySelector<HTMLElement>(':scope > .seat__info');
    if (!plate || !badge.offsetWidth || scale <= 0) continue;
    // Measure the full amount once the frame is available. The transform
    // below fits the complete value to that frame without clipping digits.
    badge.style.setProperty('--bounty-max', 'none');
    const frame = plate.getBoundingClientRect();
    const box = seat.getBoundingClientRect();
    const mid = frame.left + frame.width / 2;
    let room = Math.min(frame.width / 2, mid - bounds.left, bounds.right - mid);
    const height = badge.offsetHeight;
    if (board && frame.top > board.top && frame.top - (height + 1) * scale < board.bottom) {
      const side = Math.max(board.left - mid, mid - board.right);
      if (side > 0) room = Math.min(room, side);
    }
    const center = (mid - box.left) / scale;
    const edge = (frame.top - box.top) / scale - height - 1.5;
    const fan = seat.querySelector<HTMLElement>(
      ':scope > .seat__cards--opponent:not(.seat__cards--revealed)'
    );
    // Reserve a shoulder for the backs without moving the centre of the pill.
    let leftRoom = (mid - bounds.left) / scale;
    let rightRoom = (bounds.right - mid) / scale;
    if (board && frame.top > board.top && frame.top - (height + 4) * scale < board.bottom) {
      if (mid < board.left) rightRoom = Math.min(rightRoom, (board.left - mid) / scale);
      if (mid > board.right) leftRoom = Math.min(leftRoom, (mid - board.right) / scale);
    }
    let width = Math.max(0, Math.min(badge.offsetWidth, (2 * room) / scale - 4));
    if (fan && fan.offsetWidth) {
      // Always the outer side: backs are never moved onto the felt for room.
      const right = !seat.classList.contains('seat--cards-left');
      const available = right ? rightRoom : leftRoom;
      const card = fan.querySelector<HTMLElement>('.seat__card')?.offsetWidth || 0;
      const gaps = fan.querySelectorAll('.seat__card').length - 1;
      const step = parseFloat(getComputedStyle(fan).getPropertyValue('--vh-step-f')) || 0.3;
      // The untouched width, never this pass's own last answer.
      let fanWidth = card ? card * (1 + gaps * step) : fan.offsetWidth;
      let pad = 4 + fan.offsetHeight * 0.32;
      width = Math.min(width, Math.max(width * 0.8, 2 * (available - fanWidth - 2 * pad)));
      const space = available - width / 2 - 4;
      // Short of room, the backs stand up and tuck together before they narrow.
      const tight = gaps > 0 && fanWidth + 2 * pad > space;
      if (tight) {
        pad = 1;
        const tuck = Math.min(step, Math.max(0.1, (space - 2 * pad - card) / (gaps * card)));
        fanWidth = card * (1 + gaps * tuck);
        fan.style.setProperty('--bounty-tuck', String(tuck));
      }
      fan.toggleAttribute('data-bounty-tight', tight);
      const fit = Math.min(1, Math.max(0.1, space / (fanWidth + 2 * pad)));
      const offset = width / 2 + 2 + pad * fit;
      if (right) fan.style.setProperty('--bounty-fan-left', center + offset + 'px');
      else fan.style.setProperty('--bounty-fan-right', box.width / scale - center + offset + 'px');
      fan.style.setProperty('--bounty-fan-y', edge + height / 2 + 'px');
      fan.style.setProperty('--bounty-fan-fit', String(fit));
    }
    badge.style.setProperty('--sp-bounty-center', center + 'px');
    badge.style.setProperty('--sp-bounty-top', edge + 'px');
    badge.style.setProperty('--sp-bounty-fit', String(width / badge.offsetWidth));
    seat.style.setProperty('--bounty-edge', edge + 'px');
    seat.style.setProperty(
      '--bounty-room',
      Math.max(1, (box.top - ceiling) / scale + edge - 6) + 'px'
    );
    seat.style.setProperty('--sp-bounty-space', height + 2 + 'px');
  }
}
