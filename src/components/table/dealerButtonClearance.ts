import { enlargedPhoneLayout } from './boardClearance';
import { boxCentre, chairBody } from '../../lib/seatOwnership';
import type { CardBox } from '../../lib/protectedCardPlacement';
import { clearWagerPosition } from '../../lib/protectedWagerPlacement';
import { restingAvatarBox, tableRenderScale } from './avatarCrownBounds';

/**
 * THE DEALER BUTTON NEVER HIDES A BET (2026-12-26).
 *
 * The button is drawn over the chips. Its rest point comes from ring geometry,
 * which does not know where its own player's bet lands, and the chips treated
 * the button as something they were allowed to stand under. So a dealer's bet
 * read "1,_00" with a D over the figure on every desktop table, and on a phone
 * squeezed by the tournament panel. The bet keeps its place in front of its
 * player; the button is what gives way, once, to the nearest clear spot that
 * still reads as its own player's.
 *
 * NOR A SHOWN HAND (2027-01-02). It is drawn over every seat, and face-up cards
 * were only something it would rather miss: a spot found before an all-in was
 * called was kept when the cards turned over under it. Cards a player can read
 * now rank with the bets.
 */

/** Where the button stands once its glide between seats settles, in page px. */
export function dealerSettledBox(scaler: HTMLElement, dealer: HTMLElement): CardBox | null {
  const canvas = scaler.getBoundingClientRect();
  const left = parseFloat(dealer.style.left);
  const top = parseFloat(dealer.style.top);
  if (!Number.isFinite(left) || !Number.isFinite(top) || canvas.width <= 0) return null;
  const scale = tableRenderScale(scaler);
  const size = (parseFloat(getComputedStyle(dealer).width) || dealer.offsetWidth || 0) * scale;
  if (size <= 0) return null;
  const shift = (dealer.style.translate || '0px 0px').split(/\s+/).map((v) => parseFloat(v) || 0);
  const x = canvas.left + (left / 100) * canvas.width + (shift[0] || 0) * scale;
  const y = canvas.top + (top / 100) * canvas.height + (shift[1] || 0) * scale;
  return { left: x - size / 2, top: y - size / 2, width: size, height: size };
}

const touches = (a: CardBox, b: CardBox, gap: number) =>
  a.left < b.left + b.width + gap &&
  a.left + a.width > b.left - gap &&
  a.top < b.top + b.height + gap &&
  a.top + a.height > b.top - gap;

// A button can clear every obstacle and still be nearer the next player.
// Use the same ownership rule for the resting, retained and searched spots.
function belongsToOwner(
  box: CardBox,
  owner: CardBox | undefined,
  rivals: ReadonlyArray<CardBox>
): boolean {
  if (!owner) return true;
  const centre = boxCentre(box);
  const distance = (chair: CardBox) => {
    const point = boxCentre(chair);
    return Math.hypot(centre.x - point.x, centre.y - point.y);
  };
  const own = distance(owner);
  return rivals.every((rival) => own < distance(rival));
}

/**
 * For the button, and for a bet or puck the phone solver left on something:
 * the nearest spot to `rest` that touches nothing in `keepOuts[0]`, else
 * nothing in `keepOuts[1]`, and so on, and is nearer `owner` than any rival.
 * `rest` itself when it already passes the first list or nothing passes any.
 */
export function clearSpot(
  rest: CardBox,
  keepOuts: ReadonlyArray<ReadonlyArray<CardBox>>,
  canvas: CardBox,
  air: number,
  owner?: CardBox,
  rivals: ReadonlyArray<CardBox> = [],
  accepts?: (box: CardBox) => boolean
): CardBox {
  const owned = (box: CardBox) => belongsToOwner(box, owner, rivals);
  const size = Math.min(rest.width, rest.height);
  const step = Math.max(1, size / 12);
  for (const boxes of keepOuts) {
    const clear = (box: CardBox) =>
      (!accepts || accepts(box)) && owned(box) && !boxes.some((other) => touches(box, other, air));
    if (clear(rest)) return rest;
    for (let radius = step; radius <= size * 7; radius += step)
      for (let turn = 0; turn < 48; turn++) {
        const angle = (turn / 48) * Math.PI * 2;
        const box = {
          // Named, not spread: a DOMRect spreads to nothing.
          width: rest.width,
          height: rest.height,
          left: rest.left + Math.cos(angle) * radius,
          top: rest.top + Math.sin(angle) * radius,
        };
        if (
          box.left >= canvas.left &&
          box.top >= canvas.top &&
          box.left + box.width <= canvas.left + canvas.width &&
          box.top + box.height <= canvas.top + canvas.height &&
          clear(box)
        )
          return box;
      }
  }
  return rest;
}

