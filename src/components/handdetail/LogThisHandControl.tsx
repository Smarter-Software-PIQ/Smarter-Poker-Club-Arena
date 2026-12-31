/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  LOG THIS HAND CONTROL — Previous Hands -> Log This Hand -> Review My Play
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Lets a seated player save a completed Club Arena hand to World Hub Personal
 * Assistant without leaving the table, and open the review in a new tab.
 */

import { KEYBOARD_OWNER_SELECTOR } from '../../lib/actionLane';
import type React from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { IS_NATIVE_BUILD, isNativePlatform } from '../../lib/appBase';
import { openInBrowser } from '../../lib/openExternal';
import { masterBus } from '../../core/MasterBus';
import { useLogHandToAssistant } from '../../hooks/useLogHandToAssistant';
import { isCanonicalUuid } from '../../services/SavedHandsService';
import { useTagHandIcon } from '../../hooks/useTagHandIcon';
import './LogThisHandControl.css';

export type LogThisHandVariant = 'default' | 'compact' | 'hud';

export interface LogThisHandControlProps {
  handId: string | null | undefined;
  accountId: string | null | undefined;
  compact?: boolean;
  variant?: LogThisHandVariant;
  /** Optional pre-hydrated saved row ID (e.g. from batch saved-status lookup). */
  initialSavedHandId?: string | null;
  /**
   * Register the Shift+L hotkey trigger with the table's central keyboard hook
   * (`useTableKeyboard`), keeping one keyboard owner across multi-table instances.
   */
  registerHotkey?: (handler: (() => void) | null) => void;
  /**
   * Enable a standalone desktop `Shift+L` listener when mounted outside
   * `useTableKeyboard`. Ignored whenever `registerHotkey` is supplied; defaults
   * to `true` for `variant="hud"` without `registerHotkey`.
   */
  enableShortcut?: boolean;
  /**
   * Visually hide the HUD control (e.g. while the bet/raise sizing slider is open)
   * WITHOUT unmounting it, so any in-flight save POST is never aborted.
   */
  hidden?: boolean;
}

function hasOpenModalInDocument(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector(KEYBOARD_OWNER_SELECTOR));
}

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function') {
    const attr = el.getAttribute('contenteditable');
    if (attr === '' || attr === 'true') return true;
  }
  if (
    typeof el.closest === 'function' &&
    el.closest('[contenteditable="true"], [contenteditable=""]')
  ) {
    return true;
  }
  return false;
}

