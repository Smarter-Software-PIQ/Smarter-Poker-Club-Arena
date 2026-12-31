/**
 * CLICK ANY CHIP AMOUNT ON A TABLE TO SWITCH CHIPS / BB, HOLD IT TO PEEK
 *
 * Dan 2026-12-25: "CLICK ANY CHIP STACK ON THE TABLE TO CHANGE IT FROM TOTAL
 * TO BB, AND ALSO THE SAME TO CHANGE IT BACK FROM BB TO ACTUAL TOTALS."
 * Dan 2026-12-24:
 * "HOLD DOWN ANY CHIP AMOUNT ON THE TABLE AND IT INSTANTLY CHANGES ANY CHIPS
 * TO BB'S OR CLICK TO HOLD AGAIN, AND IT CONVERTS INSTANTLY TO TOTAL CHIPS."
 *
 * This owns the gesture only, on every surface that draws a table: the live
 * felt, the tournament dock's average stack and both hand replays. What the
 * press does is the caller's (useChipDisplaySwitch).
 *
 * Why the press is matched by position: the bet chips, action labels and win
 * floats are `pointer-events: none` on purpose, so they are never the target
 * of a touch. Their boxes are read at press time instead, which leaves every
 * existing tap (sit, avatar, pot, cards) exactly as it was.
 *
 * A press is one thing or the other (Dan 2026-12-31). A quick click switches, on
 * release. A hold shows the other unit only while the finger is down and puts it
 * back on release; its closing click does nothing. Either way the click stops
 * here, because the pot has a click of its own that would switch it again.
 *
 * A peek always ends: release, a cancelled touch, the window losing focus, the
 * page being hidden and unmounting all end it. Once it has begun, drifting does
 * not, because a thumb held on glass is never still.
 */
import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { fireVibration } from '../utils/vibrationGate';

/** Shorter than Android's own ~500ms long press, so ours lands first. */
export const CHIP_HOLD_MS = 350;
/** Further than this is a scroll, a swipe or a drag, not a hold. */
export const CHIP_HOLD_SLOP_PX = 10;
/** Finger room around a small figure. */
const CHIP_HOLD_PADDING_PX = 8;

/** Where a table is drawn: the live and shared felt, the replay's felt, the dock. */
export const CHIP_SURFACE_SELECTOR = '.table-scaler, .hr-felt, .tournament-dock';

/** Every element that prints a chip figure in the chosen unit. */
export const CHIP_AMOUNT_SELECTOR = [
  '.seat__stack',
  '.seat__bet-chips[data-wager-kind="chips"]',
  '.seat__action',
  '.seat__stack-delta',
  '.seat__net-win',
  '.pot-display__main',
  '.pot-display__side-pot',
  '.pot-display__total',
  '.tournament-dock__seg--avg',
  '.hr-seat__stack',
  '.hr-felt__pot',
  '.hr-bet',
  '.hr-facing__call',
].join(',');

/** The dock's hide button is stretched over the whole dock, so it lies on top of
    the average stack: there the figure wins, and only the figure itself. */
const PAINTED_OVER_SELECTOR = '[role="button"], .tournament-dock__line--toggle';

/** A press that starts on one of these belongs to that control, not to us. */
const OWN_GESTURE_SELECTOR =
  'button:not(.tournament-dock__line--toggle), input, textarea, select, a[href], [role="slider"], [role="dialog"], .seat__cards--hero';

/** A table drawn as a tile: any press on it opens that table. */
const TILE_SELECTOR = '.multi-table-grid__cell:not(.multi-table-grid__cell--interactive)';

