/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ARENA — Empty State Component
 * ═══════════════════════════════════════════════════════════════════════════════
 * Reusable component for displaying empty data scenarios with call-to-action
 */

import { ReactNode } from 'react';
import { formatPopupText } from '../../utils/popupStyle';
import styles from './EmptyState.module.css';

export type EmptyStateTone = 'empty' | 'error' | 'permission' | 'success';

interface EmptyStateAction {
  label: string;
  onClick: () => void;
}

interface EmptyStateProps {
  icon?: ReactNode;
  eyebrow?: string;
  tone?: EmptyStateTone;
  title: string;
  description?: string;
  action?: EmptyStateAction;
  secondaryAction?: EmptyStateAction;
  children?: ReactNode;
}

// Keep state icons inline so error and access screens work even if assets fail.
const statePaths: Record<string, string> = {
  LOCK: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  CLUB: 'M10 20h4 M12 16v4 M8 10a4.5 4.5 0 1 1 8 0 4 4 0 1 1-4 5 4 4 0 1 1-4-5Z',
  PLAYER: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-2a8 6 0 0 1 16 0v2',
  TABLE: 'M8 5h8a7 7 0 1 1 0 14H8A7 7 0 0 1 8 5Z M8 9h8a3 3 0 1 1 0 6H8a3 3 0 0 1 0-6Z',
  HAND: 'M10 6h11v15H10z M7 18l-5-14 10-3 1 2 M15.5 10l2.5 3.5-2.5 3.5-2.5-3.5Z',
  FAULT: 'M12 3 2 21h20L12 3Z M12 10v4 M12 17v.3',
  ROUTE: 'M4 5h9a3.5 3.5 0 0 1 0 7H9a3.5 3.5 0 0 0 0 7h11 M17 16l3 3-3 3',
  UNION:
    'M7 7h10 M6 8l5 9 M18 8l-5 9 M7 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M21 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M14 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
};

export function EmptyState({
  icon,
  eyebrow = 'Club Arena',
  tone = 'empty',
  title,
  description,
  action,
  secondaryAction,
  children,
}: EmptyStateProps) {
  const path =
    typeof icon === 'string' && Object.prototype.hasOwnProperty.call(statePaths, icon)
      ? statePaths[icon]
      : null;
  const liveRole = tone === 'error' ? 'alert' : 'status';

  return (
    <section
      className={`${styles.container} ${styles[tone] || ''}`}
      role={liveRole}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
    >
      <div className={styles.content}>
        <div className={styles.beacon} aria-hidden="true">
          {path ? (
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={path} />
            </svg>
          ) : (
            <span className={styles.beaconCore}>{icon || 'SP'}</span>
          )}
        </div>
        <span className={styles.eyebrow}>{formatPopupText(eyebrow)}</span>
        <h3 className={styles.title}>{formatPopupText(title)}</h3>
        {description && <p className={styles.description}>{formatPopupText(description)}</p>}
        {(action || secondaryAction) && (
          <div className={styles.actions}>
            {action && (
              <button type="button" className={styles.actionButton} onClick={action.onClick}>
                {formatPopupText(action.label)}
              </button>
            )}
            {secondaryAction && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={secondaryAction.onClick}
              >
                {formatPopupText(secondaryAction.label)}
              </button>
            )}
          </div>
        )}
        {children}
      </div>
    </section>
  );
}

// Preset empty states for common scenarios
export function NoClubsEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <EmptyState
      icon="CLUB"
      eyebrow="Club Network"
      title="No Clubs Yet"
      description="Create Your First Club Or Join An Existing One To Start Playing."
      action={{ label: 'Create Club', onClick: onCreate }}
    />
  );
}

export function NoTablesEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <EmptyState
      icon="TABLE"
      eyebrow="Live Games"
      title="No Active Tables"
      description="Create A Table To Start A Game."
      action={{ label: 'Create Table', onClick: onCreate }}
    />
  );
}

export function NoMembersEmpty({ onInvite }: { onInvite: () => void }) {
  return (
    <EmptyState
      icon="PLAYER"
      eyebrow="Club Roster"
      title="No Members Yet"
      description="Invite Players To Join Your Club."
      action={{ label: 'Invite Players', onClick: onInvite }}
    />
  );
}

export function NoHistoryEmpty() {
  return (
    <EmptyState
      icon="HAND"
      eyebrow="Hand Archive"
      title="No Hand History"
      description="Your Played Hands Will Appear Here."
    />
  );
}

export function LoadingState({ message = 'Loading...' }: { message?: string }) {
  return (
    <div className={styles.loadingContainer} role="status" aria-live="polite">
      <div className={styles.loadingBeacon} aria-hidden="true">
        <span />
      </div>
      <p className={styles.loadingText}>{formatPopupText(message)}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <EmptyState
      icon="FAULT"
      eyebrow="Recovery Required"
      tone="error"
      title="This Surface Could Not Load"
      description={message}
      action={onRetry ? { label: 'Try Again', onClick: onRetry } : undefined}
    />
  );
}

export function PermissionState({
  title = 'Access Restricted',
  description,
  action,
}: {
  title?: string;
  description: string;
  action?: EmptyStateAction;
}) {
  return (
    <EmptyState
      icon="LOCK"
      tone="permission"
      title={title}
      description={description}
      action={action}
    />
  );
}
