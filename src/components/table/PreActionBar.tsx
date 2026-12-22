/**
 * ♠ CLUB ARENA — Pre-Action Bar Component
 * Allows players to queue actions before it's their turn
 */

import { memo, useRef, useCallback, useEffect, type MutableRefObject } from 'react';
import './PreActionBar.css';
import { TapHaptic } from '../haptics/TapHaptic';
import { formatBigBlinds, formatTableChips } from '../../utils/format';

type PreActionType = 'fold' | 'check' | 'call' | 'callAny';

/* Dan 2026-12-13: "REMOVE THE CIRCLE OVER EACH WORD IN THE FRAME AND CENTER
   THE WORDS INSIDE THERE FRAME." The toggle dot above each label is gone; the
   word sits alone in the centre of its frame. A queued choice is shown by the
   button itself: it lights and the others dim (PreActionBar.css). Do not
   bring the dot, a check mark or an outline box back. */

/** FIX 185: Bible V8 §4.15 — Added 'call' (auto_call) distinct from 'callAny' (auto_call_any) */
interface PreActionBarProps {
  canCheck: boolean;
  isMyTurn: boolean;
  preAction: 'fold' | 'check' | 'call' | 'callAny' | null;
  onPreActionChange: (action: 'fold' | 'check' | 'call' | 'callAny' | null) => void;
  /** Current bet amount to display on the Call button */
  currentBet?: number;
  /** Format Call button in big blinds when player enabled BB display. */
  showStackInBB?: boolean;
  /** Alias for showStackInBB used by TablePage so pot/seat BB contract count stays exact. */
  displayInBB?: boolean;
  /** Big blind used for BB formatting (0 hides BB conversion and keeps chips). */
  displayBigBlind?: number;
  /** Optional ref mirroring the mounted bar's press handler for desktop keyboard shortcuts. */
  handlerRef?: MutableRefObject<
    ((action: 'fold' | 'check' | 'call' | 'callAny' | null) => void) | null
  >;
  /** Wave 2 Lightning: label out-of-turn priced fold explicitly as Fast Fold. */
  lightningFastFold?: boolean;
}

