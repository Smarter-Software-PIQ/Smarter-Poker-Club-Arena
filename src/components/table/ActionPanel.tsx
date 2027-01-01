import { useFitText } from '../lobby/game-cards/useFitText';
/**
 * CLUB ARENA — Action Panel Component (Premium PokerBros-Style)
 * Large action buttons: Fold (red), Check/Call (green), Raise (amber/gold)
 * Professional layout with raise mode sub-panel, slider, and presets
 * PokerBros specs: 70-80px buttons, 16px radius, premium polish with glows and gradients
 */

import { memo, useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { haptic } from '../../services/SoundService';
import { TapHaptic } from '../haptics/TapHaptic';
import '../../styles/table-design-tokens.css';
import './ActionPanel.css';
import { cutTo, formatBigBlinds, formatExactBigBlinds, formatTableChips } from '../../utils/format';
import {
  ACTION_CONTROLLER_COLORS,
  normalizeActionController,
  type ActionControllerSettings,
} from '../../lib/actionController';
import { isTurnFocusGuardActive } from '../../lib/desktopMultiTable';
import { KEYBOARD_OWNER_SELECTOR } from '../../lib/actionLane';
import './ActionController.css';

interface ActionPanelProps {
  controllerSettings?: ActionControllerSettings;
  maxPlayers?: number;
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  canRaise: boolean;
  canAllIn: boolean;
  callAmount: number;
  minRaise: number;
  maxRaise: number;
  /**
   * Dan 2026-08-18 (PLO bug): the raise-TO amount that actually puts hero
   * all-in (stack + own bet). In NO-LIMIT this equals maxRaise, so behaviour
   * is unchanged. In POT-LIMIT maxRaise is the POT CAP — betting the pot is
   * the largest LEGAL raise but is emphatically NOT all-in, and treating the
   * two as equal is what made "bet pot" shove the whole stack.
   */
  allInTo?: number;
  pot: number;
  bigBlind: number;
  /**
   * The table's SMALL blind. Dan 2026-08-23 (item 9): "the bet slider should go
   * up in smaller increments, it snap goes to the next BB amount instead of
   * allowing the user to choose an amount inbetween the blinds."
   *
   * The slider used to step by a whole big blind, so on a 1/2 table it could
   * only ever produce 12, 14, 16 - every amount between the blinds was
   * unreachable by drag. The step is now the table's own chip unit, and the
   * small blind IS that unit by definition: it is the smallest amount this
   * table ever forces onto the felt, so every multiple of it is an amount a
   * player can actually make.
   *
   * Optional because the panel can derive it: for every standard structure the
   * small blind is half the big blind, which is the fallback. Pass it when the
   * structure is not half (2/5, 3/6) so the grid is exact rather than close.
   */
  smallBlind?: number;
  shoveOrFold?: boolean;
  onAction: (action: 'fold' | 'check' | 'call' | 'raise' | 'allin', amount?: number) => void;
  isMyTurn?: boolean;
  /**
   * 2026-09-04 (disconnect audit item 6): true while the engine socket is not
   * connected. The panel is drawn from the last snapshot, which may be a
   * street old; the buttons stay live (the HTTP action path is a second
   * transport and the server is the authority on whose turn it is) but they
   * are marked so a tap is an informed one, and the row says why.
   */
  connectionStale?: boolean;
  showPotOdds?: boolean;
  /**
   * @deprecated Ignored. Dan 2026-11-19 superseded the 2026-08-19 "accept the
   * action" rule: ALL-IN ALWAYS TAKES TWO ACTIONS, for every player, so it is
   * no longer a setting. Either the slider goes all the way up and the player
   * taps All In, or the ALL IN button is tapped and then confirmed. Accepted
   * so callers still passing it do not break.
   */
  confirmAllIn?: boolean;
  /**
   * Keyboard all-in (the A key). A nonce: each bump is one press. It is NEVER
   * a shove on its own (Dan 2026-11-19, "two actions for all in, never just
   * one"). The first press puts the slider at the top (or arms the ALL IN
   * button when there is no slider); the second press confirms.
   */
  allInIntent?: number;
  showBetSizePresets?: boolean;
  /** Phase 2 T1-02 hint — drives preflop 2X/3X/4X/5X presets vs postflop fraction presets. */
  isPreflop?: boolean;
  /** True for PLO4/5/6, so the preset row always offers RAISE POT. */
  isPotLimit?: boolean;
  /**
   * THE SMALLEST AMOUNT THIS TABLE CAN WAGER AT ALL (2026-09-12).
   *
   * Not the same question as `smallestChip`, which is the DENOMINATION the
   * derived sizings snap to. This is the indivisible unit underneath it: a
   * cent for chips, a whole Diamond at a Diamond table. The engine refuses a
   * fractional Diamond outright - `HandController.performAction` returns false
   * on a non-integer amount for a Diamond asset - and a button whose value the
   * engine will not accept is a button that does nothing when you press it.
   *
   * Two things were doing exactly that before this prop existed. The MULTIPLES
   * row carries 2.5X and 3.5X, and two and a half times an odd bet is a half.
   * And the default grid is `bigBlind / 2`, which on three rungs of the
   * Diamond stake ladder - 10/25, 200/500, 1000/2500 - is itself a half, so
   * POT and every postflop fraction snapped onto a grid the table cannot pay.
   *
   * Defaults to a cent, which is what every chip table has always used, so the
   * chip path is unchanged by construction.
   */
  unit?: number;
  /**
   * True for the fixed-limit games (FLH, FLO8), where the street has exactly
   * one legal wager and `minRaise === maxRaise`. The sizing panel is skipped
   * entirely — there is nothing to size — and the button shows the amount.
   * 2026-08-23.
   */
  isFixedLimit?: boolean;
  /**
   * Highest bet on the CURRENT street (server-authoritative `currentBet`), as a

   * raise-TO absolute. Required for the multiplier presets to mean anything
   * when hero is facing a bet: "3X" against an open to 15 is a raise to 45, not
   * to 3 big blinds. Defaults to 0 (unopened pot) -> multipliers fall back to
   * the big blind, which is the correct baseline for an opening raise.
   */
  currentBet?: number;
  /**
   * Keyboard entry point into raise mode.
   *
   * The documented F / C / R / A shortcuts and the 1/2/3/4 bet-preset keys used
   * to call `setShowRaiseSlider(true)` in TablePage — state that NOTHING
   * rendered. Pressing R on hero's turn therefore did nothing visible, and
   * worse, `showRaiseSlider` fed TablePage's `isModalOpen`, which disables the
   * whole keyboard handler: the key that appeared to do nothing also silently
   * killed F, C and A until Escape. This panel owns the sizing UI, so the
   * hotkeys have to arrive here.
   *
   * Bump `nonce` to act. `open: true` enters raise mode; pass `amount` to
   * preselect a size (the pot-fraction preset keys), clamped to the legal range.
   * `open: false` leaves it — the parent closes the panel on fold/check/call and
   * on Escape. A nonce rather than a plain boolean so pressing the same preset
   * twice re-opens the panel.
   */
  raiseIntent?: { nonce: number; open: boolean; amount?: number; presetIndex?: number };
  /**
   * @deprecated Dan 2026-08-27: "there should be a slider located on the right,
   * that slides up and down (NEVER SIDE TO SIDE)."
   *
   * There is no horizontal slider any more, so there is nothing for this to
   * switch between. It is accepted and IGNORED so that a caller still passing
   * it does not break — exactly as `confirmAllIn` above.
   *
   * WHY THE SWITCH HAD TO GO RATHER THAN JUST DEFAULT TO TRUE. A horizontal
   * drag on a phone is the same gesture as the table-switch swipe, so the two
   * fight and the swipe usually wins — Dan 2026-08-26: "when it's on its side,
   * it auto slides to the next page." A prop that can still produce that
   * control is a prop that will eventually produce it. The rail is now the
   * only sizing control the panel has, at every width.
   */
  verticalSlider?: boolean;
  /**
   * Tournament seat: the slider steps by the level's chip unit (the small
   * blind) instead of the cash tables' whole dollar. See sliderUnitFor.
   */
  isTournament?: boolean;
  /**
   * Dan 2026-08-25 (binding): "tournaments and cash games should ALWAYS be
   * defaulted to actual totals unless the user changes the setting to BB.
   * Enforce that rule and functionality."
   *
   * This panel used to print big blinds unconditionally — the sub-label under
   * the bet amount and both slider cap figures were BB whatever the player had
   * chosen — so a table whose every other number was chips still handed the
   * player "26BB / 4BB" on the control they actually bet with.
   *
   * This is the SAME user setting the seats and the pot read
   * (`user_table_settings.show_stack_in_bb`, default false). Off = chips
   * everywhere, which is the default and the rule. It is a prop rather than a
   * hook read so this component stays presentational and unit-testable.
   */
  showStackInBB?: boolean;
  /**
   * The big blind the felt PRINTS against: the same figure as the seats and
   * the pot, 0 while the table's blinds are not yet known (Dan 2026-10-24).
   * `bigBlind` above keeps driving the slider grid and raise sizing, which
   * need a working number; this one only decides what a BB label says, so
   * the Call button never reads "15 BB" against a guessed blind while the
   * seats beside it are still in chips. Defaults to `bigBlind`.
   */
  displayBigBlind?: number;
  /** Diamonds, not chips, are what a bet here is made of. A word on the bet box. */
  isDiamondTable?: boolean;
  /** See lib/effectiveStack. Shown while a bet is being sized on a phone. */
  effectiveStack?: number | null;
  /**
   * Fired with `true` while the bet/raise sizing overlay is open and `false`
   * the moment it closes or the panel unmounts. The overlay is tall and fixed,
   * so the table's bottom-left HUD corner stands inside it; TablePage uses
   * this to UNMOUNT that corner rather than trusting a cascade to keep it from
   * painting (Dan 2026-11-09, the time bank bleeding through the slider). The
   * callback is a dependency of the effect that fires it, so pass a stable
   * reference.
   */
  onRaiseModeChange?: (open: boolean) => void;
  /** Whether this table pane is the focused/active table (gates global Enter/Esc/digit capture). */
  isActive?: boolean;
  /** Desktop multi-tabling anti-misclick guard (250ms absorption after turn
   *  arrival or pane focus switch so rapid clicks never hit the wrong table). */
  focusGuardEnabled?: boolean;
  /** Monotonic counter bumped when this table pane receives focus. */
  focusActivationKey?: number;
  /** Optional parent-owned timestamp when the focus/turn guard was armed (covers conditional mount on turn arrival). */
  focusGuardArmedAtMs?: number | null;
  /** Optional custom desktop hotkey badge labels (defaults F / C / R / A). */
  hotkeyLabels?: Partial<{ fold: string; call: string; raise: string; allIn: string }>;
  /** Hero's remaining stack for desktop SPR readout when showPotOdds is enabled. */
  heroStack?: number;
  /** Desktop table-fit eligibility (true on >= 769px desktop and 481..768px split-screen). */
  isDesktopEligible?: boolean;
  /** Wave 2 Lightning guard: when true and Check is free, Fold prompts a 1-tap inline guard first. */
  confirmFreeCheckFold?: boolean;
  /** Wave 3: keyboard Fold nonce so desktop F key obeys confirmFreeCheckFold just like the button. */
  foldIntent?: number;
  /** Wave 3: hand/street key that resets any stale free-check fold guard on hand or street transitions. */
  actionTurnKey?: string;
}

export const WHEEL_STEP_THRESHOLD_PX = 24;

/**
 * Normalize mouse-wheel & trackpad deltas across Chrome/Safari (pixels),
 * Firefox (DOM_DELTA_LINE = 1), page scrolling (DOM_DELTA_PAGE = 2), and
 * OS Shift+wheel horizontal deltaX translation.
 */
export function normalizeWheelDeltaPx(
  deltaY: number,
  deltaX: number,
  deltaMode: number,
  shiftKey: boolean
): number {
  const raw = deltaY !== 0 ? deltaY : shiftKey ? deltaX : 0;
  if (!Number.isFinite(raw) || raw === 0) return 0;
  if (deltaMode === 1) return raw * 16; // DOM_DELTA_LINE (Firefox default)
  if (deltaMode === 2) return raw * 400; // DOM_DELTA_PAGE
  return raw;
}

function ControllerLabel({ text }: { text: string }) {
  const ref = useFitText<HTMLSpanElement>(text, 1, 0.2);
  return (
    <span ref={ref} className="action-controller-label">
      {text}
    </span>
  );
}

// Dan 2026-08-28: bet/raise amounts are never abbreviated — see
// formatTableChips. A player cannot size a raise off "1.5K".
function formatChips(amount: number): string {
  return formatTableChips(amount);
}

/**
 * Round bet amount to proper chip increments — no fractional bets like 5.208.
 * Uses smallest chip = smallBlind (e.g. $1 for 1/2 game).
 * Ensures result is always >= min and <= max.
 */
function roundToChip(amount: number, smallestChip: number, min: number, max: number): number {
  if (smallestChip <= 0) smallestChip = 1;
  const rounded = Math.round(amount / smallestChip) * smallestChip;
  const clean = Math.round(rounded * 100) / 100;
  return Math.max(min, Math.min(max, clean));
}

/**
 * A slider position budget. Beyond this the step is doubled: a range of a
 * million chips at 1-chip resolution is not finer control, it is a control
 * whose every pixel spans forty values, and it makes the arrow keys useless.
 * Two thousand is already far more positions than a phone has pixels, so this
 * only ever engages on tournament-sized ranges.
 */
/**
 * How long an armed ALL IN stays armed waiting for its confirming tap (Dan
 * 2026-11-19: all-in is always two actions). Long enough to confirm on a
 * phone, short enough that a stray tap much later is not a shove.
 */
export const ALL_IN_ARM_MS = 4000;

export const MAX_SLIDER_POSITIONS = 2000;

/**
 * The drag increment for the bet slider.
 *
 * WHY THIS EXISTS (Dan 2026-08-23, item 9). The slider was
 * `step={bigBlind || 1}`, anchored at `min={minRaise}`, so `<input
 * type="range">` could only ever emit `minRaise + n * bigBlind`. On a 1/2
 * table with min-raise 12 that is 12, 14, 16, 18 - 13 and 15 did not exist as
 * far as the drag was concerned, which is exactly what Dan saw as "it snap
 * goes to the next BB amount". At 0.25/0.50 stakes it was worse: a 0.50 step
 * across a 60-chip range gave 120 positions where the table's own chips allow
 * four times that.
 *
 * The step is the table's chip unit (the small blind), doubled while the range
 * would otherwise blow past MAX_SLIDER_POSITIONS. Doubling rather than
 * arbitrary scaling keeps every step a whole number of chips, so a coarsened
 * step still lands on amounts the table can make.
 *
 * LEGALITY: the engine imposes NO granularity rule. `validateAction` in
 * server/src/engine/PokerEngine.ts checks only `raiseAmount >= minRaise` and
 * `amount <= maxRaiseTo` (plus the pot-limit ceiling), each with a half-cent
 * tolerance. So any cent-resolution value inside [minRaise, maxRaise] is
 * accepted - the step is a usability choice, not a legality one, and the
 * type-in field is what covers the amounts between two steps.
 */
/**
 * The slider's travel unit, before the position-budget coarsening.
 *
 * Dan 2026-08-26: "in cash games it should go out by DOLLARS one at a time;
 * in tournaments same functionality, just scaled per chip depth."
 *
 * Cash tables whose big blind is at least a dollar therefore step by exactly
 * 1 - drag one notch, bet one more dollar. Sub-dollar cash stakes keep the
 * chip grid (a whole-dollar step across a 0.05/0.10 pot would leave the
 * slider two positions). Tournaments keep the small blind as the unit: it IS
 * the smallest chip in play and it grows with the levels, which is what
 * "scaled per chip depth" means - a 100/200 level steps by 100, not by 1.
 */
export function sliderUnitFor(
  isTournament: boolean,
  bigBlind: number,
  smallestChip: number
): number {
  if (!isTournament && bigBlind >= 1) return 1;
  return smallestChip > 0 ? smallestChip : 0.01;
}

export function betSliderStep(minRaise: number, maxRaise: number, smallestChip: number): number {
  const chip = smallestChip > 0 ? smallestChip : 0.01;
  const range = maxRaise - minRaise;
  if (!(range > 0)) return chip;
  let step = chip;
  while (range / step > MAX_SLIDER_POSITIONS) step *= 2;
  return Math.round(step * 100) / 100;
}

/**
 * Keep a typed bet amount to something that can be a bet.
 *
 * Dan 2026-08-23: "there should also be an area to click and type if a user
 * wants a very specific amount." A raw text input accepts "12e5", "--3" and
 * "1.2.3", and `Number('12e5')` is 1,200,000 - a silent shove. Filtering as
 * the user types means the field can never HOLD a value that would surprise
 * them on commit, rather than swallowing it afterwards.
 *
 * Comma is accepted and normalised to a point (EU keypads emit it). At most
 * two decimals, because the engine's chips are whole cents.
 */
export function sanitizeAmountDraft(raw: string, allowDecimal = true): string {
  if (!allowDecimal) {
    return raw.replace(/[^0-9]/g, '');
  }
  const stripped = raw.replace(/[^0-9.,]/g, '').replace(/,/g, '.');
  const firstDot = stripped.indexOf('.');
  if (firstDot === -1) return stripped;
  const whole = stripped.slice(0, firstDot);
  const frac = stripped
    .slice(firstDot + 1)
    .replace(/\./g, '')
    .slice(0, 2);
  return `${whole}.${frac}`;
}

export interface RaisePreset {
  label: string;
  /** Pre-round, pre-clamp value. Kept for debugging and tests. */
  raw: number;
  /** The amount the button actually raises TO. */
  value: number;
  /** True when the ceiling, not the sizing rule, decided this value. */
  cappedByMax: boolean;
}

export interface RaisePresetInput {
  preflopPresets?: number[];
  postflopPresets?: number[];
  isPreflop: boolean;
  bigBlind: number;
  /** Highest bet on the current street, as a raise-TO absolute. */
  currentBet: number;
  /** What hero still owes to call. */
  callAmount: number;
  /** Pot in the middle, EXCLUDING hero's outstanding call. */
  pot: number;
  /** Minimum legal raise-TO. */
  minRaise: number;
  /**
   * Maximum legal raise-TO. The caller already makes this game-correct: in
   * pot-limit it is the pot cap, in no-limit it is hero's all-in. Presets must
   * never exceed it, and must never independently invent a different ceiling.
   */
  maxRaise: number;
  /**
   * True for the pot-limit games (PLO4/5/6). Dan 2026-08-19, bug list item 4b:
   * "PLO must always have a RAISE POT button" - it was missing preflop.
   */
  isPotLimit?: boolean;
  /**
   * The table's chip granularity — the smallest amount that can actually be
   * wagered. Dan 2026-08-21 (item 9): "it must identify which game stakes it's
   * at." Presets that are NOT exact multiples (POT and the postflop fractions)
   * snap to this grid, so a 1.5K/3K game offers 4,500 rather than 4,501 and a
   * 0.5/1 game offers 3.5 rather than 4. Defaults to the small blind.
   */
  smallestChip?: number;
  /** The indivisible unit; see the prop of the same name on the panel. */
  unit?: number;
}

/**
 * The pot-sized raise-TO: call the outstanding bet, then raise by the pot as it
 * stands after that call.
 *
 *   raiseTo = currentBet + (pot + callAmount)
 *
 * `pot` excludes hero's own outstanding call, so `pot + callAmount` is the pot
 * hero would be raising into. This is the single definition of a pot-sized
 * raise on the client; `TablePage` uses it for the pot-limit ceiling and the
 * POT preset uses it for its amount, so the button and the cap can never drift
 * apart.
 */
export function potSizedRaiseTo(currentBet: number, pot: number, callAmount: number): number {
  return currentBet + pot + callAmount;
}

/**
 * Bet-size preset buttons.
 *
 * Dan 2026-08-19, two rules the previous implementation broke:
 *
 *   (7) "4X/3X/2X raises must be multiples of the last bet, or the BB if not
 *       facing action."  The baseline is `max(currentBet, bigBlind)` - facing
 *       an open to 15, 3X is a raise TO 45; unopened, 3X is 3 big blinds.
 *
 *  (14) "3X/4X/5X raises must round to the next whole number without exceeding
 *       the pot."  SUPERSEDED 2026-08-21 by item 9 below: a button labelled 3X
 *       has to raise exactly 3X, and on a table whose chips are not whole
 *       numbers those two rules cannot both hold. Exactness wins for the NX
 *       buttons; the derived sizings (POT, fractions) snap to the chip grid.
 *
 *       The "without exceeding the pot" half is enforced by `maxRaise`, which
 *       the caller already sets to the pot cap in pot-limit games. Presets
 *       deliberately do NOT impose a pot ceiling of their own: in no-limit a
 *       4X open is a normal bet that has nothing to do with the pot, and
 *       capping it there would collapse 2X/3X/4X/5X onto one number preflop -
 *       the exact dead-buttons bug fixed in August. The ceiling is floored to a
 *       whole number first, so ceiling a preset can never push it past the cap.
 *
 *  (4b) "PLO must always have a RAISE POT button" - it was missing preflop.
 *       Preflop offered 2X/3X/4X/5X and nothing else, so in a pot-limit game
 *       the one sizing that defines the game had no button. In pot-limit the
 *       fourth preset is now POT rather than 5X, which also removes a dead
 *       button: with maxRaise set to the pot cap, 4X and 5X both clamped to
 *       that same cap, so 5X was already an unlabelled POT.
 */
export function computeRaisePresets(input: RaisePresetInput): RaisePreset[] {
  const {
    isPreflop,
    bigBlind,
    currentBet,
    callAmount,
    pot,
    minRaise,
    maxRaise,
    isPotLimit,
    smallestChip,
    unit: unitInput,
  } = input;

  /**
   * Dan 2026-08-21 (item 9): "the pre-selected 3X, 4X, 5X isn't calibrated or
   * working correctly. It must identify which game stakes it's at, and if you
   * are raising a bet you're facing, it should purely 3X, 4X or 5X the bet
   * you're facing EXACTLY."
   *
   * Two things were wrong, and they were both in this rounding step.
   *
   *  1. Every preset was pushed through `Math.ceil`. On any table whose chips
   *     are not whole numbers — a 0.5/1 game, or any stake with a half-blind
   *     small blind — 3X of a 2.5 bet came out as 8, not 7.5. The button said
   *     3X and raised 3.2X. An exact multiple is the one thing a button
   *     labelled "3X" has to deliver.
   *
   *  2. The grid was the integer 1, regardless of stakes. That is not what
   *     "the game's chips" means at 1.5K/3K any more than it is at 0.5/1.
   *
   * So multiples are now EXACT and are only ever moved by legality — below the
   * minimum raise or above the ceiling — in which case `cappedByMax` says so.
   * Fractions retain the slider grid. POT preserves the actual pot-sized
   * amount at the wager unit, because the small blind is not a chip denomination.
   */
  const unit = unitInput && unitInput > 0 ? unitInput : 0.01;
  /* A denomination is itself a whole number of units: a grid of half a Diamond
     can only ever produce amounts the table cannot pay. In practice a Diamond
     table passes `smallestChip` of one Diamond and this rounding is the
     backstop rather than the answer. */
  const rawGrid = smallestChip && smallestChip > 0 ? smallestChip : Math.max(bigBlind / 2, unit);
  const grid = Math.max(Math.round(rawGrid / unit) * unit, unit);
  const snapUp = (n: number) => Math.ceil(n / grid - 1e-9) * grid;
  /** Kill binary dust like 7.500000000000001 before it reaches a button, and
   *  land on an amount the table can actually wager. For chips `unit` is a
   *  cent, so this is the `Math.round(n * 100) / 100` it has always been. */
  const clean = (n: number) => {
    const snapped = Math.round(n / unit) * unit;
    return Math.round(snapped * 100) / 100;
  };

  const capOnGrid = Math.floor(maxRaise / grid + 1e-9) * grid;
  const minOnGrid = snapUp(minRaise);

  /** POT is exact; fractions keep their existing slider-grid sizing. */
  const finalize = (label: string, raw: number): RaisePreset => {
    if (label === 'POT' || label === '100%') {
      // The engine accepts wager units between blind-sized slider steps.
      // 300/600 with a 7,205 pot must bet 7,205, not ceil to 7,500.
      const ceiling = Math.floor(maxRaise / unit + 1e-9) * unit;
      const minimum = Math.ceil(minRaise / unit - 1e-9) * unit;
      const exact = clean(raw);
      return {
        label,
        raw,
        value: clean(Math.min(ceiling, Math.max(minimum, exact))),
        cappedByMax: exact > ceiling || minimum > ceiling,
      };
    }
    // If the legal minimum is already above the ceiling, hero has no raise
    // room left; the only legal raise-TO is the ceiling itself.
    if (minOnGrid > capOnGrid) return { label, raw, value: maxRaise, cappedByMax: true };
    const onGrid = snapUp(raw);
    const capped = Math.min(onGrid, capOnGrid);
    return {
      label,
      raw,
      value: clean(Math.max(minOnGrid, capped)),
      cappedByMax: capped < onGrid,
    };
  };

  /**
   * For NX: the exact multiple, untouched, unless it is illegal. No grid
   * snapping — N times a legal bet is already a legal amount by construction,
   * because the bet it multiplies was itself made of this table's chips.
   */
  const finalizeExact = (label: string, raw: number): RaisePreset => {
    /* CLAMP ONTO THE GRID, NOT ONTO THE RAW BOUND.
       The exact multiple is preserved while it is legal, which is the whole
       point of a button labelled 3X. But the moment it is NOT legal the value
       stops being a multiple and becomes a clamp, and a clamp has no exact
       value worth protecting: it must be a real amount the player can actually
       bet. Clamping to the raw `maxRaise` put a fractional 27.5 on the button
       at a table whose chips are whole, which is the same class of defect as
       the ceil it replaced, just at the other end. */
    if (minOnGrid > capOnGrid) return { label, raw, value: clean(capOnGrid), cappedByMax: true };
    const exact = clean(raw);
    if (exact > capOnGrid) return { label, raw, value: clean(capOnGrid), cappedByMax: true };
    if (exact < minOnGrid) return { label, raw, value: clean(minOnGrid), cappedByMax: false };
    return { label, raw, value: exact, cappedByMax: false };
  };

  // Four configurable preflop multipliers become four configurable pot
  // percentages on every postflop street (owner direction 2026-11-15).
  const configured = normalizeActionController({
    preflop: input.preflopPresets,
    postflop: input.postflopPresets,
  });
  if (isPreflop) {
    const base = Math.max(currentBet, bigBlind) || 1;
    return [
      ...configured.preflop.map((n) => finalizeExact(`${n}X`, base * n)),
      finalize('POT', isPotLimit ? maxRaise : potSizedRaiseTo(currentBet, pot, callAmount)),
    ];
  }
  // A postflop percentage is a fraction of the pot AFTER calling, raised
  // above the current street bet. 100% is exactly the existing POT formula.
  return [
    ...configured.postflop.map((n) =>
      finalize(`${n}%`, currentBet + ((pot + callAmount) * n) / 100)
    ),
    finalize('POT', potSizedRaiseTo(currentBet, pot, callAmount)),
  ];
}

function ActionPanelImpl({
  controllerSettings,
  maxPlayers = 6,
  canFold,
  canCheck,
  canCall,
  canRaise,
  canAllIn,
  callAmount,
  minRaise: rawMinRaise,
  maxRaise: rawMaxRaise,
  allInTo,
  pot,
  bigBlind,
  smallBlind,
  shoveOrFold = false,
  onAction,
  isMyTurn = true,
  connectionStale = false,
  showPotOdds = false,
  confirmAllIn: _confirmAllInDeprecated,
  showBetSizePresets = true,
  isPreflop = false,
  isPotLimit = false,
  isFixedLimit = false,
  unit: unitProp,
  currentBet = 0,

  raiseIntent,
  allInIntent,
  isTournament = false,
  verticalSlider: _verticalSliderDeprecated,
  // Chips is the default and the rule — see the prop's docstring.
  showStackInBB = false,
  displayBigBlind,
  isDiamondTable = false,
  effectiveStack = null,
  onRaiseModeChange,
  isActive = true,
  focusGuardEnabled = false,
  focusActivationKey,
  focusGuardArmedAtMs = null,
  hotkeyLabels,
  heroStack,
  isDesktopEligible,
  confirmFreeCheckFold = false,
  foldIntent,
  actionTurnKey,
}: ActionPanelProps) {
  // Multi-table turn-switch anti-misclick guard (2026-12-11): arm only on
  // post-mount turn arrival or table focus transitions so single-table play
  // and static initial mounts respond immediately.
  const turnGuardArmedAtRef = useRef<number | null>(null);
  const prevTurnForGuardRef = useRef(isMyTurn);
  const prevFocusKeyRef = useRef(focusActivationKey);
  if (focusGuardEnabled) {
    const turnArrived = Boolean(isMyTurn && !prevTurnForGuardRef.current);
    const focusSwitched = Boolean(
      isMyTurn &&
      focusActivationKey !== undefined &&
      prevFocusKeyRef.current !== undefined &&
      focusActivationKey !== prevFocusKeyRef.current
    );
    if (turnArrived || focusSwitched) {
      turnGuardArmedAtRef.current = Date.now();
    }
  }
  prevTurnForGuardRef.current = isMyTurn;
  prevFocusKeyRef.current = focusActivationKey;

  const isFocusGuarded = useCallback(
    () =>
      focusGuardEnabled &&
      (isTurnFocusGuardActive(turnGuardArmedAtRef.current) ||
        isTurnFocusGuardActive(focusGuardArmedAtMs)),
    [focusGuardEnabled, focusGuardArmedAtMs]
  );
  /* An amount in big blinds when the player reads the table in BB and the
     felt knows its big blind; null otherwise, and the caller prints chips. */
  const asBB = (n: number): string | null =>
    showStackInBB ? formatBigBlinds(n, displayBigBlind ?? bigBlind) : null;
  /* Every wager figure the player reads - the confirm button, presets, All
     In, the fixed-limit amount and the slider ticks - goes through the same
     gate as Call (2026-10-24), so one setting never prints two units. */
  const wagerAmount = (n: number): string => asBB(n) ?? formatChips(n);

  /* ─── A BET IS SIZED IN THE UNIT THE TABLE READS (Dan 2026-12-31) ─────────
     With the table in BB the box still held chips: typing 3 bet 3 chips. Now the
     box, its keypad, Min and Max are all in `sizingBB` big blinds (0 = chips).

     What is SENT never changed: `raiseAmount` is always chips, and BB is turned
     into chips in exactly one place, `draftToChips`. The chips going in are
     printed under the box and on the button that sends them, so no bet can be
     made without its real size on the control being pressed. */
  const sizingBlind = Number(displayBigBlind ?? bigBlind);
  const sizingBB =
    showStackInBB && Number.isFinite(sizingBlind) && sizingBlind > 0 ? sizingBlind : 0;
  /** A size being chosen: exact to the hundredth of a big blind, or chips. */
  const sizedAmount = (n: number): string => formatExactBigBlinds(n, sizingBB) ?? formatChips(n);
  /** The confirm button and what a screen reader hears: never BB alone. */
  const sizedWithChips = (n: number): string =>
    sizingBB ? `${sizedAmount(n)} (${formatChips(n)})` : formatChips(n);
  const wagerNoun = isDiamondTable ? 'Diamonds' : 'Chips';
  /**
   * The table's indivisible amount: a cent for chips, a whole Diamond at a
   * Diamond table. See the `unit` prop for why the distinction is load-bearing
   * rather than cosmetic.
   */
  const unit = unitProp && unitProp > 0 ? unitProp : 0.01;
  /**
   * The table's chip unit. The small blind when the parent knows it, otherwise
   * half the big blind, which is the small blind for every standard structure.
   * Never below a cent: the engine's chips are whole cents (see the CENT_EPS
   * note in server/src/engine/PokerEngine.ts), so a finer grid would invent
   * amounts that do not exist.
   *
   * AND NEVER OFF THE TABLE'S OWN UNIT (2026-09-12). Three rungs of the
   * Diamond stake ladder have a small blind that is not half the big blind -
   * 10/25, 200/500, 1000/2500 - so the `bigBlind / 2` fallback produced 12.5,
   * 250 and 1250, and the first and last of those are half a Diamond. Every
   * derived sizing snapped onto that grid, and `performAction` then refused
   * the amount for not being a whole Diamond: the POT button did nothing when
   * pressed. Rounding the grid to the unit is the whole fix; for chips the
   * unit is a cent and this is the rounding that was already here.
   */
  const smallestChip = useMemo(() => {
    const sb = smallBlind && smallBlind > 0 ? smallBlind : bigBlind / 2;
    const onUnit = Math.round(sb / unit) * unit;
    return Math.max(Math.round(onUnit * 100) / 100, unit);
  }, [smallBlind, bigBlind, unit]);
  const minRaise = roundToChip(rawMinRaise, smallestChip, rawMinRaise, rawMaxRaise);
  const maxRaise = rawMaxRaise;
  // Only an amount that reaches the REAL all-in threshold is an all-in.
  const allInThreshold = allInTo ?? rawMaxRaise;

  /**
   * Dan 2026-08-23 (item 9). Was `bigBlind || 1`, which is what made the drag
   * "snap to the next BB amount". See betSliderStep for the full account.
   */
  /* Dan 2026-08-26: dollars one at a time in cash; chip-depth scaled in
     tournaments. See sliderUnitFor. betSliderStep still doubles the unit
     while the range would exceed MAX_SLIDER_POSITIONS. */
  const sliderUnit = useMemo(
    () => sliderUnitFor(!!isTournament, bigBlind, smallestChip),
    [isTournament, bigBlind, smallestChip]
  );
  const sliderStep = useMemo(
    () => betSliderStep(minRaise, maxRaise, sliderUnit),
    [minRaise, maxRaise, sliderUnit]
  );

  /** Chips are whole cents; kill binary dust before it reaches a button. */
  const cleanChips = useCallback((n: number) => Math.round(n * 100) / 100, []);

  /**
   * Clamp into the legal range WITHOUT snapping. Used for typed amounts and
   * for preset values, both of which are exact on purpose: a button labelled
   * 2.5X that raises 2.6X is the defect Dan reported on the NX row in August,
   * and a typed 13.37 that commits 13 is the same defect on the keypad.
   */
  const clampAmount = useCallback(
    (n: number) => {
      const bounded = Math.min(Math.max(n, minRaise), maxRaise);
      if (unit >= 1) {
        const snapped = Math.round(bounded / unit) * unit;
        return cleanChips(Math.min(Math.max(snapped, minRaise), maxRaise));
      }
      return cleanChips(bounded);
    },
    [cleanChips, minRaise, maxRaise, unit]
  );

  /**
   * Round onto the slider's OWN value grid (minRaise + n * sliderStep), so the
   * number under the thumb is always a number the thumb can be at. Used by the
   * drag and by the +/- nudges; deliberately NOT used by the keypad.
   */
  const snapToSliderGrid = useCallback(
    (n: number) => {
      const bounded = Math.min(Math.max(n, minRaise), maxRaise);
      // The ceiling is never rounded away from. maxRaise is the all-in (or the
      // pot cap), and it is only on the step grid by coincidence - snapping it
      // to the nearest step is how the panel used to offer 186 when hero's
      // stack was 187.50 and call it a shove.
      if (bounded >= maxRaise) return cleanChips(maxRaise);
      if (!(sliderStep > 0)) return cleanChips(bounded);
      const steps = Math.round((bounded - minRaise) / sliderStep);
      return clampAmount(minRaise + steps * sliderStep);
    },
    [sliderStep, minRaise, maxRaise, cleanChips, clampAmount]
  );

  const [isRaiseMode, setIsRaiseMode] = useState(false);
  const [raiseAmount, setRaiseAmount] = useState(minRaise);
  const [turnPulse, setTurnPulse] = useState(false);

  /* ─── ALL-IN IS ALWAYS TWO ACTIONS (Dan 2026-11-19) ──────────────────────
     "either the slider goes all the way up and you click all in, or if the all
     in button is clicked, they need to confirm all in. either way, two actions
     for all in, never just one."

     No control in this panel dispatches `allin` on a single tap:
       - bet-sizing ALL IN preset → moves the slider to the top. The confirm
         button then reads "All In For N" and is the second action.
       - main-row ALL IN button (shove-or-fold, or all-in is the only wager) and
         the fixed-limit wager that is hero's whole stack → the first tap ARMS
         ("Confirm All In"), the second tap shoves. The arm lapses after
         ALL_IN_ARM_MS, when the turn ends, or when the amount changes.
       - the A key → the same two steps, see `allInIntent`.
     The only path to an `allin` dispatch is a control that is already armed or
     a confirm button whose amount is already at the top. */
  const [allInArmed, setAllInArmed] = useState(false);
  const [freeFoldPromptOpen, setFreeFoldPromptOpen] = useState(false);
  useEffect(() => {
    setFreeFoldPromptOpen(false);
  }, [actionTurnKey]);
  useEffect(() => {
    if (!isMyTurn || !canCheck || !confirmFreeCheckFold) {
      setFreeFoldPromptOpen(false);
    }
  }, [isMyTurn, canCheck, confirmFreeCheckFold]);
  const foldIntentRef = useRef(foldIntent);
  useEffect(() => {
    if (foldIntent === undefined || foldIntent === foldIntentRef.current) return;
    foldIntentRef.current = foldIntent;
    if (!isMyTurn || !canFold) return;
    if (confirmFreeCheckFold && canCheck && !freeFoldPromptOpen) {
      setFreeFoldPromptOpen(true);
      return;
    }
    setFreeFoldPromptOpen(false);
    onAction('fold');
  }, [foldIntent, isMyTurn, canFold, confirmFreeCheckFold, canCheck, freeFoldPromptOpen, onAction]);
  const allInArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarmAllIn = useCallback(() => {
    if (allInArmTimerRef.current) {
      clearTimeout(allInArmTimerRef.current);
      allInArmTimerRef.current = null;
    }
    setAllInArmed(false);
  }, []);
  useEffect(() => {
    if (!isMyTurn) disarmAllIn();
  }, [isMyTurn, disarmAllIn]);
  // A confirmation is for ONE amount. If the shove size moves, ask again.
  useEffect(() => {
    disarmAllIn();
  }, [allInThreshold, disarmAllIn]);
  useEffect(
    () => () => {
      if (allInArmTimerRef.current) clearTimeout(allInArmTimerRef.current);
    },
    []
  );

  /**
   * Dan 2026-08-18 (screenshot review): the raise panel is tall, and the
   * floating bottom-left HUD (previous-hand card, timebank pill) plus the
   * chat button rendered straight THROUGH it — the slider handle sat behind
   * the timebank pill. A body-level flag lets those fixed overlays hide for
   * exactly as long as the panel is open (see .ca-raising rules in
   * TablePage.css). Body class, not React state, because those overlays are
   * siblings mounted far away in the tree.
   */
  /* ─── THIS TABLE'S ROOT, NOT `document.body` (fixed 2026-08-28) ───────────
   *
   * The flag used to be `document.body.classList.toggle('ca-raising', …)` and
   * every rule that read it was `body.ca-raising …`. One body, four tables:
   *
   *   - in TILE VIEW all four tables are painted at once, so opening the raise
   *     slider on one hid the timebank pill, previous-hand card, bankroll widget
   *     and chat button on ALL FOUR;
   *   - in either view the panels raced each other. Table two closing its
   *     slider ran `toggle(..., false)` — or its unmount ran the cleanup's
   *     unconditional `remove` — and stripped the class while table one's
   *     overlay was still open, putting the timebank pill straight back on top
   *     of table one's slider handle. That is the exact z-order defect this
   *     flag was added to fix, reappearing whenever a second table was open.
   *
   * The class goes on this panel's own `.table-page` ancestor instead, and the
   * five selectors are `.table-page.ca-raising …`. `.action-panel` is
   * `position: fixed`, but fixed positioning does not change where an element
   * sits in the DOM, so `closest()` still finds the right root.
   *
   * Falls back to `document.body` only when there is no `.table-page` above the
   * panel — a harness or a Storybook-style mount. Losing the flag entirely there
   * would silently drop the behaviour under test.
   */
  /* ─── AND THE OVERLAYS ARE UNMOUNTED, NOT ONLY UNPAINTED (2026-11-09) ─────
   *
   * Dan, with a screenshot of the bet slider open on a Lightning table: "the
   * action slider menu that pops up when click raise, allows the time bank to
   * appear and bleed through." The stopwatch tile was sitting squarely on the
   * 33% preset - the same z-order defect the class below was added to fix in
   * August, and the previous-hand card and the chat bubble beside it were both
   * correctly gone, so the flag itself was doing its job.
   *
   * A tile that is still in the tree is a tile that can still find a way to
   * paint: this one carries `position: relative` and a `backdrop-filter`
   * (TimebankCounter.css), which is a stacking context of its own on top of a
   * compositor that does not have to agree with us about an inherited
   * `visibility`. So the raise mode is now reported UP as well, and TablePage
   * stops rendering that corner entirely while the overlay is open. A control
   * that does not exist cannot be composited over the slider, on any engine,
   * which is the difference between a rule and a guarantee.
   *
   * The class stays exactly as it was. It is still what hides the chat bubble
   * and dims the rest, and two mechanisms pointing the same way is belt and
   * braces, not a conflict.
   */
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const host = panelRootRef.current?.closest('.table-page') ?? document.body;
    host.classList.toggle('ca-raising', isRaiseMode);
    onRaiseModeChange?.(isRaiseMode);
    return () => {
      host.classList.remove('ca-raising');
      onRaiseModeChange?.(false);
    };
  }, [isRaiseMode, onRaiseModeChange]);

  /* ─── TAP ANYWHERE ABOVE THE PANEL TO GET THE THREE HOT KEYS BACK ─────────
   *
   * Dan 2026-08-29: "you should be able to click the back button or anywhere
   * on the top of the screen to close the action bar and go back to the 3 hot
   * keys."
   *
   * The sizing overlay is tall and `position: fixed`, so on a phone it stands
   * over the bottom of the felt - including, at some stack sizes, the hero's
   * own cards. Until now the ways out were the Back button at the top of the
   * overlay and the Raise button behind it: both small, both at the bottom,
   * and neither is where a thumb goes when the reflex is "get this out of my
   * way". A player who taps the felt to dismiss it got nothing, or worse got
   * whatever the felt does with a tap.
   *
   * So a pointerdown outside the panel closes it. Three details, each
   * load-bearing:
   *
   *   - CAPTURE PHASE, and the event is stopped. The tap that dismisses must
   *     not ALSO reach the felt underneath - otherwise dismissing the panel
   *     over an open seat would try to seat the player, which is the kind of
   *     surprise that costs money. First tap closes, second tap acts.
   *   - SCOPED TO THIS TABLE'S ROOT, not the document. Four tables can be
   *     painted at once in tile view (see the note above on why the
   *     `ca-raising` flag moved off `document.body`); a document-level
   *     listener would let a tap on table two dismiss table one's slider.
   *   - `pointerdown`, not `click`. A click fires after the gesture completes,
   *     which on a slider drag that ends outside the panel would close it on
   *     release. Pointerdown is the moment the player commits to the tap.
   *
   * Escape does the same on a desktop, which is what a keyboard user expects
   * from anything modal-shaped and costs one listener — but NOT while the
   * amount field is being typed into. Escape already means "throw away this
   * draft and put the previous amount back" in that input (see its onKeyDown),
   * and stealing it would make the panel vanish mid-correction. The first
   * version of this did exactly that and
   * tests/actionpanel-bet-granularity.test.tsx caught it. One Escape, two
   * meanings, innermost wins — which is how every nested dismissible behaves.
   */
  const amountTypingRef = useRef(false);
  useEffect(() => {
    if (!isRaiseMode) return;
    const panel = panelRootRef.current;
    const host = panel?.closest('.table-page') ?? document.body;

    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      // Inside the panel (slider, presets, Back, the amount field) - leave it.
      if (!target || (panel && panel.contains(target))) return;
      e.preventDefault();
      e.stopPropagation();
      setIsRaiseMode(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (amountTypingRef.current) return; // the input owns Escape while it is open
      if (document.querySelector(KEYBOARD_OWNER_SELECTOR)) return; // a modal dialog owns Escape
      e.preventDefault();
      e.stopImmediatePropagation();
      setIsRaiseMode(false);
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    if (isActive) {
      document.addEventListener('keydown', onKey, true);
    }
    return () => {
      host.removeEventListener('pointerdown', onPointerDown, true);
      if (isActive) {
        document.removeEventListener('keydown', onKey, true);
      }
    };
  }, [isRaiseMode, isActive]);
  // Phase 2 T1-03: spec §5.2 — tapping the amount opens a numeric keyboard.
  // amountTyping toggles the inline input; amountDraft holds the raw text
  // while the user types so we don't fight their cursor mid-edit. Commit on
  // Enter / blur — parse, clamp to [minRaise, maxRaise], over-stack snaps
  // to all-in (= maxRaise per spec).
  const [amountTyping, setAmountTyping] = useState(false);
  /* Read by the Escape handler above, which is declared before this state and
     must not close the panel while the inline editor owns the key. */
  useEffect(() => {
    amountTypingRef.current = amountTyping;
  }, [amountTyping]);
  const [amountDraft, setAmountDraft] = useState<string>('');
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  /* The unit the open draft was started in, and the text it was started with.
     3 typed as chips must never be read as 3 BB, so a draft is only ever
     committed in the unit it was typed in; anything else throws it away. The
     seed is a figure cut to two places, so leaving it as it was must keep the
     bet as it was, not re-read the shorter number. */
  const draftRef = useRef<{ unit: number; seed: string } | null>(null);
  const clearAmountTyping = useCallback(() => {
    amountTypingRef.current = false;
    draftRef.current = null;
    setAmountTyping(false);
    setAmountDraft('');
  }, []);
  useEffect(() => {
    if (!isRaiseMode || !isMyTurn) {
      clearAmountTyping();
    }
  }, [isRaiseMode, isMyTurn, clearAmountTyping]);
  // Layout, not passive: the box must never paint a chip draft under a BB label.
  useLayoutEffect(() => {
    if (draftRef.current && draftRef.current.unit !== sizingBB) clearAmountTyping();
  }, [sizingBB, clearAmountTyping]);
  /** A bet as the box would seed it for editing, in the box's own unit. */
  const amountSeed = useCallback(
    (chips: number) => String(cutTo(sizingBB ? chips / sizingBB : chips, 2)),
    [sizingBB]
  );
  /** The one place a typed figure becomes chips. */
  const draftToChips = useCallback((draft: string) => Number(draft) * (sizingBB || 1), [sizingBB]);
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1024
  );
  const prevTurnRef = useRef(isMyTurn);

  /**
   * The vertical rail is a horizontal <input type="range"> rotated -90deg, so
   * its pre-rotation WIDTH is what you see as height. That was a hard-coded
   * 240px: on a short panel the rail overran the panel, and on a tall one the
   * thumb could not reach the top of its own track - which is where the all-in
   * cap sits. Measured instead, and kept measured, and published to the
   * stylesheet as `--raise-rail-length`.
   */
  /**
   * A CALLBACK REF, NOT A `useRef` + A DEPENDENCY GUESS (changed 2026-08-26).
   *
   * This measured through `railRef.current` inside an effect keyed on
   * `[isRaiseMode]`. The rail did not exist at every width back then — it was
   * gated on `windowWidth >= 1024`, which that dependency list never mentioned
   * — so widening a window from 900px to 1200px with the raise overlay open
   * mounted the rail with nothing observing it, and `railLength` stayed at the
   * 240px default. That is the pre-rotation width of the range input, so the
   * track stopped spanning the rail and the thumb could not reach the top: the
   * all-in cap, i.e. exactly the failure the comment above says this was added
   * to fix.
   *
   * The width gate is gone (2026-08-27 — the rail is the only sizing control at
   * every width now), so that particular trigger cannot fire again. The
   * callback ref stays anyway, and deliberately: it keys the measurement on the
   * NODE rather than on a dependency list somebody has to keep true. React
   * calls it with the node on mount and with null on unmount, whatever caused
   * either, so the observation can no longer disagree with the element's real
   * lifetime.
   */
  const railRef = useRef<HTMLDivElement | null>(null);
  const [railEl, setRailEl] = useState<HTMLDivElement | null>(null);
  const setRailNode = useCallback((node: HTMLDivElement | null) => {
    railRef.current = node;
    setRailEl(node);
  }, []);
  const [railLength, setRailLength] = useState(240);

  useEffect(() => {
    const el = railEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      // clientHeight/offsetHeight stay in unscaled layout px inside a CSS
      // transform: scale(...) desktop stage (avoiding scale^2 track collapse);
      // fallback to getBoundingClientRect().height in JSDOM/zero-layout tests.
      const h = Math.round(el.clientHeight || el.offsetHeight || el.getBoundingClientRect().height);
      if (h > 0) setRailLength(h);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // Keyed on the NODE. Mount, unmount and remount all re-run this by
    // construction, so no dependency list has to predict when the rail exists.
  }, [railEl]);

  useEffect(() => {
    setRaiseAmount(minRaise);
  }, [minRaise]);

  useEffect(() => {
    if (!isMyTurn) {
      setIsRaiseMode(false);
    }
  }, [isMyTurn]);

  // Keyboard-driven raise. Only meaningful on hero's turn and only when a raise
  // is actually legal, so the hotkey can never open a panel whose confirm button
  // the server would refuse.
  const raiseIntentNonce = raiseIntent?.nonce;
  const raiseIntentOpen = raiseIntent?.open;
  const raiseIntentAmount = raiseIntent?.amount;
  const raiseIntentPreset = raiseIntent?.presetIndex;
  const firstIntentRef = useRef(true);
  useEffect(() => {
    if (raiseIntentNonce === undefined) return;
    // Do not spring open on mount just because a nonce exists.
    if (firstIntentRef.current) {
      firstIntentRef.current = false;
      return;
    }
    if (!raiseIntentOpen) {
      setIsRaiseMode(false);
      return;
    }
    if (!isMyTurn || (!canRaise && !canAllIn)) return;
    const selectedPreset =
      raiseIntentPreset === undefined
        ? undefined
        : computeRaisePresets({
            isPreflop,
            bigBlind,
            currentBet,
            callAmount,
            pot,
            minRaise,
            maxRaise,
            isPotLimit,
            smallestChip,
            unit,
            preflopPresets: controllerSettings?.preflop,
            postflopPresets: controllerSettings?.postflop,
          })[raiseIntentPreset]?.value;
    const intendedAmount = selectedPreset ?? raiseIntentAmount;
    const target =
      intendedAmount === undefined
        ? minRaise
        : Math.min(Math.max(intendedAmount, minRaise), maxRaise);
    haptic.light();
    clearAmountTyping();
    setIsRaiseMode(true);
    setRaiseAmount(clampAmount(target));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raiseIntentNonce]);

  /* Dan 2026-10-22: "RAISING, WHEN YOU CAN'T RAISE AND CAN 'ONLY CALL' SHOULD
     NEVER BE AN OPTION." A sizing slider left open when the wager stops being
     legal (a short all-in that does not reopen the betting) closes. */
  const noWager = !canRaise && !canAllIn;
  useEffect(() => {
    if (noWager && isRaiseMode) setIsRaiseMode(false);
  }, [noWager, isRaiseMode]);

  useEffect(() => {
    if (isMyTurn && !prevTurnRef.current) {
      setTurnPulse(true);
      const timer = setTimeout(() => setTurnPulse(false), 600);
      prevTurnRef.current = isMyTurn;
      return () => clearTimeout(timer);
    }
    prevTurnRef.current = isMyTurn;
  }, [isMyTurn]);

  useEffect(() => {
    const handleResize = () => {
      setWindowWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isDesktop = isDesktopEligible ?? windowWidth >= 1024;

  // Preset sizing lives in `computeRaisePresets` above - a pure function so the
  // rules Dan set (multiples of the bet being faced; whole numbers; never past
  // the legal ceiling) are unit-testable instead of trapped inside a render.
  const controller = normalizeActionController(controllerSettings);
  const preflopPresetKey = controller.preflop.join(',');
  const postflopPresetKey = controller.postflop.join(',');
  const presets = useMemo(
    () =>
      computeRaisePresets({
        preflopPresets: preflopPresetKey.split(',').map(Number),
        postflopPresets: postflopPresetKey.split(',').map(Number),
        isPreflop,
        bigBlind,
        currentBet,
        callAmount,
        pot,
        minRaise,
        maxRaise,
        isPotLimit,
        // Dan 2026-08-21 (item 9): the derived sizings snap to THIS table's
        // chips, not to the integer 1.
        smallestChip,
        // And no preset may land off the table's indivisible unit.
        unit,
      }),
    [
      preflopPresetKey,
      postflopPresetKey,
      isPreflop,
      bigBlind,
      currentBet,
      callAmount,
      pot,
      minRaise,
      maxRaise,
      isPotLimit,
      smallestChip,
      unit,
    ]
  );

  /**
   * ═══════════════════════════════════════════════════════════════════════
   * 2026-08-20: THE SLIDER COULD NOT REACH ITS OWN MAXIMUM — you could not
   * shove with it.
   * ═══════════════════════════════════════════════════════════════════════
   * `<input type="range">` only produces values on the grid `min + n*step`.
   * The slider is `min={minRaise} max={maxRaise} step={bigBlind}`, so unless
   * `maxRaise - minRaise` happens to be an exact multiple of the big blind,
   * dragging fully right stops SHORT of maxRaise and the browser never emits
   * it. Four of five realistic tables measured:
   *
   *   1/2  min 12  max 200    -> tops out at 200    ok (200-12 is even)
   *   1/2  min 12  max 187.50 -> tops out at 186    1.50 short
   *   5/10 min 60  max 431    -> tops out at 430    1 short
   *   PLO  min 12  cap 47     -> tops out at 46     1 short
   *   .5/1 min 3   max 63.25  -> tops out at 63     0.25 short
   *
   * A stack is only an exact multiple of the blind before the first hand, so
   * in practice hero could NEVER slide to all-in (or, in pot-limit, to the pot
   * cap). The `+` button and the presets could still get there, which is
   * exactly why this survived: the panel looked like it worked. The vertical
   * slider even printed `maxRaise` as its top cap label — a number its own
   * control could not produce.
   *
   * Fix: keep the step grid (it is what makes dragging feel like chips), and
   * treat the LAST grid position as maxRaise. Nothing else moves: every lower
   * position is still exactly where it was.
   */
  const sliderGridMax = useMemo(() => {
    if (!(maxRaise > minRaise)) return maxRaise;
    const steps = Math.floor((maxRaise - minRaise) / sliderStep);
    return Math.round((minRaise + steps * sliderStep) * 100) / 100;
  }, [minRaise, maxRaise, sliderStep]);

  // Track last slider value for haptic snap feedback
  const lastSnapRef = useRef<number>(minRaise);

  const handleRaiseClick = useCallback(() => {
    if (!canRaise && !canAllIn) return;
    /* One buzz per tap (2026-09-26): this used to buzz light here and then
       medium again in the fixed-limit branch below, 30 ms apart, which the
       60 ms coalescing lets through as two buzzes because the second is
       heavier. Each branch now buzzes once, at its own weight. */
    /* Dan 2026-08-25 (item 5): the sizing controls open as an OVERLAY above a
       three-button row that never moves, so unlike the old full-panel swap
       this button is still on screen while the overlay is up. It therefore has
       to close it too - otherwise the only way back out is the Back button
       hiding at the top of the overlay. */
    if (isRaiseMode) {
      haptic.light();
      setIsRaiseMode(false);
      return;
    }
    // 2026-08-23 (fixed limit): there is exactly ONE legal wager on this street
    // — TablePage collapses minRaise and maxRaise onto it — so there is nothing
    // to size and no panel to open. Opening the sizing panel here would draw a
    // slider with a zero-length track and a preset row where every button reads
    // the same number. The tap IS the bet.
    if (isFixedLimit) {
      // Dan 2026-11-19: when the one legal wager is hero's whole stack it is
      // an all-in, and an all-in is never one tap - arm, then confirm.
      if (minRaise >= allInThreshold) {
        armOrConfirmAllIn();
        return;
      }
      if (isFocusGuarded()) return;
      haptic.medium();
      onAction('raise', minRaise);
      return;
    }
    haptic.light();
    disarmAllIn();
    setIsRaiseMode(true);
    setRaiseAmount(minRaise);
    lastSnapRef.current = minRaise;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    canRaise,
    canAllIn,
    minRaise,
    isFixedLimit,
    allInThreshold,
    isFocusGuarded,
    onAction,
    isRaiseMode,
    allInArmed,
  ]);

  /* THE BET THE PLAYER IS LOOKING AT (2026-12-31). While the keypad is open that
     is the draft, not the last committed size. The button used to print the old
     size until the box lost focus, and a phone that keeps focus on a tap (iOS
     does) would have SENT the old size. The label and the wager both read this
     one value, so what the button says is what it does. */
  const pendingAmount = (() => {
    const draft = draftRef.current;
    if (!amountTyping || !draft || draft.unit !== sizingBB) return raiseAmount;
    if (!amountDraft || amountDraft === draft.seed) return raiseAmount;
    const typed = draftToChips(amountDraft);
    return Number.isFinite(typed) && typed > 0 ? clampAmount(typed) : raiseAmount;
  })();

  const handleConfirmRaise = useCallback(() => {
    if (isFocusGuarded()) return;
    haptic.medium(); // FIX 196: Bible V8 §5.4 — raise = medium haptic (was strong/heavy, reserved for all_in)
    // Dan 2026-08-18: compare against the REAL all-in threshold, not maxRaise.
    // In PLO maxRaise is the pot cap, so this branch used to fire on every
    // pot-sized bet and shove the stack.
    if (pendingAmount >= allInThreshold) {
      onAction('allin', allInThreshold);
    } else {
      onAction('raise', pendingAmount);
    }
    setIsRaiseMode(false);
  }, [pendingAmount, allInThreshold, isFocusGuarded, onAction]);

  /**
   * The main-row ALL IN button (and the fixed-limit all-in wager). First tap
   * arms, second tap shoves - Dan 2026-11-19, superseding the 2026-08-19 "the
   * tap IS the action" rule.
   *
   * AUDIT 2026-08-19 still holds: the amount is allInThreshold, not maxRaise,
   * which in POT-LIMIT is the pot cap, not the stack.
   */
  function armOrConfirmAllIn() {
    if (isFocusGuarded()) return;
    if (!allInArmed) {
      haptic.light();
      setAllInArmed(true);
      if (allInArmTimerRef.current) clearTimeout(allInArmTimerRef.current);
      allInArmTimerRef.current = setTimeout(() => {
        allInArmTimerRef.current = null;
        setAllInArmed(false);
      }, ALL_IN_ARM_MS);
      return;
    }
    disarmAllIn();
    haptic.strong();
    onAction('allin', allInThreshold);
    setIsRaiseMode(false);
  }
  const handleAllIn = armOrConfirmAllIn;

  /**
   * The bet-sizing panel's ALL IN preset. It does NOT shove: it runs the
   * slider all the way up, and the confirm button (now "All In For N") is the
   * second action. If the slider cannot reach the shove (a pot-limit cap below
   * the stack) the slider would read a pot raise, not an all-in, so fall back
   * to arm-then-confirm on the ALL IN preset itself.
   */
  const handleAllInPreset = () => {
    if (!canAllIn) return;
    if (maxRaise + 0.005 < allInThreshold) {
      armOrConfirmAllIn();
      return;
    }
    haptic.light();
    disarmAllIn();
    clearAmountTyping();
    const top = cleanChips(maxRaise);
    setRaiseAmount(top);
    lastSnapRef.current = top;
  };

  // The A key. Never a shove on the first press.
  const allInIntentRef = useRef(allInIntent);
  useEffect(() => {
    if (allInIntent === undefined || allInIntent === allInIntentRef.current) return;
    allInIntentRef.current = allInIntent;
    if (!isMyTurn) return;
    // Second press with the slider already at the shove: that is the confirm.
    if (isRaiseMode && raiseAmount >= allInThreshold) {
      handleConfirmRaise();
      return;
    }
    // No slider to run up (shove-or-fold, all-in is the only wager, fixed
    // limit) or a slider that cannot reach the shove: arm, then confirm.
    if (shoveOrFold || !canRaise || isFixedLimit || maxRaise + 0.005 < allInThreshold) {
      if (shoveOrFold || canAllIn) armOrConfirmAllIn();
      return;
    }
    if (!canAllIn) return;
    // First press: open the sizing panel with the slider all the way up.
    disarmAllIn();
    clearAmountTyping();
    setIsRaiseMode(true);
    const top = cleanChips(maxRaise);
    setRaiseAmount(top);
    lastSnapRef.current = top;
    haptic.light();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allInIntent]);

  /**
   * The +/- nudges move by ONE slider step, not by one big blind.
   *
   * Dan 2026-08-23 (item 9) reported the slider, but the nudges had the same
   * defect and it was worse: from 13 on a 1/2 table, `+` added the big blind
   * and then re-rounded, so the amount went 13 -> 15 and 14 was unreachable by
   * any control on the panel. Stepping by the grid also guarantees the number
   * and the thumb agree after a nudge.
   */
  const adjustRaise = useCallback(
    (delta: number) => {
      haptic.light();
      clearAmountTyping();
      setRaiseAmount((prev) => snapToSliderGrid(prev + delta));
    },
    [snapToSliderGrid, clearAmountTyping]
  );

  // Desktop mouse-wheel bet sizing on the expanded raise panel (2026-12-11):
  // normalizes Chrome pixels, Firefox DOM_DELTA_LINE, macOS trackpad inertia
  // (via a 24px accumulator), and Shift+wheel horizontal deltaX translation.
  // Attached via a native `{ passive: false }` DOM listener rather than React's
  // passive synthetic `onWheel` so `e.preventDefault()` reliably blocks page
  // scrolling across Chrome, Edge, Firefox, and Safari without console warnings.
  const raiseLayoutRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef<{ px: number; lastAt: number }>({ px: 0, lastAt: 0 });
  const handleRaiseWheel = useCallback(
    (e: WheelEvent) => {
      if (!isRaiseMode || amountTyping) return;
      const deltaPx = normalizeWheelDeltaPx(e.deltaY, e.deltaX, e.deltaMode, e.shiftKey);
      if (deltaPx === 0) return;
      if (e.cancelable) e.preventDefault();
      const now = Date.now();
      const prev = wheelAccumRef.current;
      // Reset accumulator on idle pause or direction reversal.
      const basePx =
        now - prev.lastAt > 250 || (prev.px !== 0 && Math.sign(prev.px) !== Math.sign(deltaPx))
          ? 0
          : prev.px;
      const nextPx = basePx + deltaPx;
      if (Math.abs(nextPx) < WHEEL_STEP_THRESHOLD_PX) {
        wheelAccumRef.current = { px: nextPx, lastAt: now };
        return;
      }
      wheelAccumRef.current = { px: 0, lastAt: now };
      const direction = nextPx < 0 ? 1 : -1;
      const stepDelta = e.shiftKey && bigBlind > 0 ? bigBlind : sliderStep;
      adjustRaise(direction * stepDelta);
    },
    [isRaiseMode, amountTyping, bigBlind, sliderStep, adjustRaise]
  );

  useEffect(() => {
    if (!isRaiseMode) return;
    const el = raiseLayoutRef.current;
    if (!el) return;
    el.addEventListener('wheel', handleRaiseWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleRaiseWheel);
    };
  }, [isRaiseMode, handleRaiseWheel]);

  // Reset transient wheel inertia and armed all-in confirmation if the window
  // loses focus (Alt+Tab, OS dialog, pop-out switch) so returning never fires
  // stale gestures or surprise one-click shoves.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onWindowBlur = () => {
      wheelAccumRef.current = { px: 0, lastAt: 0 };
      setAllInArmed(false);
    };
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('blur', onWindowBlur);
    };
  }, []);

  // Desktop direct keyboard bet typing when the raise panel is open:
  // Numpad digits (0-9), top-row 0/5-9/decimal, or '=' jump straight into
  // the exact amount editor without clicking (keeping top-row 1-4 free for
  // the 4 bet presets in useTableKeyboard). Enter confirms a non-all-in raise.
  useEffect(() => {
    if (!isRaiseMode || !isMyTurn || !isActive) return;
    const ENTER_INTERACTIVE_SELECTOR =
      'button, a[href], summary, [role="button"], [role="link"], [role="switch"], [role="tab"], [role="menuitem"]';
    const isInteractiveEnterTarget = (el: HTMLElement | null): boolean =>
      Boolean(
        el && (el.matches?.(ENTER_INTERACTIVE_SELECTOR) || el.closest?.(ENTER_INTERACTIVE_SELECTOR))
      );
    const onDirectKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat) return;
      if (document.querySelector(KEYBOARD_OWNER_SELECTOR)) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        ((target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // 2.5 BB is a whole number of chips even where 2.5 chips is not a bet.
      const allowDecimal = unit < 1 || sizingBB > 0;
      const isDecimalChar = e.key === '.' || e.key === ',';
      const isNumpadDigit =
        typeof e.code === 'string' &&
        e.code.startsWith('Numpad') &&
        /^[0-9.,]$/.test(e.key) &&
        (allowDecimal || !isDecimalChar);
      const isDirectDigit =
        !e.shiftKey && /^[05-9.,]$/.test(e.key) && (allowDecimal || !isDecimalChar);
      if (amountTypingRef.current) {
        // Fast typists can hit a second digit before the rAF focuses the input;
        // append it synchronously so no keystroke is ever dropped.
        if (document.activeElement !== amountInputRef.current && (isNumpadDigit || isDirectDigit)) {
          e.preventDefault();
          e.stopPropagation();
          setAmountDraft((prev) => sanitizeAmountDraft(prev + e.key, allowDecimal));
        }
        return;
      }
      if (isNumpadDigit || isDirectDigit || e.key === '=') {
        e.preventDefault();
        e.stopPropagation();
        const seed =
          e.key === '=' ? amountSeed(raiseAmount) : sanitizeAmountDraft(e.key, allowDecimal);
        amountTypingRef.current = true;
        draftRef.current = { unit: sizingBB, seed: e.key === '=' ? seed : '' };
        setAmountDraft(seed);
        setAmountTyping(true);
        requestAnimationFrame(() => {
          const input = amountInputRef.current;
          if (!input) return;
          input.focus();
          if (e.key === '=') {
            input.select();
          } else {
            const end = input.value.length;
            input.setSelectionRange?.(end, end);
          }
        });
        return;
      }
      // Enter confirms a standard (non-all-in) raise while sizing panel is open;
      // shoves still require explicit click or second 'A' press (two-action law),
      // and focused buttons/links/tabs keep their native WCAG Enter activation.
      if (e.key === 'Enter' && raiseAmount < allInThreshold) {
        if (
          isInteractiveEnterTarget(target) ||
          isInteractiveEnterTarget(document.activeElement as HTMLElement | null)
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        handleConfirmRaise();
      }
    };
    document.addEventListener('keydown', onDirectKey);
    return () => document.removeEventListener('keydown', onDirectKey);
  }, [
    isRaiseMode,
    isMyTurn,
    isActive,
    raiseAmount,
    allInThreshold,
    unit,
    sizingBB,
    amountSeed,
    handleConfirmRaise,
  ]);

  const setPreset = useCallback(
    (value: number) => {
      haptic.medium();
      clearAmountTyping();
      // Clamp only. A preset value is already exact by construction (2.5X of
      // the bet faced, or a pot fraction already snapped to the chip grid in
      // computeRaisePresets); re-snapping it here to the chip unit is what made
      // an exact 2.5X of 15 commit 40 instead of 37.50 on a 5/10 table.
      setRaiseAmount(clampAmount(value));
    },
    [clampAmount, clearAmountTyping]
  );

  // Phase 2 T1-03: tap-the-amount → numeric keyboard.
  const beginEditAmount = useCallback(() => {
    haptic.light();
    amountTypingRef.current = true;
    const seed = amountSeed(raiseAmount);
    draftRef.current = { unit: sizingBB, seed };
    setAmountDraft(seed);
    setAmountTyping(true);
    // Focus on next paint so the inputMode="numeric" keyboard pops on iOS/Android.
    requestAnimationFrame(() => {
      amountInputRef.current?.focus();
      amountInputRef.current?.select();
    });
  }, [raiseAmount, amountSeed, sizingBB]);

  const commitAmountEdit = useCallback(() => {
    const draft = draftRef.current;
    draftRef.current = null;
    amountTypingRef.current = false;
    setAmountTyping(false);
    // Already committed or thrown away, or typed in a unit the box no longer reads.
    if (!draft || draft.unit !== sizingBB) return;
    if (!amountDraft || amountDraft === draft.seed) return; // empty or untouched: keep the bet
    // The draft is already filtered to digits and one separator by
    // sanitizeAmountDraft, so this only has to catch the half-typed states a
    // filter cannot reject: "", ".", "0".
    const parsed = draftToChips(amountDraft);
    if (!Number.isFinite(parsed) || parsed <= 0) return; // garbage — keep prior
    // Spec §5.2:
    //   - exceeds stack → AUTO-CAPS to all-in (= maxRaise)
    //   - below minimum → snaps to min legal
    //
    // Clamp ONLY. Dan 2026-08-23 (item 9): "there should also be an area to
    // click and type if a user wants a very specific amount." Snapping the
    // typed number to the slider's step would defeat the entire feature - the
    // whole reason to type is to reach an amount between two steps. Any cent
    // value inside [minRaise, maxRaise] is legal: PokerEngine.validateAction
    // enforces the two bounds and nothing else.
    setRaiseAmount(clampAmount(parsed));
    haptic.medium();
  }, [amountDraft, clampAmount, draftToChips, sizingBB]);

  const cancelAmountEdit = useCallback(() => {
    clearAmountTyping();
  }, [clearAmountTyping]);

  // Slider change with snap-to-preset haptic feedback
  const lastSliderHapticTimeRef = useRef<number>(0);
  const handleSliderChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      clearAmountTyping();
      const raw = Number(e.target.value);
      // Top of the grid means "all the way" — see sliderGridMax above.
      // Below that, `raw` is already on the grid when the drag produced it;
      // snapping is what puts a value back on the grid after the keypad has
      // left it between two steps.
      const val = raw >= sliderGridMax ? maxRaise : snapToSliderGrid(raw);
      setRaiseAmount(val);

      const now = Date.now();
      const canHaptic = now - lastSliderHapticTimeRef.current >= 45;

      // Snap feedback — trigger haptic when crossing a BB boundary (throttled to avoid motor heating/drain)
      const currentBB = Math.round(val / (bigBlind || 1));
      const lastBB = Math.round(lastSnapRef.current / (bigBlind || 1));
      if (currentBB !== lastBB) {
        if (canHaptic) {
          haptic.light();
          lastSliderHapticTimeRef.current = now;
        }
        lastSnapRef.current = val;
      }

      // Stronger haptic when hitting a preset value (within 1 BB tolerance)
      const tolerance = bigBlind || 1;
      for (const p of presets) {
        if (
          Math.abs(val - p.value) <= tolerance &&
          Math.abs(lastSnapRef.current - p.value) > tolerance
        ) {
          if (canHaptic) {
            haptic.medium();
            lastSliderHapticTimeRef.current = now;
          }
          break;
        }
      }
    },
    // maxRaise / sliderGridMax / snapToSliderGrid are all read above; they were
    // missing here once and only stayed correct by accident, because `presets`
    // happens to change whenever they do.
    [bigBlind, presets, maxRaise, sliderGridMax, snapToSliderGrid, clearAmountTyping]
  );

  const sliderProgress =
    maxRaise > minRaise ? ((raiseAmount - minRaise) / (maxRaise - minRaise)) * 100 : 0;

  /**
   * Dan 2026-08-23: "when you aren't facing a bet, and enter an amount, it's a
   * bet, not a raise" — the sizing panel said RAISE 24 on an unopened street.
   *
   * The predicate is `currentBet`, the highest wager on THIS street, and not
   * `callAmount`. They differ in the one spot that matters: the big blind
   * preflop with no raisers has callAmount 0 but currentBet = the blind, and
   * putting in more there is a RAISE — the blind is already a bet. Keying off
   * callAmount would have called that a bet, which is the same error in the
   * opposite direction. (The main action bar keys off callAmount and had
   * exactly that hole; it now shares this value.)
   *
   * Note this is a LABEL, not the wire action. The engine models an opening
   * bet as a raise from zero and every consumer downstream of `onAction`
   * expects 'raise'; the word on the button is what was wrong.
   */
  const isOpeningBet = currentBet <= 0;
  const wagerVerb = isOpeningBet ? 'Bet' : 'Raise';

  /**
   * ─── RAISE SIZING OVERLAY ────────────────────────────────────
   *
   * Dan 2026-08-25 (item 5): "these 3 action buttons should be on the bottom,
   * and if you click Raise, the action slider and other buttons pop open and
   * can overlay the Hero and other things when clicked to open."
   *
   * Raise mode used to REPLACE the whole panel: the three buttons disappeared,
   * a much taller box took their place, and the bar's height changed under a
   * table that had already reserved room for the short version. It is an
   * OVERLAY now — this block renders ABOVE the pinned row, inside the same
   * `position: fixed; bottom: 0` panel, so the panel grows UPWARD over the hero
   * and the bottom of the felt and the row underneath never moves a pixel.
   *
   * The reserve every other stylesheet reads is `--sp-action-reserve`, and it
   * is now a constant declared in TablePage.css rather than a measurement of
   * `.action-panel-wrapper`, so opening the overlay cannot change it by any
   * route at all. (It could not before either — this panel is `position: fixed`
   * and not part of that wrapper's flow — but "cannot, because of where the
   * markup happens to sit" is a fact somebody can edit away, and on 2026-08-27
   * a different collapse of that same wrapper did resize the table twice a
   * hand.) The table must not reflow when the slider appears.
   */
  const raiseOverlay = (() => {
    if (!isRaiseMode) return null;
    /**
     * THE ONE SIZING CONTROL — a vertical rail, at every width.
     *
     * Dan 2026-08-27: "there should be a slider located on the right, that
     * slides up and down (NEVER SIDE TO SIDE) that moves the bets up in small
     * increments."
     *
     * It is still a native `<input type="range">` — that is what gives it a
     * real thumb, arrow-key and Home/End support, and the whole
     * aria-valuemin/max/now/text contract for free — and the stylesheet turns
     * it on its side with `rotate(-90deg)` (see
     * `.raise-slider-vertical__rail .raise-slider` in ActionPanel.css).
     *
     * WHY `orient="vertical"` IS GONE. It was set here so Firefox would render
     * the input natively vertical, and the CSS rotation was gated behind
     * `@supports (-webkit-appearance: none) and (not (-moz-appearance: none))`
     * so it applied to WebKit and not to Firefox. That is two geometries, and
     * the gate has to guess correctly which engine it is standing in — a query
     * about a vendor-prefixed ALIAS, which is precisely the kind of thing an
     * engine adds for web compatibility without telling anyone. Guess wrong and
     * the rotation is skipped, at which point a phone gets a horizontal range
     * input squeezed into a 28px-wide column: side to side, in the one place
     * Dan has now said twice it must never be.
     *
     * Rotation with no `orient` is ONE geometry on every engine, and it is the
     * safe one: the element's own axis is horizontal, so a browser that ignores
     * the transform entirely still shows a working slider rather than a
     * zero-length one. Drag mapping falls out of the same transform — screen-Y
     * becomes the input's local X, so a purely SIDEWAYS drag moves the value by
     * nothing at all. Arrow keys are unaffected: Up and Right both increase a
     * range input on every engine, so Up still means "bet more".
     */
    const sliderEl = (
      <input
        type="range"
        className="raise-slider"
        min={minRaise}
        max={maxRaise}
        /* One chip, not one big blind. See betSliderStep. */
        step={sliderStep}
        value={raiseAmount}
        onChange={handleSliderChange}
        onPointerDown={(event) => {
          event.stopPropagation();
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            // Safari / jsdom may refuse pointer capture on synthetic or inactive pointers.
          }
        }}
        onPointerUp={(event) => {
          try {
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
              event.currentTarget.releasePointerCapture?.(event.pointerId);
            }
          } catch {
            // Ignore release failures when capture was already lost.
          }
        }}
        onLostPointerCapture={() => {
          wheelAccumRef.current = { px: 0, lastAt: 0 };
        }}
        onTouchStart={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        style={{ '--slider-progress': `${sliderProgress}%` } as React.CSSProperties}
        aria-label={`${wagerVerb} Amount`}
        aria-valuemin={minRaise}
        aria-valuemax={maxRaise}
        aria-valuenow={raiseAmount}
        aria-valuetext={`${wagerVerb} ${sizedWithChips(raiseAmount)}`}
      />
    );

    /* The main column on the left holds amount + presets + confirm; the rail
       sits in the reserved right-hand gutter (spec §5.2). */
    return (
      <div ref={raiseLayoutRef} className="raise-layout">
        {/* A plate on the panel's own top rail, so it never lies on a seat. The
            desktop dock prints its own. */}
        {!isDesktop && effectiveStack != null && effectiveStack > 0 && (
          <div className="raise-effective" data-testid="raise-effective-stack">
            <span className="raise-effective__label">Effective Stack</span>
            <span className="raise-effective__value">{wagerAmount(effectiveStack)}</span>
          </div>
        )}
        <div className={`raise-main${showBetSizePresets ? '' : ' raise-main--no-presets'}`}>
          <div className="action-controller-paint" aria-hidden="true" />
          {!showBetSizePresets && (
            <div className="action-controller-bottom-paint" aria-hidden="true" />
          )}
          <div className="action-controller-allin-paint" aria-hidden="true" />
          {/* Amount Display with +/- */}
          <div className="raise-header">
            <button
              className="raise-adjust raise-adjust--minus"
              onClick={() => adjustRaise(-sliderStep)}
              disabled={raiseAmount <= minRaise}
              aria-label={`Decrease By ${sizedWithChips(sliderStep)}`}
            >
              −
              <TapHaptic disabled={raiseAmount <= minRaise} radius="10px" />
            </button>
            <div className="raise-value">
              {amountTyping ? (
                <span className="raise-value__entry">
                  <input
                    ref={amountInputRef}
                    type="text"
                    /* iOS shows the digits-only keypad; Android still gets a
                       numeric keyboard with the spec-required decimal point. */
                    inputMode="decimal"
                    pattern="[0-9]*[.,]?[0-9]*"
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore=""
                    data-lpignore="true"
                    data-bwignore="true"
                    data-gramm="false"
                    className="raise-value__input"
                    value={amountDraft}
                    /* Filter as they type. A raw text field accepts "12e5",
                       and Number("12e5") is 1,200,000 - a silent shove on a
                       control the player thinks is a bet box. */
                    onChange={(e) =>
                      setAmountDraft(sanitizeAmountDraft(e.target.value, unit < 1 || sizingBB > 0))
                    }
                    onBlur={commitAmountEdit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        commitAmountEdit();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelAmountEdit();
                      }
                    }}
                    aria-label={`Type Exact Bet Amount${sizingBB ? ' In Big Blinds' : ''}, Between ${sizedAmount(
                      minRaise
                    )} And ${sizedAmount(maxRaise)}`}
                  />
                  {sizingBB > 0 && (
                    <span className="raise-value__unit" aria-hidden="true">
                      BB
                    </span>
                  )}
                </span>
              ) : (
                <button
                  type="button"
                  className="raise-value__amount"
                  onClick={beginEditAmount}
                  aria-label={`Edit Bet Amount ${sizedWithChips(raiseAmount)} - Opens Numeric Keyboard`}
                  title="Tap To Type Exact Amount"
                >
                  <ControllerLabel text={sizedAmount(raiseAmount)} />
                </button>
              )}
              {/* Live Pot-% + BB preview and Min/Max clamp feedback while typing exact bet (PR 4C) */}
              {amountTyping &&
                (() => {
                  // The untouched seed is the bet itself, not the shorter number it prints.
                  const parsed = !amountDraft
                    ? NaN
                    : amountDraft === draftRef.current?.seed
                      ? raiseAmount
                      : draftToChips(amountDraft);
                  if (!Number.isFinite(parsed) || parsed <= 0) return null;
                  const clamped = clampAmount(parsed);
                  const potBase = pot + callAmount;
                  const potPct =
                    potBase > 0
                      ? Math.round((Math.max(0, clamped - currentBet) / potBase) * 100)
                      : null;
                  const effectiveBB = displayBigBlind ?? bigBlind;
                  const bbVal = effectiveBB > 0 ? clamped / effectiveBB : 0;
                  const bbFormatted =
                    bbVal >= 0.005
                      ? bbVal >= 1000
                        ? bbVal.toLocaleString('en-US', { maximumFractionDigits: 1 })
                        : bbVal >= 10
                          ? bbVal.toFixed(1).replace(/\.0$/, '')
                          : bbVal.toFixed(2).replace(/\.?0+$/, '')
                      : '';
                  const bbText = bbFormatted ? `${bbFormatted} BB` : '';
                  const clampKind = parsed < minRaise ? 'min' : parsed > maxRaise ? 'max' : null;
                  /* Out of range, the limit speaks alone: the box is one line, and
                       the button under it already prints the bet and its chips. */
                  const metricParts = clampKind
                    ? []
                    : [
                        potPct !== null ? `${potPct}% Pot` : null,
                        // The other unit: whichever one is not being typed.
                        sizingBB ? `${formatChips(clamped)} ${wagerNoun}` : bbText || null,
                      ].filter(Boolean);
                  if (metricParts.length === 0 && !clampKind) return null;
                  return (
                    <div
                      className="raise-value__live-preview"
                      aria-live="polite"
                      data-testid="raise-typing-preview"
                    >
                      {metricParts.length > 0 && (
                        <span className="raise-value__live-metrics">{metricParts.join(' · ')}</span>
                      )}
                      {clampKind === 'min' && (
                        <span
                          className="raise-value__clamp-badge raise-value__clamp-badge--min"
                          data-testid="raise-clamp-badge"
                        >
                          Min {sizedAmount(minRaise)}
                        </span>
                      )}
                      {clampKind === 'max' && (
                        <span
                          className="raise-value__clamp-badge raise-value__clamp-badge--max"
                          data-testid="raise-clamp-badge"
                        >
                          Max {sizedAmount(maxRaise)}
                        </span>
                      )}
                    </div>
                  );
                })()}
              {/* The exact chips, only when the box itself reads BB. Chips are
                  the default everywhere (Dan 2026-08-25) and need no second line. */}
              {!amountTyping && sizingBB > 0 && (
                <span className="raise-value__chips" data-testid="raise-exact-chips">
                  {formatChips(raiseAmount)} {wagerNoun}
                </span>
              )}
            </div>
            <button
              className="raise-adjust raise-adjust--plus"
              onClick={() => adjustRaise(sliderStep)}
              disabled={raiseAmount >= maxRaise}
              aria-label={`Increase By ${sizedWithChips(sliderStep)}`}
            >
              +
              <TapHaptic disabled={raiseAmount >= maxRaise} radius="10px" />
            </button>
          </div>

          {/* THERE IS NO HORIZONTAL SLIDER HERE ANY MORE, and the absence is
              the feature — see the `verticalSlider` prop docstring. The rail
              below is the only sizing control, at every width. Do not
              reintroduce a `.raise-slider-wrap` branch: on a phone that gesture
              is the table-switch swipe. */}

          {/* Preset Row */}
          {showBetSizePresets && (
            <div className="raise-presets">
              {presets.map((p, index) => (
                <button
                  key={`${p.label}-${index}`}
                  className={`raise-preset${raiseAmount < allInThreshold && !allInArmed && raiseAmount === p.value ? ' raise-preset--on' : ''}`}
                  onClick={() => setPreset(p.value)}
                  /* Only dead when there is no legal raise at all. The old
                       `p.value < minRaise` test could never fire (value is
                       already clamped to minRaise) while `p.value > maxRaise`
                       greyed out every preset a short stack could still shove
                       into. Over-stack now snaps to all-in, per spec 5.2. */
                  disabled={minRaise > maxRaise}
                  title={`${wagerVerb} ${wagerAmount(p.value)}`}
                  aria-label={`${p.label} - ${wagerVerb} ${wagerAmount(p.value)}`}
                >
                  {p.label}
                  <TapHaptic disabled={minRaise > maxRaise} radius="10px" />
                </button>
              ))}
              <button
                className={`raise-preset raise-preset--allin${
                  allInArmed ? ' raise-preset--allin-armed' : ''
                }`}
                onClick={handleAllInPreset}
                // Never offer a shove hero is not entitled to make. The
                // server would reject it, but a button that produces an
                // error toast is a broken button.
                disabled={!canAllIn}
                title={`All In For ${wagerAmount(allInThreshold)}`}
                aria-label={`${allInArmed ? 'Confirm' : 'Bet'} All In For ${wagerAmount(allInThreshold)}`}
              >
                {allInArmed ? 'CONFIRM' : 'ALL IN'}
                <TapHaptic disabled={!canAllIn} radius="10px" />
              </button>
            </div>
          )}
          {/* Confirm / Cancel Row */}
          <div className="raise-actions">
            {/* 2026-08-20: the confirm button said "Raise N" even when N was
                  hero's whole stack and handleConfirmRaise was about to
                  dispatch `allin`. Now that the slider can actually reach the
                  top (see sliderGridMax), that state is one drag away, and a
                  button that says Raise while it shoves is the same class of
                  lie the ALL IN label had. Say which action it is. */}
            <button
              className={`raise-confirm${
                pendingAmount >= allInThreshold ? ' raise-confirm--allin' : ''
              }`}
              onClick={handleConfirmRaise}
              aria-label={
                pendingAmount >= allInThreshold
                  ? `All In For ${sizedWithChips(pendingAmount)}`
                  : `${wagerVerb} ${sizedWithChips(pendingAmount)}`
              }
            >
              <ControllerLabel
                text={`${pendingAmount >= allInThreshold ? 'All In' : wagerVerb} ${sizedWithChips(pendingAmount)}`}
              />
              <TapHaptic radius="14px" />
            </button>
          </div>
        </div>

        {/* The vertical rail, in the gutter reserved on the right (spec §5.2).
              A CSS-rotated <input type="range"> inside a column that stretches
              to the panel's full height, so the thumb travels the whole of it.
              Tick marks are 25/50/75/100% of the legal range; the top one is
              the all-in by construction. Rendered unconditionally — there is no
              other sizing control. */}
        <div className="raise-slider-vertical">
          <div
            className="raise-slider-vertical__rail"
            ref={setRailNode}
            style={{ ['--raise-rail-length' as string]: `${railLength}px` }}
          >
            {sliderEl}
            <div className="raise-slider-vertical__ticks" aria-hidden="true">
              {/* BB labels at 25/50/75/100% of the raise range */}
              {[100, 75, 50, 25].map((pct) => {
                // Evenly spaced across the LEGAL range, which already ends
                // at the hero's stack - so the top tick is the all-in.
                // Snapped onto the slider's own grid: a tick that names an
                // amount the thumb cannot land on is a target you cannot
                // hit. `Math.round` used to do this job, which also erased
                // the label entirely at 0.25/0.50 stakes, where four ticks
                // across a 10-chip range all rounded to the same integer.
                const val = snapToSliderGrid(minRaise + (maxRaise - minRaise) * (pct / 100));
                const isTop = pct === 100;
                return (
                  <div
                    key={pct}
                    className={`raise-slider-vertical__tick${
                      isTop ? ' raise-slider-vertical__tick--max' : ''
                    }`}
                    style={{ bottom: `${pct}%` }}
                  >
                    <span className="raise-slider-vertical__tick-label">
                      {isTop
                        ? maxRaise >= allInThreshold
                          ? 'ALL IN'
                          : 'POT'
                        : (asBB(val)?.replace(' BB', 'BB') ?? formatChips(val))}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
          {/* Dan 2026-08-25: the max cap sat at the top of this column at
                exactly the height of the 100% tick label, so "26BB" and
                "ALL IN" printed on top of each other (visible in his
                screenshot as "A26BB"). They named the same number anyway —
                the top tick IS the all-in — so only the floor is labelled
                here now. Do not re-add a --max cap without moving the top
                tick label out of its way first.
                And the floor prints CHIPS unless the player switched to BB;
                every other number on the felt already did. */}
          <div className="raise-slider-vertical__caps" aria-hidden="true">
            <span className="raise-slider-vertical__cap raise-slider-vertical__cap--min">
              {asBB(minRaise)?.replace(' BB', 'BB') ?? formatChips(minRaise)}
            </span>
          </div>
        </div>
      </div>
    );
  })();

  const foldKeyLabel = (hotkeyLabels?.fold || 'F').toUpperCase();
  const callKeyLabel = (hotkeyLabels?.call || 'C').toUpperCase();
  const raiseKeyLabel = (hotkeyLabels?.raise || 'R').toUpperCase();
  const allInKeyLabel = (hotkeyLabels?.allIn || 'A').toUpperCase();
  const desktopSprLabel =
    isDesktop && showPotOdds && pot > 0 && heroStack != null && heroStack > 0
      ? `SPR ${(heroStack / pot).toFixed(1)}`
      : null;

  // ─── PINNED 3-BUTTON ROW ─────────────────────────────────────
  // Always rendered, in every state, flush with the bottom of the viewport.
  // The sizing overlay above it is a sibling, not a replacement.
  return (
    <div
      ref={panelRootRef}
      translate="no"
      className={`action-panel notranslate${isMyTurn ? ' action-panel--active' : ''}${
        turnPulse ? ' action-panel--attention' : ''
      }${isRaiseMode ? ' action-panel--raise action-panel--raise-vertical' : ''}${
        connectionStale ? ' action-panel--stale' : ''
      }`}
      data-controller-color={controller.color}
      style={
        {
          '--controller-filter': ACTION_CONTROLLER_COLORS.find(
            (color) => color.id === controller.color
          )?.filter,
        } as React.CSSProperties
      }
      data-table-capacity={maxPlayers >= 9 ? '9' : '6'}
      data-connection={connectionStale ? 'stale' : 'live'}
    >
      {raiseOverlay}
      {connectionStale && (
        <div className="action-panel__stale-note" role="status" aria-live="polite">
          Reconnecting To The Table, These Buttons May Be A Moment Behind
        </div>
      )}
      {freeFoldPromptOpen && canCheck && confirmFreeCheckFold && (
        <div
          className="action-panel__free-fold-guard"
          role="status"
          aria-live="polite"
          data-testid="free-check-fold-guard"
        >
          <span className="action-panel__free-fold-text">Check Is Free. Fold Anyway?</span>
          <div className="action-panel__free-fold-actions">
            <button
              type="button"
              className="action-panel__free-fold-btn action-panel__free-fold-btn--check"
              data-testid="free-check-fold-check"
              onClick={() => {
                setFreeFoldPromptOpen(false);
                haptic.light();
                onAction('check');
              }}
            >
              Check Free
            </button>
            <button
              type="button"
              className="action-panel__free-fold-btn action-panel__free-fold-btn--fold"
              data-testid="free-check-fold-confirm"
              onClick={() => {
                setFreeFoldPromptOpen(false);
                haptic.light();
                onAction('fold');
              }}
            >
              Fold Anyway
            </button>
          </div>
        </div>
      )}
      {/* ═══ THE ROW IS NOT CONDITIONAL. ═══════════════════════════════════
          AUDIT 2026-08-25. This was `{!isRaiseMode && (<div className="action-row">`,
          which quietly reverted Dan's 2026-08-25 item 5 — "these 3 action
          buttons should be on the bottom, and if you click Raise, the action
          slider and other buttons pop open and can OVERLAY the Hero" — back to
          the older behaviour where raise mode REPLACED the whole panel.

          Nothing else in this component or its stylesheet had been reverted
          with it, so five things had been dead ever since:

            - `handleRaiseClick`'s `if (isRaiseMode) { setIsRaiseMode(false) }`
              close branch: the button it belongs to was not on screen;
            - `action-btn--on`, a whole styling rule written for "it stays on
              the row now and a second tap closes the overlay";
            - `aria-expanded={isRaiseMode}`, which could only ever be false;
            - `.action-panel--raise .raise-layout { margin: 0 auto 10px }` —
              a documented gap between the overlay and "the row it floats
              above", floating above nothing;
            - the whole premise of `--sp-bottom-row-h`, which is the measured
              height of THIS row and which every other stylesheet reserves
              against. A row that disappears is a reserve that lies.

          The panel is `position: fixed; bottom: 0`, so the overlay grows the
          panel UPWARD over the felt and this row does not move a pixel. */}
      <div className="action-row">
        {/* FOLD — Always Red, Left */}
        <button
          className="action-btn action-btn--fold"
          onClick={() => {
            if (isFocusGuarded()) return;
            haptic.light(); // FIX 183: Bible V8 §5.4 — fold = light haptic (was medium)
            if (confirmFreeCheckFold && canCheck && !freeFoldPromptOpen) {
              setFreeFoldPromptOpen(true);
              return;
            }
            setFreeFoldPromptOpen(false);
            onAction('fold');
          }}
          disabled={!canFold}
          title={isDesktop ? `Fold (${foldKeyLabel})` : undefined}
          aria-keyshortcuts={isDesktop ? foldKeyLabel : undefined}
          aria-label="Fold"
        >
          <span className="action-btn__label">Fold</span>
          <TapHaptic disabled={!canFold} radius="10px" />
        </button>

        {/* CHECK or CALL — Green, Center */}
        {canCheck ? (
          <button
            className="action-btn action-btn--check"
            onClick={() => {
              if (isFocusGuarded()) return;
              setFreeFoldPromptOpen(false);
              haptic.light(); // FIX 183: Bible V8 §5.4 — check = light haptic (was medium)
              onAction('check');
            }}
            title={isDesktop ? `Check/Call (${callKeyLabel})` : undefined}
            aria-keyshortcuts={isDesktop ? callKeyLabel : undefined}
            aria-label="Check"
          >
            <span className="action-btn__label">Check</span>
            {desktopSprLabel && (
              <span
                className="action-btn__odds"
                style={{ fontSize: '10px', opacity: 0.72, marginTop: '1px' }}
              >
                {desktopSprLabel}
              </span>
            )}
            <TapHaptic radius="10px" />
          </button>
        ) : canCall || shoveOrFold ? (
          <button
            className="action-btn action-btn--call"
            onClick={() => {
              if (isFocusGuarded()) return;
              setFreeFoldPromptOpen(false);
              haptic.light(); // FIX 183: Bible V8 §5.4 — call = light haptic (was medium)
              onAction('call');
            }}
            title={isDesktop ? `Check/Call (${callKeyLabel})` : undefined}
            aria-keyshortcuts={isDesktop ? callKeyLabel : undefined}
            aria-label={`Call ${asBB(callAmount) ?? formatChips(callAmount)}`}
          >
            <span className="action-btn__label">Call</span>
            <span className="action-btn__amount">
              {asBB(callAmount) ?? formatChips(callAmount)}
            </span>
            {showPotOdds && pot > 0 && callAmount > 0 && (
              <span
                className="action-btn__odds"
                style={{ fontSize: '11px', opacity: 0.78, marginTop: '1px' }}
              >
                {Math.round((callAmount / (pot + callAmount)) * 100)}%
                {desktopSprLabel ? ` | ${desktopSprLabel}` : ''}
              </span>
            )}
            <TapHaptic radius="10px" />
          </button>
        ) : (
          <button className="action-btn action-btn--check" disabled>
            <span className="action-btn__label">-</span>
          </button>
        )}

        {/* RAISE — Amber/Orange, Right. Dan 2026-10-22: when no wager is
            legal (a short all-in that did not reopen the betting, a capped
            round) the bar is Fold and Call only - no disabled Raise. */}
        {noWager && !shoveOrFold ? null : shoveOrFold || (canAllIn && !canRaise) ? (
          <button
            className={`action-btn action-btn--allin${
              allInArmed ? ' action-btn--allin-armed' : ''
            }`}
            onClick={() => {
              setFreeFoldPromptOpen(false);
              handleAllIn();
            }}
            title={isDesktop ? `All In (${allInKeyLabel}), Press Again To Confirm` : undefined}
            aria-keyshortcuts={isDesktop ? allInKeyLabel : undefined}
            aria-label={allInArmed ? 'Confirm All In' : 'All In'}
            aria-pressed={allInArmed}
          >
            <span className="action-btn__label">{allInArmed ? 'Confirm All In' : 'All In'}</span>
            {/* 2026-08-20: this printed `maxRaise`. In POT-LIMIT maxRaise is
                the POT CAP, not the stack — so in PLO the button read
                "All In 47" and the tap shoved 300. handleAllIn was fixed to
                dispatch allInThreshold in August with the note that "sending
                an amount that contradicts the action is a trap"; the LABEL
                kept the trap, and the label is the part the player reads. */}
            <span className="action-btn__amount">{wagerAmount(allInThreshold)}</span>
            <TapHaptic radius="10px" />
          </button>
        ) : (
          <button
            className={`action-btn action-btn--raise${isRaiseMode ? ' action-btn--on' : ''}${
              allInArmed ? ' action-btn--allin-armed' : ''
            }`}
            onClick={() => {
              setFreeFoldPromptOpen(false);
              handleRaiseClick();
            }}
            disabled={!canRaise}
            title={isDesktop ? `Raise/Bet (${raiseKeyLabel})` : undefined}
            aria-keyshortcuts={isDesktop ? raiseKeyLabel : undefined}
            /* The button survives the overlay opening now (Dan 2026-08-25,
               item 5), so it is a disclosure control rather than a one-way
               door: say which way the next tap goes. */
            aria-expanded={isRaiseMode}
            aria-label={
              allInArmed
                ? 'Confirm All In'
                : isFixedLimit && minRaise >= allInThreshold
                  ? 'All In'
                  : `${isRaiseMode ? 'Close' : 'Open'} ${wagerVerb} Panel`
            }
          >
            {/* Per PokerBros spec §5.1: the Raise button itself shows ONLY
                the word "Raise" (or "Bet" when no current bet). The actual
                sizing — including 2X/3X/4X preflop presets and 33/50/75/POT
                postflop presets — lives in the bet-sizing panel that opens
                when this button is tapped. We removed the prior "{N} BB"
                sub-label which the user explicitly flagged as wrong. */}
            <span className="action-btn__label">
              {allInArmed
                ? 'Confirm All In'
                : isFixedLimit && minRaise >= allInThreshold
                  ? 'All In'
                  : wagerVerb}
            </span>
            {/* 2026-08-23: in fixed limit the amount is NOT a choice the player
                is about to make in a sizing panel — it is the only legal wager
                on this street. Hiding it (correct for no-limit, per the spec
                note above) would mean tapping blind, so print it. */}
            {isFixedLimit && <span className="action-btn__amount">{wagerAmount(minRaise)}</span>}
            <TapHaptic disabled={!canRaise} radius="10px" />
          </button>
        )}
      </div>
    </div>
  );
}

const ActionPanel = memo(ActionPanelImpl);
export { ActionPanel };
export default ActionPanel;
