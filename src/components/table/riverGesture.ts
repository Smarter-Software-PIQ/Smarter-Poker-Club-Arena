/**
 * How far a drag must travel, as a fraction of the card's own width, to be
 * face up (--rs-drag = 1). Under a card width the whole squeeze fits under a
 * thumb without leaving the card, which is what a squeeze feels like.
 */
export const SQUEEZE_DRAG_TRAVEL = 0.9;
/** --rs-drag at which letting go opens the card instead of springing it flat. */
export const SQUEEZE_RELEASE_THRESHOLD = 0.6;

/** Pointer travel -> --rs-drag, clamped. Exported so the arithmetic is pinned. */
export function squeezeDragProgress(dx: number, _dy: number, cardWidth: number): number {
  const travel = Math.max(1, cardWidth * SQUEEZE_DRAG_TRAVEL);
  // Vertical thumb drift must not reveal more of the rank. Moving left
  // returns the fold towards its starting edge, including past the origin.
  const p = dx / travel;
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

// Require substantial horizontal travel, a short real gesture and forward
// motion at lift. A jitter, vertical scroll, pause or reversal is not a flick.
export function finishesRiverSwipe(
  dx: number,
  dy: number,
  width: number,
  elapsed: number,
  sinceForward: number
) {
  return (
    width > 0 &&
    elapsed >= 24 &&
    elapsed <= 210 &&
    sinceForward >= 0 &&
    sinceForward <= 60 &&
    dx >= Math.max(32, width * 0.35) &&
    dx > Math.abs(dy) * 1.5 &&
    dx / elapsed >= 0.65
  );
}

// Track physical travel independently from the selected visual speed. Vertical
// motion bends the paper but can't uncover ranks or earn a flick on its own.
type Point = Pick<PointerEvent, 'clientX' | 'clientY' | 'timeStamp' | 'pointerId'>;
export function startRiverGesture(
  down: Point,
  box: Pick<DOMRect, 'top' | 'height'>,
  width: number,
  right: boolean,
  speed?: 'Quick' | 'Standard' | 'Dramatic' | 'Instant'
) {
  // Only retain numbers, never the React event or its target.
  const { clientX: x, clientY: y, timeStamp: start, pointerId: id } = down;
  const contact = (py: number) =>
    box.height > 0 ? Math.max(0, Math.min(1, (py - box.top) / box.height)) : 0.5;
  let peak = 0,
    forward = start,
    last = 0,
    previous = start;
  let reversed = false,
    moved = false;
  const motion = {
    id,
    progress: 0,
    tilt: 0,
    velocity: 0,
    contact: contact(y),
    sample(ev: Point) {
      const dy = ev.clientY - y;
      const dx = (ev.clientX - x) * (right ? -1 : 1);
      const dt = ev.timeStamp - previous;
      if (Math.hypot(dx, dy) > 4) moved = true;
      // Accumulate tiny backward steps on high refresh displays. Testing
      // one sample at a time misclassified smooth reversals as flicks.
      peak = Math.max(peak, dx);
      if (peak - dx > 3) reversed = true;
      if (dx > last) forward = ev.timeStamp;
      if (dt > 0) {
        const speed = Math.min(1, (Math.abs(dx - last) * 160) / (dt * Math.max(1, width)));
        motion.velocity += (speed - motion.velocity) * (1 - Math.exp(-dt / 32));
      }
      previous = ev.timeStamp;
      last = dx;
      const travel = squeezeDragProgress(dx, dy, width);
      motion.progress =
        speed === 'Dramatic'
          ? travel ** 1.45
          : speed === 'Quick'
            ? Math.min(1, travel * 1.25)
            : travel;
      motion.tilt = Math.max(-1, Math.min(1, dy / Math.max(1, width)));
      motion.contact = contact(ev.clientY);
    },
    shouldOpen(ev: Point) {
      const elapsed = ev.timeStamp - start;
      if (!moved) return elapsed >= 0 && elapsed < 500;
      const dy = ev.clientY - y;
      if (Math.abs(dy) > last * 2) return false;
      return (
        motion.progress >= SQUEEZE_RELEASE_THRESHOLD ||
        (!reversed && finishesRiverSwipe(last, dy, width, elapsed, ev.timeStamp - forward))
      );
    },
  };
  return motion;
}