/**
 * The felt box ends inside the seats on a short portrait table. If the
 * inside lane is full, the exposed rail beside the portraits also belongs
 * to the table. Keep it bounded by the visible table and the seat ring.
 */
export function phoneRailBounds(scaler: HTMLElement, canvas: DOMRect): CardBox {
  const table = scaler.closest('.table-container')?.getBoundingClientRect();
  if (!table?.width || !table.height) return canvas;
  const shoulder = canvas.width / 4;
  const left = Math.max(table.left, 0, canvas.left - shoulder);
  const right = Math.min(
    table.right,
    document.documentElement.clientWidth,
    canvas.right + shoulder
  );
  const top = Math.max(table.top, 0, canvas.top - shoulder);
  return { left, top, width: right - left, height: canvas.bottom - top };
}

interface Given {
  owner: string;
  rest: CardBox;
  spot: CardBox;
  base: string;
  translate: string;
}
const given = new WeakMap<HTMLElement, Given>();

/** A hero's bet is lifted off his cards by SeatSlot.css, except on a custom slot. */
const HERO_BET_LIFT_PX = 30;
/** One disc and the figure under it. */
const BET_H_PX = 46;

/** The room the dealer's own bet will need, before he has made it, so the
 *  button is out of its way from the start of the hand and does not hop.
 *  The figure stands under its tower, about 42px wide for "25"; a `shove` has
 *  its puck beside "1,000". */
function ownLane(
  chair: Element,
  scale: number,
  shove: boolean,
  plates: CardBox[],
  portraits: CardBox[],
  canvas: CardBox
): CardBox | null {
  const seat = chair.querySelector<HTMLElement>('.seat');
  if (!seat) return null;
  const style = getComputedStyle(seat);
  const number = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
  const dx = number('--bet-offset-x');
  const dy = number('--bet-offset-y');
  if (!dx && !dy) return null;
  const lifted =
    seat.classList.contains('seat--hero') &&
    !chair.classList.contains('seat-wrapper--hero-custom-slot');
  const box = seat.getBoundingClientRect();
  const w = (shove ? 120 : 44) * scale;
  const h = BET_H_PX * scale;
  const x = dx - number('--sp-opponent-x');
  const y =
    dy - number('--sp-opponent-y') - (lifted ? HERO_BET_LIFT_PX : 0) + number('--sp-bet-drop');
  // Pushed off the name plate exactly as the bet itself will be.
  return clearWagerPosition(
    {
      left: box.left + box.width / 2 + x * scale - w / 2,
      top: box.top + box.height / 2 + y * scale - h / 2,
      width: w,
      height: h,
    },
    plates,
    portraits,
    canvas,
    3 * scale
  );
}

/**
 * Run after every wager is placed. Starts from the button's own rest point on
 * each pass, so it never compounds, and keeps the spot it gave while that spot
 * is still clear, so a raise does not walk the button about.
 *
 * `wagersOnly` (the phone): recheck the painted name plates too. A
 * short ring with a wide all-in can leave the button on its own plate.
 */
