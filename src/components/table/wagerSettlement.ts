import { insideWagerRail } from '../../lib/protectedWagerPlacement';
import { boardClearance, enlargedPhoneLayout } from './boardClearance';
import { chairBody, boxCentre } from '../../lib/seatOwnership';
import type { CardBox } from '../../lib/protectedCardPlacement';
import { tableRenderScale } from './avatarCrownBounds';
import { rememberSlide } from './wagerClearance';
import { clearDealerButton, clearSpot, phoneRailBounds } from './dealerButtonClearance';

/**
 * THE LAST WORD ON EVERY BET (2026-12-26). One, for every screen.
 *
 * A phone solves its cards, portraits and chips together; a wide table and a
 * replay start each bet from the ring's geometry. Those are first guesses and
 * may differ. What may be left on the felt may not: the two passes each used to
 * end with their own idea of it, and every defect behind ChrisMorgan21's report
 * (a bet by another player, a figure under the button, a puck under the pot)
 * was in one of them and not the other. Every pass ends here now, and only
 * here. Whatever is already right does not move.
 *
 * A bet is wrong when its drawn pieces cover a name, the board or another bet,
 * when it reads as another player's, or when the pot hides a figure or a puck touches its own
 * chips. It steps to the nearest clear spot that reads as its player's. The
 * button is put down last and gives way to every bet but the hero's own.
 */
const VARS = ['--bet-offset-x', '--bet-offset-y', '--collect-dx', '--collect-dy'] as const;

const isPuck = (bet: HTMLElement) =>
  (bet.dataset.wagerKind ?? (bet.querySelector('.seat__allin-puck') ? 'all-in' : 'chips')) ===
  'all-in';

/** Move a bet by page pixels, however this layout holds it: a side-by-side row
 *  carries its stack, and a puck in one steps out of it on its own. */
function step(bet: HTMLElement, dx: number, dy: number, scale: number, phone: boolean): void {
  const group = bet.closest<HTMLElement>('.seat__wager-group');
  const inRow = !!group && getComputedStyle(group).display !== 'contents';
  if (inRow && isPuck(bet)) {
    const now = new DOMMatrixReadOnly(
      bet.style.transform || undefined /* only ever this function's own */
    );
    bet.style.transform = `translate(${now.e + dx / scale}px,${now.f + dy / scale}px)`;
    return;
  }
  const mover = inRow ? group : bet;
  if (!phone) rememberSlide(mover);
  const css = getComputedStyle(mover);
  // It flies to the pot from where it now stands.
  [dx, dy, -dx, -dy].forEach((by, i) =>
    mover.style.setProperty(
      VARS[i],
      `${(parseFloat(css.getPropertyValue(VARS[i])) || 0) + by / scale}px`
    )
  );
}