export default function LogThisHandControl({
  handId,
  accountId,
  compact = false,
  variant,
  initialSavedHandId = null,
  registerHotkey,
  enableShortcut,
  hidden = false,
}: LogThisHandControlProps) {
  const resolvedVariant: LogThisHandVariant = variant ?? (compact ? 'compact' : 'default');
  const isHud = resolvedVariant === 'hud';

  const { status, errorMessage, reviewUrl, canLog, logThisHand, retry } = useLogHandToAssistant({
    handId,
    accountId,
    initialSavedHandId,
  });

  /* The HUD tile wears the previous-hand tile's painted frame (Dan 2026-12-13). */
  const tagIcon = useTagHandIcon(false);
  const tagSavedIcon = useTagHandIcon(true);
  const tile = (saved = false) => (
    <img className="lth__tile-img" src={saved ? tagSavedIcon : tagIcon} alt="" draggable={false} />
  );

  const validHand = isCanonicalUuid(handId) && canLog;
  const canTriggerHotkey = validHand && !hidden && (status === 'idle' || status === 'error');

  const triggerRef = useRef<() => void>(() => {});
  triggerRef.current = () => {
    if (!validHand || hidden) return;
    if (status === 'error') {
      void retry();
    } else if (status === 'idle') {
      void logThisHand();
    }
  };

  useEffect(() => {
    if (!registerHotkey) return;
    if (!canTriggerHotkey) {
      registerHotkey(null);
      return;
    }
    registerHotkey(() => triggerRef.current());
    return () => registerHotkey(null);
  }, [registerHotkey, canTriggerHotkey]);

  const shouldBindStandaloneShortcut =
    !registerHotkey && (enableShortcut ?? isHud) && canTriggerHotkey;

  useEffect(() => {
    if (!shouldBindStandaloneShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.repeat ||
        event.isComposing
      ) {
        return;
      }
      if (typeof event.key !== 'string' || event.key.toLowerCase() !== 'l') return;
      if (hasOpenModalInDocument()) return;
      if (
        isEditableShortcutTarget(event.target) ||
        isEditableShortcutTarget(typeof document !== 'undefined' ? document.activeElement : null)
      ) {
        return;
      }
      event.preventDefault();
      triggerRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shouldBindStandaloneShortcut]);

  const handleOpenReview = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (!reviewUrl) return;
      event.preventDefault();
      if (IS_NATIVE_BUILD && isNativePlatform()) {
        openInBrowser(reviewUrl);
        return;
      }
      // Open inside the in-app "+" tab strip (MultiTablePage OPEN_HUB_TAB) rather
      // than spawning a new browser tab. When 4 pages are already open,
      // MultiTablePage refuses a 5th slot and surfaces the page-cap notification.
      masterBus.emit('OPEN_HUB_TAB', {
        path: reviewUrl,
        requestedBy: accountId ?? undefined,
      });
    },
    [reviewUrl, accountId]
  );

  // Only render for completed hands with a canonical UUID and an authenticated player.
  if (!validHand) {
    return null;
  }

  if (isHud) {
    return (
      <div
        className={`lth lth--hud${hidden ? ' lth--hud-hidden' : ''}`}
        aria-hidden={hidden || undefined}
      >
        {status === 'idle' && (
          <button
            type="button"
            className="lth__btn lth__btn--hud"
            aria-keyshortcuts="Shift+L"
            title="Log Last Hand (Shift+L)"
            tabIndex={hidden ? -1 : undefined}
            onClick={() => void logThisHand()}
          >
            {tile()}
            <span className="lth__hud-label">Log Last Hand</span>
          </button>
        )}

        {status === 'saving' && (
          <button
            type="button"
            className="lth__btn lth__btn--hud lth__btn--saving"
            disabled
            aria-busy="true"
            tabIndex={hidden ? -1 : undefined}
          >
            {tile()}
            <span className="lth__hud-dot lth__hud-dot--saving" aria-hidden="true" />
            <span className="lth__hud-label">Saving</span>
          </button>
        )}

        {(status === 'saved' || status === 'already_saved') && (
          <div className="lth__saved lth__saved--hud" role="status">
            <span
              className={`lth__badge lth__badge--hud${status === 'already_saved' ? ' lth__badge--existing' : ''}`}
            >
              {tile(true)}
              <span className="lth__hud-label">Saved</span>
            </span>
            {reviewUrl && (
              <a
                className="lth__link lth__link--hud"
                href={reviewUrl}
                title="Open In Assistant"
                tabIndex={hidden ? -1 : undefined}
                onClick={handleOpenReview}
              >
                Open
              </a>
            )}
          </div>
        )}

        {status === 'error' && (
          <div className="lth__error-row lth__error-row--hud">
            <span className="lth__error-pill lth__error-pill--hud" role="alert">
              {errorMessage || 'Could Not Save Hand'}
            </span>
            <button
              type="button"
              className="lth__retry lth__retry--hud"
              title={errorMessage || 'Could Not Save Hand'}
              tabIndex={hidden ? -1 : undefined}
              onClick={() => void retry()}
            >
              {tile()}
              <span className="lth__hud-dot lth__hud-dot--error" aria-hidden="true" />
              <span className="lth__hud-label">Retry</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`lth${resolvedVariant === 'compact' ? ' lth--compact' : ''}`}>
      {status === 'idle' && (
        <button type="button" className="lth__btn" onClick={() => void logThisHand()}>
          Log This Hand
        </button>
      )}

      {status === 'saving' && (
        <button type="button" className="lth__btn lth__btn--saving" disabled aria-busy="true">
          Saving
        </button>
      )}

      {(status === 'saved' || status === 'already_saved') && (
        <div className="lth__saved" role="status">
          <span
            className={`lth__badge${status === 'already_saved' ? ' lth__badge--existing' : ''}`}
          >
            {status === 'already_saved' ? 'Already Saved' : 'Hand Saved'}
          </span>
          {reviewUrl && (
            <a className="lth__link" href={reviewUrl} onClick={handleOpenReview}>
              Open In Assistant
            </a>
          )}
        </div>
      )}

      {status === 'error' && (
        <div className="lth__error-row">
          <span className="lth__error" role="alert">
            Error: {errorMessage || 'Could Not Save Hand'}
          </span>
          <button type="button" className="lth__retry" onClick={() => void retry()}>
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
