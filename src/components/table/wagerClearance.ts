import type { CardBox } from '../../lib/protectedCardPlacement';
import { tableRenderScale } from './avatarCrownBounds';
import { clearWagerPosition } from '../../lib/protectedWagerPlacement';

const names = ['--bet-offset-x', '--bet-offset-y', '--collect-dx', '--collect-dy'];
const displaced = new WeakSet<HTMLElement>();
function release(wager: HTMLElement) {
  if (displaced.delete(wager)) names.forEach((name) => wager.style.removeProperty(name));
}

export function resetSeatWagers(scaler: HTMLElement) {
  for (const group of scaler.querySelectorAll<HTMLElement>('.seat__wager-group')) {
    release(group);
    group
      .querySelector<HTMLElement>('[data-wager-kind="all-in"]')
      ?.style.removeProperty('transform');
  }
}

/** Wide tables assemble an all-in puck and contribution side by side.
 * Clear the assembly as one rectangle, including the formatted amount.
 * Measure from the inherited geometry each time, including after a raise. */
export function clearSeatWagers(scaler: HTMLElement) {
  // The persistent group changes from absolute to display:contents when
  // the puck goes away. Never let a later contribution inherit its slide.
  for (const group of scaler.querySelectorAll<HTMLElement>('.seat__wager-group')) {
    if (displaced.has(group) && getComputedStyle(group).display === 'contents') release(group);
  }
  const placed = new Set<HTMLElement>();
  const markers: HTMLElement[] = [];
  for (const bet of scaler.querySelectorAll<HTMLElement>('.seat__bet-chips')) {
    const group = bet.closest<HTMLElement>('.seat__wager-group');
    if (!group || getComputedStyle(group).display === 'contents') {
      placed.add(bet);
    } else {
      placed.add(group);
      if (bet.dataset.wagerKind === 'all-in') {
        bet.style.removeProperty('transform');
        markers.push(bet);
      }
    }
  }
  if (!placed.size) return;
  const scale = tableRenderScale(scaler);
  const boxes = (selector: string) =>
    Array.from(scaler.querySelectorAll(selector), (element) =>
      element.getBoundingClientRect()
    ).filter((box) => box.width && box.height);
  const canvas = scaler.getBoundingClientRect();
  const chairs = Array.from(scaler.querySelectorAll('.seat-wrapper'), (element) => ({
    element,
    box: element.getBoundingClientRect(),
  }));
  const plates = boxes(
    '.seat__info,.hud-box,.seat__note-marker,.seat__action,.community-area,.pot-display'
  );
  const details = boxes('.seat__position-badge,.seat__cards .seat__card,.pot-display__pile');
  const blockers = boxes('.seat__bounty,.dealer-button,.seat__avatar-wrap');
  const positions = new Map<HTMLElement, CardBox>(
    Array.from(placed, (w) => [w, w.getBoundingClientRect()] as const)
  );
  const settled: CardBox[] = [];
  for (const wager of placed) {
    const live = positions.get(wager)!;
    if (!live.width || !live.height) continue;
    const inherited = getComputedStyle(wager.parentElement ?? wager);
    const base = names.map((name) => parseFloat(inherited.getPropertyValue(name)) || 0);
    const own = getComputedStyle(wager);
    const rest = {
      width: live.width,
      height: live.height,
      left: live.left - ((parseFloat(own.getPropertyValue(names[0])) || 0) - base[0]) * scale,
      top: live.top - ((parseFloat(own.getPropertyValue(names[1])) || 0) - base[1]) * scale,
    };
    const peers = Array.from(positions.values()).filter((other) => other !== live);
    const owner = chairs.find((c) => c.element.contains(wager));
    let target = clearWagerPosition(
      rest,
      [...plates, ...details, ...settled],
      [...blockers, ...peers],
      canvas,
      3 * scale,
      owner?.box,
      chairs.map((c) => c.box)
    );
    // Under large text the decorative pile can consume the last gap.
    // Keep stacks, actions, board and pot amounts protected even there.
    if (target === rest)
      target = clearWagerPosition(
        rest,
        [...plates, ...settled],
        [...blockers, ...details, ...peers],
        canvas,
        scale,
        owner?.box,
        chairs.map((c) => c.box)
      );
    const chips = wager.querySelector('[data-wager-kind="chips"]');
    if (chips) {
      const box = chips.getBoundingClientRect();
      settled.push({
        left: box.left + target.left - live.left,
        top: box.top + target.top - live.top,
        width: box.width,
        height: box.height,
      });
    } else settled.push(target);
    positions.set(wager, target);
    if (target === rest) {
      release(wager);
      continue;
    }
    const dx = (target.left - rest.left) / scale,
      dy = (target.top - rest.top) / scale;
    const next = [base[0] + dx, base[1] + dy, base[2] - dx, base[3] - dy];
    names.forEach((name, index) => wager.style.setProperty(name, next[index] + 'px'));
    displaced.add(wager);
  }
  // A marker can join a tower which already landed. The retained tower
  // translates inside the flex row, so clear its actual paint independently
  // without pulling the tower off its established spot.
  if (!markers.length) return;
  const occupied: CardBox[] = boxes('.seat__bet-chips[data-wager-kind="chips"]');
  for (const marker of markers) {
    const box = marker.getBoundingClientRect();
    const target = clearWagerPosition(
      box,
      [...plates, ...occupied],
      [...details, ...blockers],
      canvas,
      scale,
      chairs.find((c) => c.element.contains(marker))?.box,
      chairs.map((c) => c.box)
    );
    if (target !== box)
      marker.style.transform = `translate(${(target.left - box.left) / scale}px,${(target.top - box.top) / scale}px)`;
    occupied.push(target);
  }
}
