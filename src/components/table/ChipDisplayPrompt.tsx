/**
 * "ARE YOU SURE?" BEFORE A CLICK SWITCHES CHIPS / BB (Dan 2026-12-25)
 *
 * Deliberately not a modal. It can open while the player's clock is running, so
 * it has no backdrop, never takes the keyboard from the table and stays above
 * the action bar: Fold, Call and Raise are always reachable. A press anywhere
 * else closes it.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SpadeConsole } from '../console/SpadeConsole';
import type { ChipPress } from '../../hooks/useHoldToSwitchChipDisplay';
import './ChipDisplayPrompt.css';

const EDGE_PX = 8;
const GAP_PX = 14;
/** What the question must never cover. */
const ACTION_BAR_SELECTOR = '.action-panel-wrapper, .action-panel';

/** Where the action bar under this press begins; the screen's foot when there is none. */
function actionBarTop(left: number, right: number): number {
  let top = window.innerHeight;
  for (const el of document.querySelectorAll(ACTION_BAR_SELECTOR)) {
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && box.left < right && box.right > left) {
      top = Math.min(top, box.top);
    }
  }
  return top;
}

export function ChipDisplayPrompt({
  at,
  toBB,
  onConfirm,
  onCancel,
}: {
  at: ChipPress;
  toBB: boolean;
  onConfirm: (stopAsking: boolean) => void;
  onCancel: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const messageId = useId();
  const [stopAsking, setStopAsking] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const position = () => {
      const { width, height } = root.getBoundingClientRect();
      const left = Math.max(
        EDGE_PX,
        Math.min(at.x - width / 2, window.innerWidth - width - EDGE_PX)
      );
      const floor = actionBarTop(left, left + width) - EDGE_PX - height;
      const below = at.y + GAP_PX;
      const top = below <= floor ? below : at.y - GAP_PX - height;
      const next = { left, top: Math.max(EDGE_PX, Math.min(top, floor)) };
      setPlace((prev) => (prev?.left === next.left && prev.top === next.top ? prev : next));
    };
    position();
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    };
  }, [at]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onCancel();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape is also Fold at the table. With this open it only closes this.
      e.preventDefault();
      e.stopImmediatePropagation();
      onCancel();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onCancel]);

  return createPortal(
    <div
      ref={rootRef}
      className="chip-display-prompt ac-popup"
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}
      /* React events cross the portal: a replay would take this as Play. */
      onClick={(e) => e.stopPropagation()}
    >
      <SpadeConsole
        as="div"
        title="Are You Sure?"
        titleId={titleId}
        pill={toBB ? 'BB' : 'Chips'}
        pillInk="blue"
        onClose={onCancel}
        plates={{
          secondary: { label: 'Cancel', onClick: onCancel },
          primary: { label: 'Switch', ink: 'white', onClick: () => onConfirm(stopAsking) },
        }}
      >
        <p id={messageId} className="sc-copy sc-copy--center chip-display-prompt__message">
          {toBB
            ? 'Show Every Chip Amount In Big Blinds?'
            : 'Show Every Chip Amount As Chip Totals?'}
        </p>
        <label className="chip-display-prompt__again">
          <input
            type="checkbox"
            checked={stopAsking}
            onChange={(e) => setStopAsking(e.target.checked)}
          />
          {"Don't Ask Again"}
        </label>
      </SpadeConsole>
    </div>,
    document.body
  );
}
