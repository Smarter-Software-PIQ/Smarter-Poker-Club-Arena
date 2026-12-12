/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP WIDESCREEN LANDSCAPE OVAL GEOMETRY & LEFT-WING DOCK ELIGIBILITY
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Strictly opt-in (`desktopPrefs.landscapeMode === true`) horizontal oval seat
 * rings for wide desktop viewports (>= 1100x600, single-table mode). Leaves all
 * portrait rings in `src/lib/tableSeatGeometry.ts` and `FELT_WINDOW` in
 * `src/components/table/tableGeometry.ts` 100% untouched.
 *
 * Every ring places Hero at index 0 (bottom-center { x: 50, y: 92 }) and keeps
 * every opponent well outside the centered community-board band so 2-max through
 * 10-max desktop tables spread horizontally across widescreen monitors.
 */

export interface LandscapeSeatPos {
  readonly x: number;
  readonly y: number;
}

export const DESKTOP_LANDSCAPE_MIN_W = 1100;
export const DESKTOP_LANDSCAPE_MIN_H = 600;
export const DESKTOP_LEFT_DOCK_MIN_W = 1440;
export const DESKTOP_LEFT_DOCK_MIN_H = 640;

export function shouldUseDesktopLandscape(input: {
  enabled: boolean;
  viewportWidth: number;
  viewportHeight: number;
  isMultiTable: boolean;
}): boolean {
  if (!input.enabled || input.isMultiTable) return false;
  return (
    Number.isFinite(input.viewportWidth) &&
    Number.isFinite(input.viewportHeight) &&
    input.viewportWidth >= DESKTOP_LANDSCAPE_MIN_W &&
    input.viewportHeight >= DESKTOP_LANDSCAPE_MIN_H
  );
}

export function shouldShowDesktopLeftDock(input: {
  open: boolean;
  viewportWidth: number;
  viewportHeight: number;
  isMultiTable: boolean;
}): boolean {
  if (!input.open || input.isMultiTable) return false;
  return (
    Number.isFinite(input.viewportWidth) &&
    Number.isFinite(input.viewportHeight) &&
    input.viewportWidth >= DESKTOP_LEFT_DOCK_MIN_W &&
    input.viewportHeight >= DESKTOP_LEFT_DOCK_MIN_H
  );
}

export const LANDSCAPE_SEAT_LAYOUTS: Record<number, readonly LandscapeSeatPos[]> = {
  2: [
    { x: 50, y: 92 },
    { x: 50, y: 10 },
  ],
  3: [
    { x: 50, y: 92 },
    { x: 18, y: 24 },
    { x: 82, y: 24 },
  ],
  4: [
    { x: 50, y: 92 },
    { x: 10, y: 50 },
    { x: 50, y: 10 },
    { x: 90, y: 50 },
  ],
  5: [
    { x: 50, y: 92 },
    { x: 11, y: 66 },
    { x: 22, y: 16 },
    { x: 78, y: 16 },
    { x: 89, y: 66 },
  ],
  6: [
    { x: 50, y: 92 },
    { x: 11, y: 68 },
    { x: 14, y: 24 },
    { x: 50, y: 9 },
    { x: 86, y: 24 },
    { x: 89, y: 68 },
  ],
  7: [
    { x: 50, y: 92 },
    { x: 14, y: 74 },
    { x: 9, y: 36 },
    { x: 32, y: 10 },
    { x: 68, y: 10 },
    { x: 91, y: 36 },
    { x: 86, y: 74 },
  ],
  8: [
    { x: 50, y: 92 },
    { x: 16, y: 78 },
    { x: 9, y: 44 },
    { x: 24, y: 12 },
    { x: 50, y: 8 },
    { x: 76, y: 12 },
    { x: 91, y: 44 },
    { x: 84, y: 78 },
  ],
  9: [
    { x: 50, y: 92 },
    { x: 18, y: 80 },
    { x: 9, y: 54 },
    { x: 16, y: 20 },
    { x: 38, y: 9 },
    { x: 62, y: 9 },
    { x: 84, y: 20 },
    { x: 91, y: 54 },
    { x: 82, y: 80 },
  ],
  10: [
    { x: 50, y: 92 },
    { x: 20, y: 82 },
    { x: 9, y: 60 },
    { x: 11, y: 28 },
    { x: 30, y: 10 },
    { x: 50, y: 8 },
    { x: 70, y: 10 },
    { x: 89, y: 28 },
    { x: 91, y: 60 },
    { x: 80, y: 82 },
  ],
};

export function landscapeSeatLayoutFor(ringSize: number): { x: number; y: number }[] {
  const safe = Number.isFinite(ringSize) && ringSize > 0 ? ringSize : 6;
  const clamped = Math.max(2, Math.min(10, Math.round(safe)));
  const ring = LANDSCAPE_SEAT_LAYOUTS[clamped] ?? LANDSCAPE_SEAT_LAYOUTS[6];
  return ring.map((p) => ({ x: p.x, y: p.y }));
}
