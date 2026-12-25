import type { ReactNode } from 'react';
import '../console/SpadeConsole.css';
import type { ConsoleInk, PlateButtonProps } from '../console/SpadeConsole';
import { TapHaptic } from '../haptics/TapHaptic';
import { CashierActionHeader } from './CashierActions';
import actions from './CashierActions.module.css';
import styles from './CashierDialogFrame.module.css';

interface CashierDialogFrameProps {
  title: string;
  titleId?: string;
  eyebrow: string;
  subtitle?: string;
  pill?: string;
  pillInk?: ConsoleInk;
  /** What the "?" in the header opens. */
  help: string;
  /** Left out while money is moving: the X is then not rendered at all. */
  onClose?: () => void;
  closeDisabled?: boolean;
  /** Left out where the dialog has one action, printed with its content. */
  plates?: { secondary: PlateButtonProps; primary: PlateButtonProps };
  className?: string;
  children: ReactNode;
}

/**
 * THE CASHIER'S DIALOG (Dan 2026-12-24): the vault header, status strip, case
 * and keys that Send Out and Claim Back wear, for every other Cashier and
 * wallet dialog. It replaces the spade console on them.
 *
 * The head and the foot hold still and only the body scrolls, so an action is
 * never carried off the screen; put `sc-held` on the box around it. The `sc`
 * names are the hooks `sc-held`, the focus trap and the wallet sheets read.
 */
export function CashierDialogFrame({
  title,
  titleId,
  eyebrow,
  subtitle,
  pill,
  pillInk = 'blue',
  help,
  onClose,
  closeDisabled,
  plates,
  className = '',
  children,
}: CashierDialogFrameProps) {
  return (
    <div
      className={`${actions.case} ${styles.frame} sc sc--sd ${className}`.trim()}
      data-cashier-dialog-frame
    >
      <div className={`${styles.head} sc__head`}>
        <CashierActionHeader
          title={title}
          titleId={titleId}
          onClose={onClose}
          closeDisabled={closeDisabled}
          help={help}
        />
        <div className={`${actions.selection} ${actions.formStatus} ${styles.status}`}>
          <strong>
            {eyebrow}
            {subtitle && <small>{subtitle}</small>}
          </strong>
          {pill && <span data-tone={pillInk}>{pill}</span>}
        </div>
      </div>
      <div className={`${styles.body} sc__body`}>{children}</div>
      {plates && (
        <footer className={`${styles.foot} sc__foot`}>
          {([plates.secondary, plates.primary] as const).map(
            (
              { label, ink, haptic, buttonRef, href: _href, className: extra, ...button },
              index
            ) => (
              <button
                key={index}
                type="button"
                {...button}
                ref={buttonRef}
                className={`${actions.formButton} ${extra ?? ''}`.trim()}
                data-primary={index === 1 ? 'true' : undefined}
                data-tone={ink}
              >
                {(haptic ?? true) && <TapHaptic disabled={Boolean(button.disabled)} radius="0px" />}
                <span className={`${styles.label} sc-plate__text`}>{label}</span>
              </button>
            )
          )}
        </footer>
      )}
    </div>
  );
}
