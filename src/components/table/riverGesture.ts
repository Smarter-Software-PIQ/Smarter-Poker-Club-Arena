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
