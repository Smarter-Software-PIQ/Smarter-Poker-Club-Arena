/**
 * Single source of truth for opponent face-down hole-card fan geometry
 * (PokerBros rosette contract, hardened 2026-12-13).
 *
 * Consumed by both `SeatSlot.tsx` (inline `--vh-step-f-base` / `--vh-rot-step`)
 * and `mobileAvatarReservations.ts` (mobile avatar layout reservations), and
 * pinned against `SeatSlot.css` / `SharedTableStage.css` by
 * `tests/villain-hole-cards-stay-outboard-and-compact.law.test.ts`.
 */
export interface VillainFanTuning {
  /** Horizontal slide per card, as a fraction of card width (`--vh-step-f-base`). */
  readonly step: number;
  /** Symmetric per-card splay angle in degrees around `50% 120%` (`--vh-rot-step`). */
  readonly rot: number;
}

/** Canonical height of a closed opponent card as a ratio of `--seat-avatar-size`. */
export const VILLAIN_CARD_AVATAR_RATIO = 0.346;

/** Minimum closed opponent card height in CSS px on normal single-table views. */
export const VILLAIN_CARD_MIN_HEIGHT_PX = 17;

/** Minimum closed opponent card height in CSS px inside compact tiled multi-table cells. */
export const VILLAIN_CARD_COMPACT_TILE_MIN_HEIGHT_PX = 13;

/** Aspect ratio (`width / height`) of closed opponent card backs (`2 / 3`). */
export const VILLAIN_CARD_ASPECT_W_OVER_H = 2 / 3;

/** Base overlap into the outer avatar shoulder for 1–2 card hands (fraction of card width). */
export const VILLAIN_OVERLAP_BASE_W = 0.8;

/** Additional overlap per card above 2 so 4/5/6-card Omaha fans stay inside phone viewports. */
export const VILLAIN_OVERLAP_EXTRA_CARD_W = 0.2;

/**
 * Overlap factor (multiples of `--vh-card-w`) mirroring CSS:
 * `--vh-overlap: calc(var(--vh-card-w) * (0.8 + max(0, var(--vh-n) - 2) * 0.2))`.
 */
export function villainFanOverlapFactor(cardCount: number): number {
  return VILLAIN_OVERLAP_BASE_W + Math.max(0, cardCount - 2) * VILLAIN_OVERLAP_EXTRA_CARD_W;
}

/**
 * Per-card-count horizontal step and splay angle for closed opponent fans.
 * 2-card Hold'em sits tight with gentle 7deg splay; 4/5/6-card Omaha nests
 * tighter horizontally and uses 12deg rotation to separate the backs cleanly.
 */
export const VILLAIN_FAN: Readonly<Record<number, VillainFanTuning>> = Object.freeze({
  1: Object.freeze({ step: 0.3, rot: 0 }),
  2: Object.freeze({ step: 0.3, rot: 7 }),
  3: Object.freeze({ step: 0.18, rot: 10 }),
  4: Object.freeze({ step: 0.14, rot: 12 }),
  5: Object.freeze({ step: 0.13, rot: 12 }),
  6: Object.freeze({ step: 0.12, rot: 12 }),
});