function settleBets(scaler: HTMLElement, phone: boolean): void {
  const all = Array.from(scaler.querySelectorAll<HTMLElement>('.seat__bet-chips')).filter(
    (bet) => bet.getBoundingClientRect().width > 0
  );
  if (!all.length) return;
  const measure = (selector: string) =>
    Array.from(
      scaler.querySelectorAll(selector),
      (element) => element.getBoundingClientRect() as CardBox
    ).filter((box) => box.width > 0 && box.height > 0);
  const meet = (a: CardBox, b: CardBox, by: number) =>
    Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > by &&
    Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > by;
  const scale = tableRenderScale(scaler);
  const canvas = scaler.getBoundingClientRect();
  // The smallest page has no strictly owned spot for everyone; the phone solver
  // settles there for the nearest chair box (nearestByEdge), and so does this.
  const smallest = phone && window.innerWidth <= 340;
  const hard = measure(
    '.seat__info,.hud-box,.seat__note-marker,.seat__action,.community-area,.pot-display'
  );
  const plates = measure(
    phone
      ? '.seat__info,.hud-box,.community-area'
      : '.seat__info,.hud-box,.seat__note-marker,.seat__action,.community-area'
  );
  // At compact tournament widths the amount can be almost as wide as
  // its whole stack. Protect the plate from the full bet on a new deal.
  const compactPlates =
    phone && window.innerWidth <= 480 && scaler.closest('.table-page--tournament')
      ? measure('.seat__info')
      : [];
  // The six-max showdown has a pot pile below the pill and a compact
  // print between the two rows. Neither is empty landing space.
  const wideSixShowdown =
    phone &&
    !smallest &&
    !!scaler.closest('[data-seats="6"]') &&
    !!scaler.querySelector('.seat__cards--revealed .seat__card:nth-child(5)');
  if (wideSixShowdown) {
    const reserved = measure(
      '.pot-display__pile--pot,.table-brand,.seat__cards--revealed .seat__card'
    );
    plates.push(...reserved);
    hard.push(...reserved);
  }
  // The mobile felt above 480px is flat. Keep every corner of a settled
  // all-in marker inside it, including moves made to spare the dealer.
  const observer =
    phone && !!scaler.closest('.table-page--tournament[data-seats="9"][data-hero="false"]');
  // Owner 2026-12-30: side chips go inside the red line, never on it. Six-max
  // draws that line along the felt's edge, so its whole stack keeps clear too.
  const sixRail =
    phone && !!scaler.closest('.table-page:not(.table-page--tournament)[data-seats="6"]');
  const felt =
    (observer || wideSixShowdown || sixRail) &&
    matchMedia('(min-width: 481px) and (max-width: 640px) and (orientation: portrait)').matches
      ? scaler.querySelector('.table-surface')?.getBoundingClientRect()
      : null;
  // On the smallest phones the artwork is tilted. Test the four corners
  // in the artwork's own coordinates before accepting a marker position.
  const surface = smallest ? scaler.querySelector('.table-surface')?.getBoundingClientRect() : null;
  const art = surface?.width ? scaler.querySelector('.table-art') : null;
  const projection = art ? new DOMMatrixReadOnly(getComputedStyle(art).transform).inverse() : null;
  const onCompactFelt =
    surface && projection
      ? (box: CardBox) => {
          const radius = surface.width / 2;
          for (const x of [box.left, box.left + box.width]) {
            for (const y of [box.top, box.top + box.height]) {
              const point = projection.transformPoint({ x: x - canvas.left, y: y - canvas.top });
              const dx = point.x / point.w + canvas.left - surface.left - radius;
              const py = point.y / point.w + canvas.top;
              const dy = Math.max(surface.top + radius - py, py - surface.bottom + radius, 0);
              if (!(Math.hypot(dx, dy) <= radius - 1)) return false;
            }
          }
          return true;
        }
      : undefined;
  const gold =
    observer &&
    !!felt &&
    (!!scaler.closest('[data-felt-theme="classic_green"]') ||
      !!scaler.querySelector<HTMLImageElement>('.table-art')?.src.includes('skin_classic_green'));
  // A touch phone can use a 600px layout viewport even on a 390px screen.
  // Keep the same ownership threshold through that viewport expansion.
  const touch = enlargedPhoneLayout();
  const board = touch ? boardClearance(scaler, scale) : undefined;
  if (board) {
    hard.push(board);
    plates.push(board);
  }
  // Desktop checks the entire painted pot. Its rim can hide a short wager
  // even when the amount clears the centre. Preserve the phone solver's
  // landed stacks and the heads-up rule on narrower non-phone layouts.
  const desktop = !phone && !!scaler.closest('.table-page--desktop-ui');
  const protectPot =
    desktop || (!phone && scaler.closest('[data-seats]')?.getAttribute('data-seats') === '2');
  const pills = measure('.pot-display');
  const headsUp =
    window.innerWidth > 640 && !!scaler.closest(".table-page--short-match[data-seats='2']");
  const inPill = (by: number) =>
    pills.map((pill) => ({
      left: pill.left + by * pill.height,
      top: pill.top + by * pill.height,
      width: pill.width - 2 * by * pill.height,
      height: pill.height * (1 - 2 * by),
    }));
  const potCore = protectPot ? pills : inPill(1 / 4);
  // A bet's total is its bottom line (2027-01-01), so the pill's rim hides it
  // where it used to hide only the foot of a tower.
  const potRim = protectPot ? pills : inPill(1 / 24);
  // The dealer gives way to other seats, but the hero must avoid it.
  const heroButton = phone ? measure('.dealer-button') : [];
  const chairs = Array.from(scaler.querySelectorAll('.seat-wrapper')).flatMap((chair) => {
    const body = chairBody(chair);
    return body ? [{ chair, body }] : [];
  });
  // At ten seats the three upper plates can extend outside the scaler.
  // Include the actual chair bounds in the search for an owned marker slot.
  const ring =
    desktop && scaler.closest('[data-seats="10"]')
      ? chairs.reduce((bounds, { body }) => {
          const left = Math.min(bounds.left, body.left);
          const top = Math.min(bounds.top, body.top);
          return {
            left,
            top,
            width: Math.max(bounds.left + bounds.width, body.left + body.width) - left,
            height: Math.max(bounds.top + bounds.height, body.top + body.height) - top,
          };
        }, canvas as CardBox)
      : canvas;
  let soft: CardBox[] | null = null;
  // On touch phones the raised pot can hide even an ordinary blind.
  // Once multiple players have shoved, their chips and markers have
  // joint anchors. Preserve those through collection, including the
  // frame when stacks disappear but their markers stay on the rail.
  const raisedPot = phone && !!board && all.filter(isPuck).length <= 1;
  // Stacks first: a puck goes where its stack is not.
  for (const bet of [...all.filter((b) => !isPuck(b)), ...all.filter(isPuck)]) {
    const puck = isPuck(bet);
    const pot = puck ? potCore : potRim;
    const staysInside =
      felt?.width && (observer || sixRail || puck)
        ? (candidate: CardBox) =>
            insideWagerRail(candidate, canvas, felt, observer || sixRail ? 8 : 1, gold)
        : puck
          ? onCompactFelt
          : undefined;
    // A landed phone stack stays put for a sliver: the pill's edge is not its figure.
    const sliver = phone && !puck ? 4 * scale : desktop ? 0 : 0.5;
    const ownerMargin = phone && (touch || window.innerWidth <= 480) ? 0.5 : sliver;
    const seat = bet.closest('.seat');
    const button = seat?.classList.contains('seat--hero') ? heroButton : [];
    const box = bet.getBoundingClientRect() as CardBox;
    const owner = chairs.find(({ chair }) => chair.contains(bet))?.body;
    if (!owner) continue;
    const rivals = chairs.filter(({ body }) => body !== owner).map(({ body }) => body);
    // A narrow rail can have just one legal spot for the all-in marker.
    // Keep that spot free when settling the same player's stack.
    const others = all
      .filter(
        (other) =>
          other !== bet && (puck || (smallest && isPuck(other)) || other.closest('.seat') !== seat)
      )
      .map((other) => other.getBoundingClientRect() as CardBox);
    // Heads up off the phone, the opponent's bet lies between his plate and the
    // pot. Past the pot it reads as the other player's.
    if (headsUp && !puck && bet.closest('.seat-wrapper--cap') && pills.length) {
      const top = Math.min(...pills.map((pill) => pill.top));
      others.push({
        left: canvas.left,
        top,
        width: canvas.width,
        height: Math.max(0, canvas.bottom - top),
      });
    }
    // What is drawn: a tall tower beside a low figure leaves an empty corner.
    const drawn = Array.from(
      bet.querySelectorAll('.cp-chip,.cp-amount'),
      (piece) => piece.getBoundingClientRect() as CardBox
    ).filter((piece) => piece.width > 0 && piece.height > 0);
    const covers = (other: CardBox) =>
      (drawn.length ? drawn : [box]).some((piece) =>
        meet(piece, other, other === board ? 0 : sliver)
      );
    // A replay is neither a phone table nor the desktop one; its totals are read too.
    const guardAmount =
      protectPot || !phone || raisedPot || (phone && !!bet.closest('.seat__wager-group--allin'));
    const figure =
      puck || desktop
        ? box
        : guardAmount
          ? (bet.querySelector('.cp-amount')?.getBoundingClientRect() ?? box)
          : null;
    const underPot = !!figure && pot.some((pill) => meet(figure, pill, desktop ? 0 : 0.5));
    const from = (body: CardBox) => {
      const a = boxCentre(box);
      const b = boxCentre(body);
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    // Crowded rails can exhaust the allocator's preferred slots. Test
    // the stationary tower, never the variable-width amount or flying discs.
    const x = parseFloat(bet.closest<HTMLElement>('.seat-wrapper')?.style.left ?? '');
    const tower =
      phone &&
      !puck &&
      (x < 25 || x > 75) &&
      scaler.closest(".table-page:is([data-seats='6'],[data-seats='9'])")
        ? bet.querySelector('.cp-stacks')?.getBoundingClientRect()
        : undefined;
    const inset = canvas.width * 0.16;
    const onRail = tower && Math.min(tower.left - canvas.left, canvas.right - tower.right) < inset;
    if (
      (!staysInside || staysInside(box)) &&
      // The pill may tolerate an overlapping rim. Seat ownership cannot.
      (smallest || rivals.every((rival) => from(owner) < from(rival) + ownerMargin)) &&
      !compactPlates.some((plate) => meet(box, plate, 0.5)) &&
      !plates.concat(others, button).some(covers) &&
      !underPot
    ) {
      if (onRail) {
        const wall = {
          left: x < 25 ? canvas.left : canvas.right - inset,
          top: canvas.top,
          width: inset,
          height: canvas.height,
        };
        const keep = [
          wall,
          ...hard,
          ...others,
          ...button,
          ...measure('.seat__cards .seat__card,.seat__bounty,.seat__position-badge,.table-brand'),
        ];
        const slot = clearSpot(box, [keep], ring, scale / 2, owner, rivals, staysInside);
        if (slot !== box) step(bet, slot.left - box.left, slot.top - box.top, scale, phone);
      }
      continue;
    }
    soft ??= measure(
      '.seat__avatar-img,.seat__cards .seat__card,.seat__bounty,.seat__position-badge,.table-brand'
    );
    const nearest = (walls: CardBox[]) =>
      clearSpot(
        box,
        [
          [...walls, ...hard, ...soft!],
          [...walls, ...hard],
          [...walls, ...plates, ...(guardAmount ? pot : [])],
        ],
        ring,
        scale / 2,
        owner,
        rivals,
        staysInside
      );
    const short = (to: CardBox) =>
      to !== box && Math.hypot(to.left - box.left, to.top - box.top) <= box.height * 1.5;
    let spot = nearest([...others, ...button]);
    // A wider total ("120" read as "60 BB") can touch a plate by a few pixels.
    // A phone's landed stack gives those pixels, it never changes sides for them.
    if (phone && !puck && !short(spot)) {
      const beside = clearSpot(
        box,
        [[...others, ...button, ...plates, ...(guardAmount ? pot : [])]],
        phoneRailBounds(scaler, canvas),
        scale / 2,
        owner,
        rivals,
        staysInside
      );
      if (
        beside !== box &&
        Math.hypot(beside.left - box.left, beside.top - box.top) <= box.height / 3
      )
        spot = beside;
    }
    // A bet does not cross the felt to spare the button: that one gives way.
    if (button.length && !short(spot)) {
      const wrong =
        (staysInside && !staysInside(box)) ||
        rivals.some((rival) => from(owner) >= from(rival)) ||
        plates.concat(others).some(covers) ||
        underPot;
      spot = wrong ? nearest(others) : box;
    }
    if (raisedPot && !puck && spot === box && underPot) {
      // Between adjacent cap seats the lifted pot can occupy the last
      // amount-sized gap. Look alongside the portrait before accepting it.
      spot = clearSpot(
        box,
        [[...others, ...button, ...hard, ...soft]],
        phoneRailBounds(scaler, canvas),
        scale / 2,
        owner,
        rivals,
        staysInside
      );
    }
    // The search above starts from where the row left this bet. On a full
    // desktop ring that can be another player's side of the felt, out of reach
    // of the owner's, or the last lane can hold a marker that has yet to settle.
    // Start again from the player himself. His stack goes first: the markers
    // still to come give way to it.
    if (desktop && spot === box) {
      const home = boxCentre(owner);
      const start = {
        left: home.x - box.width / 2,
        top: home.y - box.height / 2,
        width: box.width,
        height: box.height,
      };
      const stacks = all
        .filter((other) => other !== bet && !isPuck(other))
        .map((other) => other.getBoundingClientRect() as CardBox);
      for (const walls of puck ? [others] : [others, stacks]) {
        const found = clearSpot(
          start,
          [
            [...walls, ...hard, ...soft],
            [...walls, ...hard],
            [...walls, ...plates, ...pot],
          ],
          ring,
          scale / 2,
          owner,
          rivals
        );
        if (found !== start) {
          spot = found;
          break;
        }
      }
    }
    // A packed rail can exhaust the bounded search. Even then the board
    // stays clear. Take the shorter vertical exit, keeping the seat column.
    if (board && spot === box && covers(board)) {
      const above = board.top - box.height;
      const below = board.bottom;
      spot = {
        left: box.left,
        width: box.width,
        height: box.height,
        top: Math.abs(above - box.top) < Math.abs(below - box.top) ? above : below,
      };
    }
    if (spot !== box) step(bet, spot.left - box.left, spot.top - box.top, scale, phone);
  }
}

/** How every placement pass ends: the bets, then the button around them. */
export function settleTable(scaler: HTMLElement, phone = false): void {
  settleBets(scaler, phone);
  clearDealerButton(scaler, phone);
}
