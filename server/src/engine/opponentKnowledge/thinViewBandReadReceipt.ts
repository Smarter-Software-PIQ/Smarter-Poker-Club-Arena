/**
 * holdemThinViewBandReadsThePlatformRecord (default OFF; memread28, 2026-12-24; bars memread28/BARS-PLATFORM-BAND.md):
 * the per-hand receipt mark of the band read that came from the platform's row. No imports, so HorseMind and HorseLogic
 * can share it without a cycle. Telemetry only: the mark never feeds an action.
 */

let mark: { read: boolean; moved: boolean } | null = null;

/** A decision with the option on starts (HorseLogic, where the read options are set). */
export function armThinViewBandRead(): void {
  mark = { read: false, moved: false };
}

/**
 * The band read of one opponent took its two rates from the platform's row (the own row held under 8 hands);
 * `moved`: a rate crossed one of the live rule's thresholds, so the band differs from the default.
 */
export function noteThinViewBandRead(moved: boolean): void {
  if (!mark) return;
  mark.read = true;
  if (moved) mark.moved = true;
}

/** The mark of the decision just made, cleared by the take (HorseLogic, outermost decision only). */
export function takeThinViewBandRead(): { read: boolean; moved: boolean } | null {
  const m = mark;
  mark = null;
  return m;
}