/** Is there a printed chip figure under this point of the felt? */
export function chipAmountAt(felt: Element, target: Element, x: number, y: number): boolean {
  // Only a control ON the felt: a replay is itself inside a dialog.
  const own = target.closest(OWN_GESTURE_SELECTOR);
  if (own && felt.contains(own)) return false;
  // An avatar keeps its whole face: beside one, only the figure itself counts.
  const pad = target.closest(PAINTED_OVER_SELECTOR) ? 0 : CHIP_HOLD_PADDING_PX;
  for (const el of felt.querySelectorAll(CHIP_AMOUNT_SELECTOR)) {
    // "Fold", "Check" and a pending "..." print no amount.
    if (!/\d/.test(el.textContent ?? '') || el.closest('[inert]')) continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    if (
      x >= box.left - pad &&
      x <= box.right + pad &&
      y >= box.top - pad &&
      y <= box.bottom + pad
    ) {
      return true;
    }
  }
  return false;
}

export interface ChipPress {
  x: number;
  y: number;
}

/** Capture handlers for the table root: `onSwitch` once per click, `onPeek` around a hold. */
export function useHoldToSwitchChipDisplay(
  onSwitch: (press: ChipPress) => void,
  onPeek: (peeking: boolean) => void
) {
  const onSwitchRef = useRef(onSwitch);
  onSwitchRef.current = onSwitch;
  const onPeekRef = useRef(onPeek);
  onPeekRef.current = onPeek;
  /** Tears down the press in progress; null when nothing is held. */
  const releaseRef = useRef<(() => void) | null>(null);
  /** This press was a peek: its click and menu are spent. */
  const spentRef = useRef(false);
  /** The press that began on a figure and is not a drag: its click is ours. */
  const pressRef = useRef<Event | null>(null);

  useEffect(() => () => releaseRef.current?.(), []);

  const onPointerDownCapture = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const alreadyHolding = releaseRef.current !== null;
    releaseRef.current?.();
    spentRef.current = false;
    pressRef.current = null;
    // A second finger is a pinch, and only the main button holds.
    if (alreadyHolding || !e.isPrimary || e.button !== 0) return;

    const target = e.target;
    if (!(target instanceof Element) || target.closest(TILE_SELECTOR)) return;
    // Scoped by DOM, not by React tree: a portalled modal bubbles here too.
    // A shared replay's table takes no pointer events of its own, so there the
    // press lands on the box around it.
    const felt =
      target.closest(CHIP_SURFACE_SELECTOR) ?? target.querySelector(CHIP_SURFACE_SELECTOR);
    if (!felt || !e.currentTarget.contains(felt)) return;
    const { clientX, clientY, pointerId } = e;
    // An open bet-sizing panel takes the first press on the felt to close itself
    // (ActionPanel), after this handler has run. It says so with preventDefault,
    // and a press it took switches nothing.
    const press = e.nativeEvent;
    if (!chipAmountAt(felt, target, clientX, clientY)) return;

    let peeking = false;
    const release = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
      releaseRef.current = null;
      if (peeking) onPeekRef.current(false);
    };
    const onMove = (ev: PointerEvent) => {
      if (
        !peeking &&
        ev.pointerId === pointerId &&
        Math.hypot(ev.clientX - clientX, ev.clientY - clientY) > CHIP_HOLD_SLOP_PX
      ) {
        pressRef.current = null;
        release();
      }
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) release();
    };
    const timer = setTimeout(() => {
      if (press.defaultPrevented) return release();
      pressRef.current = null;
      spentRef.current = true;
      peeking = true;
      fireVibration(10);
      onPeekRef.current(true);
    }, CHIP_HOLD_MS);

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    releaseRef.current = release;
    pressRef.current = press;
  }, []);

  const onClickCapture = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    // detail 0 is a keyboard or scripted click, never the end of a press.
    if (e.detail === 0) return;
    const press = pressRef.current;
    if (!press && !spentRef.current) return;
    pressRef.current = null;
    spentRef.current = false;
    e.preventDefault();
    e.stopPropagation();
    if (press && !press.defaultPrevented) onSwitchRef.current({ x: e.clientX, y: e.clientY });
  }, []);

  const onContextMenuCapture = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    // Android raises this from the same long press; on a seat it opens a note.
    if (!spentRef.current && !releaseRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  }, []);

  return { onPointerDownCapture, onClickCapture, onContextMenuCapture };
}
