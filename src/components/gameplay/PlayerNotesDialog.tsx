import { useEffect, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useOwnTurnActive } from '../../hooks/useOwnTurnActive';
import PlayerNotesPanel from './PlayerNotesPanel';
import styles from './PlayerNotesPanel.module.css';

export function PlayerNotesDialog({
  targetUserId,
  targetName,
  targetAvatar,
  initialDraft,
  onClose,
  aboveDialogs = false,
}: {
  targetUserId?: string;
  targetName?: string;
  targetAvatar?: string;
  /** Text a new note starts with, or that is added to an existing one. */
  initialDraft?: string;
  onClose: () => void;
  /**
   * Opened from a post-it beside a name, which can sit inside another dialog
   * (Find A Player, a tournament's Watch dialog): stack above every dialog.
   */
  aboveDialogs?: boolean;
}) {
  /* YOUR TURN COMES FIRST (2026-12-30). A note is written at the table, and
     this dialog covered the action buttons with a backdrop that also took the
     tap, so a player typing could be timed out of the hand. While any table
     waits on the viewer the note steps up out of the way: no backdrop, no
     focus trap, the buttons underneath are pressable. It never closes and the
     draft is untouched, the Hero Hub's rule (HeroHubPanel `isHeroTurn`). */
  const yielding = useOwnTurnActive();
  const ref = useFocusTrap<HTMLDivElement>(true, undefined, yielding);
  useEffect(() => {
    if (!yielding) return;
    /* A phone's keyboard stands exactly where the buttons are. Put it away
       once, as the turn arrives; tapping the note brings it back. */
    const field = document.activeElement;
    if (
      field instanceof HTMLElement &&
      ref.current?.contains(field) &&
      field.matches('textarea, input') &&
      window.matchMedia?.('(pointer: coarse)').matches
    )
      field.blur();
  }, [yielding, ref]);
  /* Above another dialog the note owns the keyboard. The hand review and the
     hand history panel keep their own document-level focus traps and Escape
     handlers, which saw focus outside themselves and pulled it back on every
     Tab, and closed themselves on Escape under the open note. So here a key
     never leaves the note: Escape closes the note, and Tab cycles inside it
     (the shared trap listens on the document too, so it is done here). */
  const ownKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!aboveDialogs) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || yielding || !ref.current) return;
    const focusable = Array.from(
      ref.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    const inside = !!active && focusable.includes(active);
    if (!inside || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  return createPortal(
    <div
      className={[
        styles.overlay,
        aboveDialogs ? styles.overlayAboveDialogs : '',
        yielding ? styles.overlayYield : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-yields-to-turn={yielding || undefined}
      onClick={onClose}
    >
      <div
        ref={ref}
        className={styles.dialog}
        role="dialog"
        aria-modal={!yielding}
        aria-label="Player Notes"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={ownKeyboard}
      >
        <PlayerNotesPanel
          targetUserId={targetUserId}
          targetName={targetName}
          targetAvatar={targetAvatar}
          initialDraft={initialDraft}
          onClose={onClose}
        />
      </div>
    </div>,
    document.body
  );
}
