/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  maintenanceBreakDialog — live countdown popup for maintenance break denials
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * When a player tries to enter a Free Buy or any tournament during a
 * maintenance break (or platform freeze), a transient toast alone is easy to
 * miss and leaves the player staring at the same screen thinking the button is
 * broken.
 *
 * One <MaintenanceBreakDialogHost /> is mounted at the app root beside
 * <SignUpHost />. Calling `showMaintenanceBreakDialog(...)` opens this modal
 * with a live second-by-second countdown driven by `useEntryFreeze()`, and
 * updates live to "Registration Is Open Now" the instant entry reopens.
 *
 * Copy rules (CLAUDE.md 5.7 / 10.7): Title Case, no em dashes, no clock times.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { SpadeConsole } from '../console/SpadeConsole';
import { useEntryFreeze } from '../../hooks/useEntryFreeze';
import { formatClock } from '../../utils/entryFreeze';
import './maintenanceBreakDialog.css';

export interface MaintenanceBreakDialogOptions {
  /** Tournament name shown in the console eyebrow when known. */
  tournamentName?: string | null;
  /** Invoked when the player taps the primary CTA after the break ends. */
  onRetry?: () => void | Promise<void>;
  /** Optional custom Title Case label for the post-break primary CTA. */
  retryLabel?: string;
}

interface ActiveDialog {
  id: number;
  opts: MaintenanceBreakDialogOptions;
}

let openDialog: ((req: ActiveDialog) => void) | null = null;
let pendingDialog: ActiveDialog | null = null;
let counter = 0;

/**
 * Open the maintenance break popup with live countdown timer.
 * Safe no-op when the host is not mounted (e.g. isolated hook unit tests);
 * if the lazy host is still mounting, holds the request until it attaches.
 */
export function showMaintenanceBreakDialog(opts: MaintenanceBreakDialogOptions = {}): void {
  const req: ActiveDialog = { id: ++counter, opts };
  if (openDialog) {
    openDialog(req);
  } else {
    pendingDialog = req;
  }
}

export function MaintenanceBreakDialogHost() {
  const [active, setActive] = useState<ActiveDialog | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);

  useEffect(() => {
    openDialog = (req) => setActive(req);
    if (pendingDialog) {
      const queued = pendingDialog;
      pendingDialog = null;
      setActive(queued);
    }
    return () => {
      openDialog = null;
    };
  }, []);

  const close = useCallback(() => {
    setActive(null);
  }, []);

  useEffect(() => {
    if (!active) return;
    restoreFocusRef.current = document.activeElement;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    const focusTimer = setTimeout(() => {
      const btn = cardRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])');
      (btn ?? cardRef.current)?.focus();
    }, 30);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(focusTimer);
      const back = restoreFocusRef.current as HTMLElement | null;
      if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
    };
  }, [active, close]);

  if (!active) return null;

  return (
    <MaintenanceBreakDialogBody
      id={active.id}
      tournamentName={active.opts.tournamentName}
      onRetry={active.opts.onRetry}
      retryLabel={active.opts.retryLabel}
      cardRef={cardRef}
      onClose={close}
    />
  );
}

function MaintenanceBreakDialogBody({
  id,
  tournamentName,
  onRetry,
  retryLabel,
  cardRef,
  onClose,
}: {
  id: number;
  tournamentName?: string | null;
  onRetry?: () => void | Promise<void>;
  retryLabel?: string;
  cardRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const { freeze, secondsLeft } = useEntryFreeze();
  const countdownReachedZero = freeze.frozen && freeze.endsAtMs !== null && secondsLeft === null;
  const isOpenNow = !freeze.frozen || countdownReachedZero;
  const hasTimer = freeze.frozen && secondsLeft !== null;
  const clock = hasTimer ? formatClock(secondsLeft) : null;

  const headline = isOpenNow
    ? 'Maintenance Break Complete'
    : hasTimer
      ? 'We Are On A 5-Minute Maintenance Break'
      : 'We Are On A Short Maintenance Break';

  const copy = isOpenNow
    ? onRetry
      ? 'Registration Is Open Now. Tap Below To Enter.'
      : 'Registration Is Open Now. Close This Notice To Enter.'
    : hasTimer
      ? 'Your Chips And Seats Are Safe. You Can Register Again When The Timer Ends.'
      : 'Your Chips And Seats Are Safe. Registration Will Reopen Shortly.';

  const primaryLabel = isOpenNow ? retryLabel || 'Break Over, Enter Now' : 'Got It';

  const handlePrimaryClick = () => {
    onClose();
    if (isOpenNow && onRetry) {
      void onRetry();
    }
  };

  return (
    <div
      className="maint-break-dialog-overlay"
      data-testid="maintenance-break-dialog"
      onClick={onClose}
    >
      <div
        className={`maint-break-dialog-modal sc-held${isOpenNow ? ' maint-break-dialog-modal--ready' : ''}`}
        ref={cardRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`maint-break-title-${id}`}
      >
        <SpadeConsole
          family="shark"
          onClose={onClose}
          as="div"
          eyebrow={tournamentName || 'Tournament Registration'}
          title="Maintenance Break"
          titleId={`maint-break-title-${id}`}
          pill={isOpenNow ? 'Open' : (clock ?? 'Paused')}
          pillInk={isOpenNow ? 'blue' : 'gold'}
          plates={{
            primary: {
              label: primaryLabel,
              ink: 'white',
              onClick: handlePrimaryClick,
            },
          }}
        >
          <div className="maint-break-dialog__body">
            <p className="maint-break-dialog__headline">{headline}</p>
            <p className="maint-break-dialog__copy">{copy}</p>

            <div
              className={`maint-break-dialog__timer-box${isOpenNow ? ' maint-break-dialog__timer-box--open' : ''}`}
              role="status"
              aria-live="polite"
              data-testid="maintenance-break-dialog-timer"
            >
              {isOpenNow ? (
                <>
                  <span className="maint-break-dialog__timer-label">Registration Status</span>
                  <span className="maint-break-dialog__timer-value">Open Now</span>
                </>
              ) : hasTimer && clock ? (
                <>
                  <span className="maint-break-dialog__timer-label">You Can Register In</span>
                  <span className="maint-break-dialog__timer-value">{clock}</span>
                </>
              ) : (
                <>
                  <span className="maint-break-dialog__timer-label">Registration Status</span>
                  <span className="maint-break-dialog__timer-status">Opening Shortly</span>
                </>
              )}
            </div>
          </div>
        </SpadeConsole>
      </div>
    </div>
  );
}

export default showMaintenanceBreakDialog;
