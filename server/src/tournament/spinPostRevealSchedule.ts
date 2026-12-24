/**
 * WHEN THE TWO POST-REVEAL BEATS OF A SPIN FIRE (2026-12-22).
 *
 * After the wheel the chips are shown, then the first button is drawn, then
 * the engine deals. The deal instant is the one number the engine is actually
 * held to, so both beats are measured BACK from it:
 *
 *   dealAt - CHIP_DROP_MS - BUTTON_DRAW_MS   spin_chips
 *   dealAt - BUTTON_DRAW_MS                  spin_button (the draw)
 *   dealAt                                   the hold expires and the engine deals
 *
 * They used to be measured forward from `revealAt + spinRevealTotalMs()`. On
 * the stamped-anchor path `revealAt` is the payment anchor plus the lead-in
 * and the hold is the anchor plus the whole sequence, which already contains
 * the lead-in, so the draw was scheduled one lead-in late: after the hold had
 * released. Hand one was dealt on the lowest seat and the late draw moved the
 * button on hand two (TheSpinButtonIsDrawnBeforeTheFirstDeal.law.test.ts).
 */
import { SPIN_REVEAL, spinPostRevealMs } from '../config/spinSpec.js';

export function spinPostRevealSchedule(dealAtMs: number): { chipsAt: number; buttonAt: number } {
  return {
    chipsAt: dealAtMs - spinPostRevealMs(),
    buttonAt: dealAtMs - SPIN_REVEAL.BUTTON_DRAW_MS,
  };
}
