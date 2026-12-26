import type { CardBox } from '../../lib/protectedCardPlacement';
import { restingAvatarBox, tableRenderScale } from './avatarCrownBounds';
import { boxCentre, chairBody } from '../../lib/seatOwnership';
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

const covers = (a: CardBox, b: CardBox) =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;

/** Is `piece` nearer its owner than any other chair? */
function readsAs(piece: CardBox, owner: CardBox | undefined, chairs: CardBox[]) {
  if (!owner) return true;
  const centre = boxCentre(piece);
  const away = (box: CardBox) => {
    const chair = boxCentre(box);
    return Math.hypot(centre.x - chair.x, centre.y - chair.y);
  };
  return chairs.every((chair) => away(owner) <= away(chair));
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
    // The one definition of where a player stands (seatOwnership.ts).
    box:
      chairBody(element, (portrait) => restingAvatarBox(portrait, scale)) ??
      element.getBoundingClientRect(),
  }));
  const plates = boxes(
    '.seat__info,.hud-box,.seat__note-marker,.seat__action,.community-area,.pot-display'
  );
  // A six-seat top chair has less room between its plate and the pot than an
  // all-in row is tall. The row was then sent out over the rail to the next
  // player's head. The pot pill's own padding gives way first: its figure stays
  // clear and the chips stay in front of their player.
  const pot = boxes('.pot-display').map((box) => ({
    left: box.left + box.height / 3,
    top: box.top + box.height / 3,
    width: box.width - (box.height * 2) / 3,
    height: box.height / 3,
  }));
  const tightPlates = boxes(
    '.seat__info,.hud-box,.seat__note-marker,.seat__action,.community-area'
  ).concat(pot as DOMRect[]);
  const felt = scaler.querySelector('.table-surface')?.getBoundingClientRect();
  const offFelt = (box: CardBox) =>
    !!felt?.width &&
    (box.left < felt.left ||
      box.left + box.width > felt.left + felt.width ||
      box.top < felt.top ||
      box.top + box.height > felt.top + felt.height ||
      // A portrait felt's caps are half circles; its corners are rail.
      (felt.height > felt.width &&
        (() => {
          const radius = felt.width / 2;
          const x = Math.max(
            Math.abs(box.left - felt.left - radius),
            Math.abs(box.left + box.width - felt.left - radius)
          );
          const y = Math.max(
            felt.top + radius - box.top,
            box.top + box.height - (felt.top + felt.height - radius),
            0
          );
          return Math.hypot(x, y) > radius;
        })()));
  const details = boxes('.seat__position-badge,.seat__cards .seat__card,.pot-display__pile');
  // Not the dealer button: a bet keeps its place and the button gives way to it
  // (dealerButtonClearance.ts, which runs after this).
  const blockers = boxes('.seat__bounty,.seat__avatar-wrap');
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
    const chairBoxes = chairs.map((c) => c.box);
    const back = { x: rest.left - live.left, y: rest.top - live.top };
    // Each piece of a side-by-side row, where the row rests.
    const parts = Array.from(wager.querySelectorAll('.seat__bet-chips'), (piece) => {
      const box = piece.getBoundingClientRect();
      return {
        left: box.left + back.x,
        top: box.top + back.y,
        width: box.width,
        height: box.height,
      };
    }).filter((box) => box.width && box.height);
    if (!parts.length) parts.push(rest);
    const loose = [...blockers, ...details, ...peers];
    /** Roomiest first. The last lets the pot pill's own padding give way. */
    const roomiest = [
      [[...plates, ...details, ...settled], [...blockers, ...peers], 3 * scale],
      // Under large text the decorative pile can consume the last gap.
      // Keep stacks, actions, board and pot amounts protected even there.
      [[...plates, ...settled], loose, scale],
      [[...tightPlates, ...settled], loose, scale],
    ] as const;
    let overRail: CardBox | null = null;
    /** A step over the rail, not a flight to the player's head. */
    const railIsNear = () =>
      !!overRail && Math.hypot(overRail.left - rest.left, overRail.top - rest.top) <= rest.height;
    /** `box` clear of this tier, on the felt, every piece reading as its owner's. */
    const inFrontOf = (
      box: CardBox,
      pieces: CardBox[],
      [keepOuts, soft, air]: (typeof roomiest)[number]
    ): CardBox | null => {
      const spot = clearWagerPosition(
        box,
        [...keepOuts],
        [...soft],
        canvas,
        air,
        owner?.box,
        chairBoxes,
        pieces
      );
      if (spot !== box) {
        if (!offFelt(spot)) return spot;
        // Clear and his, but partly over the rail: better than on a stack.
        if (box === rest) overRail ??= spot;
        return null;
      }
      // Unmoved is an answer only when it was already clear, and a badge or card
      // it lies on is worth leaving the felt for.
      return !(box === rest && railIsNear()) &&
        !keepOuts.some((other) => covers(box, other)) &&
        pieces.every((piece) => readsAs(piece, owner?.box, chairBoxes))
        ? box
        : null;
    };
    const stackRect =
      parts.length > 1
        ? wager.querySelector('[data-wager-kind="chips"]')?.getBoundingClientRect()
        : undefined;
    const stack = stackRect?.width
      ? {
          left: stackRect.left + back.x,
          top: stackRect.top + back.y,
          width: stackRect.width,
          height: stackRect.height,
        }
      : null;
    let target: CardBox | null = null;
    for (const tier of roomiest) {
      target = inFrontOf(rest, parts, tier);
      // When the row does not fit in front of its player as one, the stack takes
      // the spot and the ALL IN marker finds its own beside it (below).
      const alone = target || !stack ? null : inFrontOf(stack, [stack], tier);
      if (alone && stack)
        target = {
          ...rest,
          left: rest.left + alone.left - stack.left,
          top: rest.top + alone.top - stack.top,
        };
      // A looser tier may lie on a badge or a card; a few pixels over the rail
      // is the better of the two.
      if (target && railIsNear() && details.some((detail) => covers(target!, detail)))
        target = overRail;
      if (target) break;
    }
    // No such spot either (a short window leaves the top chair a few pixels
    // between its plate and the pot): beside its own chair box, clear of
    // everything. A stack is never hidden behind chips.
    target ??= overRail;
    target ??= clearWagerPosition(
      rest,
      [...plates, ...details, ...settled],
      [...blockers, ...peers],
      canvas,
      3 * scale,
      owner?.element.getBoundingClientRect(),
      chairs.map((c) => c.element.getBoundingClientRect())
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
    if (Math.hypot(target.left - rest.left, target.top - rest.top) < 0.05) {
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
      chairs.map((c) => c.box),
      [box]
    );
    if (target !== box)
      marker.style.transform = `translate(${(target.left - box.left) / scale}px,${(target.top - box.top) / scale}px)`;
    occupied.push(target);
  }
}