function PreActionBarImpl({
  canCheck,
  isMyTurn,
  preAction,
  onPreActionChange,
  currentBet = 0,
  showStackInBB = false,
  displayInBB = false,
  displayBigBlind,
  handlerRef,
  lightningFastFold = false,
}: PreActionBarProps) {
  // ── Hooks MUST be called unconditionally (React rules-of-hooks) ──────────
  const swipeStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  if (handlerRef) handlerRef.current = onPreActionChange;
  useEffect(() => {
    return () => {
      if (handlerRef) handlerRef.current = null;
    };
  }, [handlerRef]);

  // Phase 2 T1-08: spec §5.3 — "You can also SLIDE between them (swipe gesture
  // to switch selection)". The active button list is computed dynamically
  // because the middle slot swaps between Check / Call <amount> based on
  // whether a bet is pending. Swipe distance >= 40px steps to the adjacent
  // toggle in the rendered order; left = next, right = previous.
  const visibleOrder: PreActionType[] = canCheck
    ? ['fold', 'check', 'callAny']
    : currentBet > 0
      ? ['fold', 'call', 'callAny']
      : ['fold', 'callAny'];

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    // Mouse drag is fine, but ignore secondary buttons / touch-pen contexts.
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (swipeStart.current && swipeStart.current.id !== e.pointerId) {
      swipeStart.current = null;
      return;
    }
    swipeStart.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }, []);

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const start = swipeStart.current;
      swipeStart.current = null;
      if (!start || start.id !== e.pointerId) return;
      const dx = e.clientX - start.x;
      if (Math.abs(dx) <= Math.abs(e.clientY - start.y)) return;
      if (Math.abs(dx) < 40) return; // tap, not swipe — let the button click fire
      // A swipe that begins and ends on the SAME button still produces a
      // click, so the gesture would both step the selection and toggle the
      // button under the finger. Suppress that one click.
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
      /* A SWIPE NEVER ARMS CALL ANY (Dan 2026-11-24, CoachTim68).
         Call Any is the one uncapped pre-action: it can put the whole stack
         in. A finger that slid while pressing Fold on a phone used to arm it
         (a rightward drag with nothing selected landed on the right edge),
         and the player saw a fold become an all in. Call Any now arms only
         from a tap on its own button; a swipe steps among the others. */
      const swipeable: PreActionType[] = visibleOrder.filter((a) => a !== 'callAny');
      if (swipeable.length === 0) return;
      const currentIdx = preAction ? swipeable.indexOf(preAction) : -1;
      // Swipe left (negative dx) → step right in the row; swipe right → step left.
      const direction = dx < 0 ? 1 : -1;
      let nextIdx: number;
      if (currentIdx === -1) {
        // No selection yet (or Call Any, which a swipe never moves to or
        // from): start at the left edge for swipe-left, right edge for
        // swipe-right, of the swipeable choices.
        if (preAction === 'callAny') return;
        nextIdx = direction > 0 ? 0 : swipeable.length - 1;
      } else {
        nextIdx = currentIdx + direction;
        if (nextIdx < 0 || nextIdx >= swipeable.length) return; // edge stop
      }
      onPreActionChange(swipeable[nextIdx]);
    },
    [preAction, visibleOrder, onPreActionChange]
  );

  /**
   * ═══ AN ARMED PRE-ACTION THE PLAYER CANNOT SEE OR CANCEL ═══════════════════
   * AUDIT 2026-08-25.
   *
   * The middle slot is conditional: Check exists only while `canCheck`, and
   * Call exists only while a bet is outstanding. Both of those change DURING a
   * street, and the armed selection did not follow them.
   *
   * Arm "Check" in the big blind with no raisers, then somebody raises. The
   * Check button unmounts. `preAction` is still 'check', so the bar is still in
   * its armed state and the engine is still holding `auto_check` for this hand
   * — but there is no lit toggle on screen, and no button left to tap to turn
   * it off. Dan removed the "AUTO FOLD / Cancel" strip on 2026-08-21 (it read
   * as a standing instruction across hands), which is right, and it means the
   * lit toggle is now the ONLY way to disarm. Take the toggle away and the
   * player is holding a pre-action they can neither see nor cancel.
   *
   * Facing a bet with auto_check armed is also not a thing the engine can
   * honour, so the arm was worthless as well as invisible.
   *
   * Clearing it goes through the parent, which is what tells the ENGINE to
   * clear too — a local-only reset would leave the server still holding it,
   * which is the same trap with the display fixed.
   *
   * The effect runs before the `isMyTurn` early return below on purpose:
   * hooks cannot be conditional, and this is exactly the case where the bar is
   * about to stop rendering.
   */
  /**
   * Dan 2026-08-28 (CRITICAL, companion to the engine guard): the moment the
   * armed 'call' price RISES — a raise arrived — the toggle disarms on
   * screen, immediately, through the parent (which also tells the engine to
   * clear). The engine independently refuses to fire an auto_call past the
   * armed price, so this is the visible half of that guarantee, not the only
   * half. The price at arm time is snapshotted here because `currentBet` is
   * a live prop: comparing it to itself would never trip.
   */
  const armedCallPriceRef = useRef<number | null>(null);
  useEffect(() => {
    if (preAction === 'call') {
      if (armedCallPriceRef.current === null) armedCallPriceRef.current = currentBet;
    } else {
      armedCallPriceRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preAction]);

  useEffect(() => {
    if (preAction && !visibleOrder.includes(preAction)) {
      onPreActionChange(null);
    } else if (
      preAction === 'call' &&
      armedCallPriceRef.current !== null &&
      currentBet > armedCallPriceRef.current
    ) {
      // The price went up — the button the player pressed no longer exists.
      onPreActionChange(null);
    }
    // visibleOrder is rebuilt every render; depend on what actually decides it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preAction, canCheck, currentBet]);

  // Don't render when it's the player's turn (they should use main action buttons)
  if (isMyTurn) {
    return null;
  }

  const handleToggle = (action: PreActionType) => {
    if (suppressNextClickRef.current) return; // this click is the tail of a swipe
    // If clicking the same action, deselect it
    if (preAction === action) {
      onPreActionChange(null);
    } else {
      onPreActionChange(action);
    }
  };

  // Bible V8 §4.15: auto_check_fold — "check if possible, otherwise fold"
  const foldLabel = canCheck ? 'Check/Fold' : lightningFastFold ? 'Fast Fold' : 'Fold';
  const useBB = showStackInBB || displayInBB;
  const formattedCallAmount =
    (useBB && displayBigBlind && displayBigBlind > 0
      ? formatBigBlinds(currentBet, displayBigBlind)
      : null) ?? formatTableChips(currentBet);

  /**
   * Dan 2026-08-21 (bug list item 15): the "AUTO FOLD / Cancel" strip is gone.
   *
   * It read as a standing instruction that outlived the hand — players saw
   * "AUTO FOLD" and reasonably believed every future hand would be folded for
   * them. A pre-action only ever applies to the hand in progress, so the armed
   * state now shows exactly where the player set it: the lit button itself
   * (the others dim, Dan 2026-12-13), which clears the moment the hand ends.
   * Tapping the lit toggle again disarms it — the old Cancel button's job.
   *
   * Do not reintroduce the strip.
   */

  return (
    <div
      className={`pre-action-bar notranslate${preAction ? ' pre-action-bar--armed' : ''}`}
      translate="no"
      data-armed={preAction || undefined}
      // The row owns horizontal slides. Its parent also handles table swipes.
      onTouchStart={(event) => event.stopPropagation()}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (swipeStart.current = null)}
    >
      <div className="pre-action-buttons">
        {/* Bible V8 §4.15: auto_fold / auto_check_fold */}
        <button
          type="button"
          className={`pre-action-btn fold ${preAction === 'fold' ? 'active' : ''}`}
          aria-pressed={preAction === 'fold'}
          onClick={() => handleToggle('fold')}
          title={
            canCheck
              ? 'Check If Possible, Fold If Forced To Act'
              : lightningFastFold
                ? 'Fast Fold To Next Hand Immediately'
                : 'Fold When Action Reaches You'
          }
        >
          <span
            className={`pre-action-btn__label${canCheck || lightningFastFold ? ' pre-action-btn__label--long' : ''}`}
          >
            {foldLabel}
          </span>
          <TapHaptic radius="8px" />
        </button>

        {/* Bible V8 §4.15: auto_check */}
        {canCheck && (
          <button
            type="button"
            className={`pre-action-btn check ${preAction === 'check' ? 'active' : ''}`}
            aria-pressed={preAction === 'check'}
            onClick={() => handleToggle('check')}
            title="Check When Action Reaches You"
          >
            <span className="pre-action-btn__label">Check</span>
            <TapHaptic radius="8px" />
          </button>
        )}

        {/* FIX 185: Bible V8 §4.15: auto_call — call current bet (distinct from call any) */}
        {!canCheck && currentBet > 0 && (
          <button
            type="button"
            className={`pre-action-btn call ${preAction === 'call' ? 'active' : ''}`}
            aria-pressed={preAction === 'call'}
            onClick={() => handleToggle('call')}
            /* House rule 5: never print a raw number. Format in BB when BB display
               is active, otherwise comma-formatted table chips. */
            title={`Call ${formattedCallAmount} When Action Reaches You`}
          >
            {/* The branch is already inside `currentBet > 0`; the second test
                that used to be here could never be false. */}
            <span className="pre-action-btn__label">Call {formattedCallAmount}</span>
            <TapHaptic radius="8px" />
          </button>
        )}

        {/* Bible V8 §4.15: auto_call_any — call any bet including subsequent raises */}
        <button
          type="button"
          className={`pre-action-btn call-any ${preAction === 'callAny' ? 'active' : ''}`}
          aria-pressed={preAction === 'callAny'}
          onClick={() => handleToggle('callAny')}
          title="Call Any Bet When Action Reaches You"
        >
          <span className="pre-action-btn__label">Call Any</span>
          <TapHaptic radius="8px" />
        </button>
      </div>
    </div>
  );
}

const PreActionBar = memo(PreActionBarImpl);
export { PreActionBar };
export default PreActionBar;
