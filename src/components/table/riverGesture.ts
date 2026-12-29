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
