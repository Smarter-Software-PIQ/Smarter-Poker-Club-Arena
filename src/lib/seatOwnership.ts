import type { CardBox } from './protectedCardPlacement';

/**
 * WHOSE IS IT? One answer, for every marker on the felt (2026-12-25).
 *
 * A bet, an ALL IN puck, the dealer button and a shown hand belong to the
 * player they stand in front of. A player on the felt is a portrait WITH the
 * name plate hanging under it, so "in front of" is measured from the middle of
 * the two together.
 *
 * It used to be measured from the middle of the portrait alone, in a dozen
 * hand-written copies. The plate is a third of the seat and all of it hangs
 * below that point, so the line between two chairs of one column was drawn
 * half a plate too high: ZoeA's 6.8 BB all-in stood level with bluffsh4rk's
 * plate, on top of his blind, and every copy (the live check included) called
 * it hers. The player beside her read a 6.8 BB bet from a 54 BB stack and
 * folded. Nothing may measure this for itself again:
 * tests/a-bet-sits-in-front-of-its-own-player.law.test.ts.
 */
export type SeatCentre = { x: number; y: number };
export type SeatRival = SeatCentre & {
  /** How much nearer the owner must be. */ gap: number;
};

export function boxCentre(box: CardBox): SeatCentre {
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/** The portrait and its plate as one box; either alone when the other is absent. */
export function seatBody(portrait: CardBox | null, plate: CardBox | null): CardBox | null {
  const parts = [portrait, plate].filter(
    (part): part is CardBox => !!part && part.width > 0 && part.height > 0
  );
  if (!parts.length) return null;
  const left = Math.min(...parts.map((part) => part.left));
  const top = Math.min(...parts.map((part) => part.top));
  return {
    left,
    top,
    width: Math.max(...parts.map((part) => part.left + part.width)) - left,
    height: Math.max(...parts.map((part) => part.top + part.height)) - top,
  };
}

/** True when the point is nearer its owner than every rival, by each rival's gap. */
export function standsWithOwner(
  point: SeatCentre,
  owner: SeatCentre,
  rivals: ReadonlyArray<SeatRival>
): boolean {
  const own = Math.hypot(point.x - owner.x, point.y - owner.y);
  return rivals.every(
    (rival) => own + rival.gap < Math.hypot(point.x - rival.x, point.y - rival.y)
  );
}

/**
 * The looser question, for a felt so small that no spot passes the one above:
 * is the owner's own box the nearest one? Only ever asked instead of covering a
 * player's stack, and never on the 600px phone layout: ZoeA's chips would pass.
 */
export function nearestByEdge(
  point: SeatCentre,
  owner: CardBox,
  rivals: ReadonlyArray<CardBox>
): boolean {
  const away = (box: CardBox) =>
    Math.hypot(
      Math.max(box.left - point.x, 0, point.x - box.left - box.width),
      Math.max(box.top - point.y, 0, point.y - box.top - box.height)
    );
  const own = away(owner);
  return rivals.every((rival) => own < away(rival));
}

/** The element that stands for this chair's player; null for an empty chair. With no picture on the
 *  seat it is the Smarter HUD box, or the slot a player who turned avatars off still sees: such a
 *  chair used to be nobody, so its bets were never placed at all. */
export function seatPortrait(chair: Element): HTMLElement | null {
  const seat = chair.matches('.seat') ? chair : chair.querySelector('.seat');
  if (!seat || seat.classList.contains('seat--empty')) return null;
  return (
    seat.querySelector<HTMLElement>('.seat__avatar-img') ??
    seat.querySelector<HTMLElement>('.hud-box') ??
    seat.querySelector<HTMLElement>('.seat__avatar')
  );
}

/** A chair as the felt draws it. An empty chair is its own box: it is somebody's place too. */
export function chairBody(
  chair: Element,
  measurePortrait: (portrait: HTMLElement) => CardBox = (portrait) =>
    portrait.getBoundingClientRect()
): CardBox | null {
  const portrait = seatPortrait(chair);
  const plate = portrait
    ?.closest('.seat')
    ?.querySelector(':scope > .seat__info')
    ?.getBoundingClientRect();
  const body = portrait ? seatBody(measurePortrait(portrait), plate ?? null) : null;
  if (body) return body;
  const box = (chair.querySelector('.seat') ?? chair).getBoundingClientRect();
  return box.width > 0 ? box : null;
}
