import type { ComponentProps } from 'react';
import type { SpadeConsole } from '../console/SpadeConsole';
import { TapHaptic } from '../haptics/TapHaptic';
import { mediaUrl } from '../../utils/mediaBase';
import styles from './CashierActions.module.css';

const actions = [
  {
    id: 'send',
    label: 'Send Out',
    description: 'Move Chips To A Player Or Agent Wallet',
    icon: 'M4 15v5h16v-5M12 15V3m-4 4 4-4 4 4',
  },
  {
    id: 'claim',
    label: 'Claim Back',
    description: 'Reverse An Eligible Chip Send',
    icon: 'M9 4 4 9l5 5M4 9h10a5 5 0 0 1 0 10h-3',
  },
  {
    id: 'ticket',
    label: 'Send Ticket',
    description: 'Issue A Ticket To The Selected Players',
    icon: 'M3 6h18v4a2 2 0 1 0 0 4v4H3v-4a2 2 0 1 0 0-4zm11 0v2m0 3v2m0 3v2',
  },
  {
    id: 'diamonds',
    label: 'Send Diamonds',
    description: 'Transfer Diamonds To One Player',
    icon: 'm3 9 4-5h10l4 5-9 11zM3 9h18M10 4 8 9l4 11 4-11-2-5',
  },
] as const;

export type CashierAction = (typeof actions)[number]['id'];

interface CashierActionsProps {
  players: readonly { name: string }[];
  canManageClaims: boolean;
  transferLocked: boolean;
  claimLocked: boolean;
  onAction: (action: CashierAction) => void;
  onClose: () => void;
}

export default function CashierActions({
  players,
  canManageClaims,
  transferLocked,
  claimLocked,
  onAction,
  onClose,
}: CashierActionsProps) {
  const selected = players.length;
  return (
    <div className={styles.case}>
      <CashierActionHeader
        title="Cashier Actions"
        titleId="cashier-actions-title"
        onClose={onClose}
        help="Choose An Action To Open Its Form. Sending Requires A Player Selection. Select Exactly One Player To Send Diamonds. Claim Back Is Available Without A Selection."
      />
      <div className={styles.selection} role="status">
        <strong>
          {selected === 1
            ? players[0].name
            : selected
              ? 'Selected Players'
              : 'Select A Player To Send'}
        </strong>
        <span>
          {selected} {selected === 1 ? 'Player' : 'Players'} Selected
        </span>
      </div>
      <div className={styles.actions}>
        {actions.map(({ id, label, description, icon }) => (
          <button
            key={id}
            type="button"
            className={styles.action}
            data-action={id}
            aria-label={label}
            aria-describedby={`cashier-action-${id}-details`}
            disabled={
              id === 'claim' ? claimLocked : transferLocked || (id === 'diamonds' && selected !== 1)
            }
            onClick={() => onAction(id)}
          >
            <span className={styles.icon}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d={icon} />
              </svg>
            </span>
            <span className={styles.description}>
              <strong>{label}</strong>
              <small id={`cashier-action-${id}-details`}>
                {id === 'claim' && canManageClaims
                  ? 'Review Available Member Wallet Claims'
                  : description}
              </small>
            </span>
            <span className={styles.arrow}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m10 6 6 6-6 6" />
              </svg>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function CashierActionHeader({
  title,
  titleId,
  onClose,
  closeDisabled,
  help,
}: {
  title: string;
  titleId?: string;
  onClose?: () => void;
  closeDisabled?: boolean;
  help: string;
}) {
  return (
    <>
      <header className={styles.hero}>
        <img
          className={styles.panorama}
          src={mediaUrl('images/cashier/cashier-vault-hero-v1.webp')}
          alt=""
        />
        <span className={styles.medallion} aria-hidden="true">
          <img
            src={mediaUrl('assets/club-buttons/wallets/emblems/wallet-emblem-player-v1.webp')}
            alt=""
          />
        </span>
        <div className={styles.heading}>
          <span>Club Arena</span>
          <h2 id={titleId}>{title}</h2>
        </div>
        {onClose && (
          <button
            type="button"
            className={`${styles.close} sc__close`}
            aria-label="Close"
            data-testid="sc-close"
            disabled={closeDisabled}
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        )}
      </header>
      <details className={styles.help}>
        <summary aria-label={`${title} Help`}>
          <img src={mediaUrl('images/header-help-v4.png')} alt="" />
        </summary>
        <p>{help}</p>
      </details>
    </>
  );
}

const formHelp: Record<string, string> = {
  'Send Out': 'Review The Recipient, Destination Wallet, And Chip Amount Before Sending.',
  'Claim Back': 'Review The Source Wallet, Return Wallet, And Chip Amount Before Claiming.',
  'Send Diamonds':
    'Enter The Diamond Amount, Then Review The Recipient Before Sending. Only One Player Can Be Sent Diamonds At A Time.',
  'Request Chips':
    'Enter How Many Chips You Need. Your Agent Or The Club Owner Decides The Request.',
  'Transaction Receipt':
    'This Is The Recorded Ledger Entry For One Chip Movement. Copy It To Share The Exact Record.',
  'Send Ticket': 'Choose A Funding Wallet And Ticket Value, Then Review The Recipients.',
};

type FormPresentation = Pick<
  ComponentProps<typeof SpadeConsole>,
  | 'title'
  | 'titleId'
  | 'eyebrow'
  | 'pill'
  | 'pillInk'
  | 'plates'
  | 'onClose'
  | 'children'
  | 'className'
>;

/** Cashier transaction forms share the chooser's approved case and vault header. */
export function CashierActionForm({
  title,
  titleId,
  eyebrow,
  pill,
  pillInk,
  plates,
  onClose,
  children,
  className,
}: FormPresentation) {
  return (
    <div className={`${styles.case} ${className ?? ''}`} data-cashier-action-form>
      <CashierActionHeader
        title={title}
        titleId={titleId}
        onClose={onClose}
        help={formHelp[title]}
      />
      <div className={`${styles.selection} ${styles.formStatus}`}>
        <strong>{eyebrow}</strong>
        {pill && <span data-tone={pillInk}>{pill}</span>}
      </div>
      {children}
      {plates && (
        <footer className={styles.formControls}>
          {[plates.secondary, plates.primary].map((control, index) =>
            control ? (
              <button
                key={index}
                type="button"
                className={styles.formButton}
                data-primary={index === 1 ? 'true' : undefined}
                data-tone={control.ink}
                disabled={control.disabled}
                onClick={control.onClick}
              >
                {(control.haptic ?? true) && (
                  <TapHaptic disabled={Boolean(control.disabled)} radius="0px" />
                )}
                {control.label}
              </button>
            ) : null
          )}
        </footer>
      )}
    </div>
  );
}
