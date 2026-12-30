import { tableRenderScale } from './avatarCrownBounds';

// Use the same layout boundary as the enlarged mobile chip and bounty styles.
// A narrow desktop window still has the compact desktop rail and card lanes.
export const enlargedPhoneLayout = () =>
  typeof matchMedia === 'function' && matchMedia('(max-width:768px) and (pointer:coarse)').matches;

/** Reserve the whole row, including the turn and river slots before they fill.
 * Work in viewport coordinates until writing a translation to a local layer. */
export function boardClearance(root: Element, scale: number) {
  const row = root.querySelector('.community-area')?.getBoundingClientRect();
  if (!row?.width || !row.height) return;
  const gap = 8 * scale;
  return new DOMRect(row.left - gap, row.top - gap, row.width + 2 * gap, row.height + 2 * gap);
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
  if (!enlargedPhoneLayout()) {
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

/** Keep the badge on its own centreline. The tab bar and previous player's
 * plate take precedence over the crown when the phone is short. */
export function placePhoneBounties(scaler: HTMLElement, page: Element, scale: number) {
  const badges = scaler.querySelectorAll<HTMLElement>('.seat > .seat__bounty');
  if (!badges.length || !enlargedPhoneLayout()) return;
  const header =
    page.closest('.multi-table-page')?.querySelector('.table-tab-bar') ??
    page.querySelector('.table-tab-bar');
  const bounds = page.getBoundingClientRect();
  const ceiling = Math.max(header?.getBoundingClientRect().bottom ?? 0, bounds.top) + 4 * scale;
  const board = boardClearance(scaler, scale);
  const plates = Array.from(scaler.querySelectorAll('.seat__info'), (el) =>
    el.getBoundingClientRect()
  );
  for (const badge of badges) {
    const seat = badge.parentElement!;
    const box = seat.getBoundingClientRect();
    const mid = box.left + box.width / 2;
    const width = badge.offsetWidth * scale;
    // The six-max top chair can have less than one capsule of space
    // between the tab bar and its plate. Trim padding before the digits.
    const cap = seat.closest('.seat-wrapper--cap,.seat-wrapper--top');
    const plateTop = cap && seat.querySelector('.seat__info')?.getBoundingClientRect().top;
    if (plateTop) {
      const available = Math.floor((plateTop - ceiling) / scale) - 1;
      badge.style.setProperty('--sp-bounty-h', Math.max(22, Math.min(29, available)) + 'px');
    } else badge.style.removeProperty('--sp-bounty-h');
    const height = badge.offsetHeight * scale;
    if (!width || !height) continue;
    const rise = parseFloat(seat.style.getPropertyValue('--sp-art-rise')) || 0;
    const action = seat.querySelector(':scope > .seat__action')?.getBoundingClientRect();
    let y = cap ? ceiling : Math.max(ceiling, box.top - rise * scale - height - 3 * scale);
    if (!cap && action && action.top < box.top)
      y = Math.max(ceiling, Math.min(y, action.top - height - 2 * scale));
    for (const plate of plates) {
      if (plate.bottom <= box.top && plate.right > mid - width / 2 && plate.left < mid + width / 2)
        y = Math.max(y, plate.bottom + 3 * scale);
    }
    let room = Math.min(mid - bounds.left, bounds.right - mid) - 2 * scale;
    if (board && y < board.bottom && y + height > board.top) {
      const side = Math.max(board.left - mid, mid - board.right);
      if (side > 0) room = Math.min(room, side);
      else y = board.bottom;
    }
    badge.style.setProperty('--sp-bounty-top', (y - box.top) / scale + 'px');
    badge.style.setProperty(
      '--sp-bounty-fit',
      String(Math.max(0, Math.min(1, (room * 2) / width)))
    );
  }
}
