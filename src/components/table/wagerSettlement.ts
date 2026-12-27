import { chairBody, boxCentre } from '../../lib/seatOwnership';
import type { CardBox } from '../../lib/protectedCardPlacement';
import { tableRenderScale } from './avatarCrownBounds';
import {
  wagerAnchor,
  retainedWagerCorrection,
  type WagerAnchor,
} from '../../lib/retainedWagerAnchor';
import { rememberSlide } from './wagerClearance';
import { clearDealerButton, clearSpot } from './dealerButtonClearance';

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

// A flex row recentres when its contribution changes or is collected. The
// marker belongs to the chair, not the row. Remember its final clear centre,
// including any correction made after the initial card/wager allocation.
const puckSpots = new WeakMap<
  HTMLElement,
  { owner: string; width: number; height: number; anchor: WagerAnchor }
>();

export function forgetPuck(bet: HTMLElement) {
  puckSpots.delete(bet);
}

export function restoreRowPuck(scaler: HTMLElement, bet: HTMLElement) {
  const spot = puckSpots.get(bet);
  if (!spot) return;
  const canvas = scaler.getBoundingClientRect();
  const group = bet.closest<HTMLElement>('.seat__wager-group');
  const box = bet.getBoundingClientRect();
  if (!box.width || !box.height || !canvas.width) return;
  if (
    !group ||
    getComputedStyle(group).display === 'contents' ||
    spot.owner !== bet.closest('.seat')?.getAttribute('data-player-id') ||
    spot.width !== canvas.width ||
    spot.height !== canvas.height
  ) {
    forgetPuck(bet);
    return;
  }
  const scale = tableRenderScale(scaler);
  const { x, y } = retainedWagerCorrection(spot.anchor, box, canvas, scale);
  if (x || y) step(bet, x * scale, y * scale, scale, false);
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
  // Desktop checks the entire painted pot. Its rim can hide a short wager
  // even when the amount clears the centre. Preserve the phone solver's
  // landed stacks and the heads-up rule on narrower non-phone layouts.
  const desktop = !phone && !!scaler.closest('.table-page--desktop-ui');
  const protectPot =
    desktop || (!phone && scaler.closest('[data-seats]')?.getAttribute('data-seats') === '2');
  const pills = measure('.pot-display');
  const pot = protectPot
    ? pills
    : pills.map((pill) => ({
        left: pill.left + pill.height / 4,
        top: pill.top + pill.height / 4,
        width: pill.width - pill.height / 2,
        height: pill.height / 2,
      }));
  // The button never moves for the hero's own phone bet (#10976), so that bet
  // steps off it. Everyone else's placed chips stay and the button gives way.
  const heroButton = phone ? measure('.dealer-button') : [];
  const chairs = Array.from(scaler.querySelectorAll('.seat-wrapper')).flatMap((chair) => {
    const body = chairBody(chair);
    return body ? [{ chair, body }] : [];
  });
  let soft: CardBox[] | null = null;
  // Stacks first: a puck goes where its stack is not.
  for (const bet of [...all.filter((b) => !isPuck(b)), ...all.filter(isPuck)]) {
    const puck = isPuck(bet);
    // A landed phone stack stays put for a sliver: the pill's edge is not its figure.
    const sliver = phone && !puck ? 4 * scale : 0.5;
    const seat = bet.closest('.seat');
    const button = seat?.classList.contains('seat--hero') ? heroButton : [];
    // The stack has now landed. Try the last painted marker position first,
    // subject to the same ownership, pot and collision checks as a fresh one.
    if (puck && !phone) restoreRowPuck(scaler, bet);
    const box = bet.getBoundingClientRect() as CardBox;
    const owner = chairs.find(({ chair }) => chair.contains(bet))?.body;
    if (!owner) continue;
    const rivals = chairs.filter(({ body }) => body !== owner).map(({ body }) => body);
    const others = all
      .filter((other) => other !== bet && (puck || other.closest('.seat') !== seat))
      .map((other) => other.getBoundingClientRect() as CardBox);
    // What is drawn: a tall tower beside a low figure leaves an empty corner.
    const drawn = Array.from(
      bet.querySelectorAll('.cp-chip,.cp-amount'),
      (piece) => piece.getBoundingClientRect() as CardBox
    ).filter((piece) => piece.width > 0 && piece.height > 0);
    const covers = (other: CardBox) =>
      (drawn.length ? drawn : [box]).some((piece) => meet(piece, other, sliver));
    // Use the same wager bounds as the live desktop check, including chips.
    const figure =
      puck || desktop
        ? box
        : protectPot
          ? (bet.querySelector('.cp-amount')?.getBoundingClientRect() ?? box)
          : null;
    const underPot = !!figure && pot.some((pill) => meet(figure, pill, 0.5));
    const from = (body: CardBox) => {
      const a = boxCentre(box);
      const b = boxCentre(body);
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    if (
      (smallest || rivals.every((rival) => from(owner) < from(rival) + sliver)) &&
      !plates.concat(others, button).some(covers) &&
      !underPot
    )
      continue;
    soft ??= measure(
      '.seat__avatar-img,.seat__cards .seat__card,.seat__bounty,.seat__position-badge,.table-brand'
    );
    const nearest = (walls: CardBox[]) =>
      clearSpot(
        box,
        [
          [...walls, ...hard, ...soft!],
          [...walls, ...hard],
          [...walls, ...plates, ...(protectPot ? pot : [])],
        ],
        canvas,
        scale / 2,
        owner,
        rivals
      );
    const short = (to: CardBox) =>
      to !== box && Math.hypot(to.left - box.left, to.top - box.top) <= box.height * 1.5;
    let spot = nearest([...others, ...button]);
    // A bet does not cross the felt to spare the button: that one gives way.
    if (button.length && !short(spot)) {
      const wrong =
        rivals.some((rival) => from(owner) >= from(rival)) ||
        plates.concat(others).some(covers) ||
        underPot;
      spot = wrong ? nearest(others) : box;
    }
    if (spot !== box) step(bet, spot.left - box.left, spot.top - box.top, scale, phone);
  }
}

/** How every placement pass ends: the bets, then the button around them. */
export function settleTable(scaler: HTMLElement, phone = false): void {
  settleBets(scaler, phone);
  clearDealerButton(scaler, phone);
  if (phone) return;
  for (const bet of scaler.querySelectorAll<HTMLElement>('[data-wager-kind="all-in"]')) {
    const owner = bet.closest('.seat')?.getAttribute('data-player-id');
    const box = bet.getBoundingClientRect();
    if (!owner || !box.width || !box.height) continue;
    const canvas = scaler.getBoundingClientRect();
    puckSpots.set(bet, {
      owner,
      width: canvas.width,
      height: canvas.height,
      anchor: wagerAnchor(box, canvas, tableRenderScale(scaler)),
    });
  }
}