export function clearDealerButton(scaler: HTMLElement, wagersOnly = false): void {
  const dealer = scaler.querySelector<HTMLElement>('.dealer-button');
  if (!dealer) return;
  const last = given.get(dealer);
  if (last && dealer.style.translate === last.translate) dealer.style.translate = last.base;
  const rest = dealerSettledBox(scaler, dealer);
  if (!rest) return;
  const scale = tableRenderScale(scaler);
  const boxesOf = (selector: string) =>
    Array.from(scaler.querySelectorAll(selector), (element): CardBox => {
      const box = element.getBoundingClientRect();
      // An eighth of the pot pill is empty edge: touching that is not being under it.
      const edge = element.matches('.pot-display') ? box.height / 8 : 0;
      return {
        left: box.left + edge,
        top: box.top + edge,
        width: box.width - 2 * edge,
        height: box.height - 2 * edge,
      };
    }).filter((box) => box.width > 0 && box.height > 0);
  const wagers = boxesOf('.seat__bet-chips');
  // Hands that can be read: tabled ones, and the hero's own.
  const shown = boxesOf('.seat__cards--revealed .seat__card,.seat__cards--hero .seat__card');
  const air = scale;
  // The hero uses a separate private card row and can be the dealer too.
  // Reserve actual artwork, plates and captions even on the phone fast path.
  const enlarged = enlargedPhoneLayout();
  const seatPaint = enlarged
    ? boxesOf(
        '.seat__info,.hud-box,.seat__action,.seat__bounty,.seat__position-badge,.seat__note-marker,.seat__cards .seat__card,.seat__avatar-wrap,.seat__strength,.seat__hand-name'
      )
    : [];
  if (enlarged)
    for (const image of scaler.querySelectorAll<HTMLElement>('.seat__avatar-img')) {
      const box = restingAvatarBox(image, scale);
      if (box.width && box.height) seatPaint.push(box);
    }
  const required = enlarged
    ? [
        ...wagers,
        ...seatPaint,
        ...boxesOf(
          '.community-area,.community-cards__hand-name-text,.pot-display,.pot-display__pile'
        ),
      ]
    : wagersOnly
      ? wagers.concat(shown, boxesOf('.seat__info'))
      : wagers.concat(shown);
  const chairs = Array.from(scaler.querySelectorAll<HTMLElement>('.seat-wrapper'));
  const same = (a: string, b: string | undefined) =>
    Math.abs(parseFloat(a) - parseFloat(b ?? '')) < 0.01;
  const ownChair = chairs.find(
    (chair) =>
      same(chair.style.left, dealer.dataset.ownerX) && same(chair.style.top, dealer.dataset.ownerY)
  );
  const owner = (ownChair && chairBody(ownChair)) ?? undefined;
  const rivals = chairs
    .filter((chair) => chair !== ownChair)
    .map((chair) => chairBody(chair))
    .filter((box): box is CardBox => !!box);
  // A crowded six-seat touch layout can put a clear button nearer
  // the hero than the adjacent owner after a shove.
  const recheck = wagersOnly && enlarged && !!scaler.closest('[data-seats="6"]');
  const validRest =
    (!recheck || belongsToOwner(rest, owner, rivals)) &&
    !required.some((box) => touches(rest, box, 0));
  if (wagersOnly && validRest) {
    given.delete(dealer);
    return;
  }
  const hard = enlarged
    ? required
    : [
        ...wagers,
        ...shown,
        ...boxesOf(
          '.seat__info,.hud-box,.seat__action,.community-area,.community-cards__hand-name-text,.pot-display'
        ),
      ];
  const canvas = scaler.getBoundingClientRect();
  // The boxes wagerClearance.ts moves a bet off, and those it would rather miss.
  const plates = boxesOf(
    '.seat__info,.hud-box,.seat__note-marker,.seat__action,.community-area,.community-cards__hand-name-text,.pot-display,.seat__position-badge,.seat__cards .seat__card,.pot-display__pile'
  );
  const portraits = boxesOf('.seat__bounty,.seat__avatar-wrap');
  const lanes = [true, false].flatMap((shove) => {
    const lane =
      !wagersOnly && ownChair && ownLane(ownChair, scale, shove, plates, portraits, canvas);
    return lane ? [lane] : [];
  });
  const soft = boxesOf(
    enlarged
      ? '.table-brand'
      : '.seat__avatar-img,.seat__bounty,.seat__position-badge,.seat__note-marker,.seat__cards .seat__card,.pot-display__pile,.table-brand'
  );
  const key = `${dealer.dataset.ownerX}:${dealer.dataset.ownerY}`;
  const kept =
    last?.owner === key &&
    Math.hypot(last.rest.left - rest.left, last.rest.top - rest.top) < 1 &&
    Math.abs(last.rest.width - rest.width) < 0.5 &&
    (!recheck || belongsToOwner(last.spot, owner, rivals)) &&
    !hard.some((box) => touches(last.spot, box, 0))
      ? last.spot
      : null;
  let spot =
    kept ??
    clearSpot(
      rest,
      [
        // A small bet and a large one can be pushed off the plate different ways.
        [...hard, ...soft, ...lanes],
        [...hard, ...lanes],
        [...hard, ...lanes.slice(1)],
        [...hard, ...soft],
        hard,
        required,
        wagers,
      ],
      canvas,
      air,
      owner,
      rivals
    );
  if (enlarged && spot === rest && !validRest) {
    // The shortest felts can have no bare spot left beside a top player's shove.
    // The button may then lean on a portrait or a caption, never on a bet, a
    // shown hand, a plate, the board or the pot.
    const figures = [
      ...wagers,
      ...shown,
      ...boxesOf(
        '.seat__info,.hud-box,.community-area,.community-cards__hand-name-text,.pot-display'
      ),
    ];
    spot = clearSpot(
      rest,
      [required, figures],
      phoneRailBounds(scaler, canvas),
      air,
      owner,
      rivals
    );
  }
  if (spot === rest) {
    given.delete(dealer);
    return;
  }
  const base = dealer.style.translate;
  const from = (base || '0px 0px').split(/\s+/).map((value) => parseFloat(value) || 0);
  dealer.style.translate = `${((from[0] || 0) + (spot.left - rest.left) / scale).toFixed(1)}px ${((from[1] || 0) + (spot.top - rest.top) / scale).toFixed(1)}px`;
  given.set(dealer, {
    owner: key,
    rest,
    spot,
    base,
    translate: dealer.style.translate,
  });
}
