/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * TOAST NOTIFICATION COMPONENT
 * Premium toast notification system with animations
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  useLayoutEffect,
} from 'react';
import { formatPopupText } from '../../utils/popupStyle';
import {
  safeErrorMessage,
  wasSanitized,
  shouldSurfaceError,
  extractRawErrorText,
} from '../../utils/safeErrorMessage';
import { captureClientError, reportError } from '../../utils/errorReporter';
import { TopNoticeHost } from './TopNotice';
import { isRetiredNotice } from './noticePolicy';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type ToastType = 'success' | 'error' | 'warning' | 'info' | 'clock';

/**
 * How long the SAME popup is barred from returning, whether or not the first
 * one is still on screen. Longer than any retry cycle in the app, so a loop
 * cannot pump one message onto the screen repeatedly.
 */
const TOAST_COOLDOWN_MS = 60_000;

// A passive success/info must opt in for live play (e.g. an actual payout).
type ToastTiming = number | { vital: true; duration?: number };

export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface Toast {
  id: string;
  type: ToastType;
  message: string;
  duration?: number;
  vital?: boolean;
  onClick?: () => void;
  receiptId?: string;
  action?: ToastAction;
}

export interface ToastContextValue {
  /**
   * 2026-08-22 review: a stable GETTER, not a snapshot array. Nothing in the
   * app reads this outside callbacks. The getter is
   * kept for API compatibility. Making it a getter lets the context value be
   * memoized with a permanently stable identity, so `toast` in a dependency
   * array never re-fires an effect when toasts come and go.
   */
  getToasts: () => Toast[];
  showToast: (
    message: string,
    type?: ToastType,
    duration?: ToastTiming,
    onClick?: () => void,
    receiptId?: string,
    action?: ToastAction
  ) => void;
  success: (
    message: string,
    duration?: ToastTiming,
    onClick?: () => void,
    receiptId?: string
  ) => void;
  error: (message: string, duration?: number, onClick?: () => void) => void;
  warning: (message: string, duration?: number, onClick?: () => void, receiptId?: string) => void;
  info: (message: string, duration?: ToastTiming, onClick?: () => void) => void;
  clock: (message: string, duration?: number, onClick?: () => void) => void;
  removeToast: (id: string) => void;
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONTEXT
// ═══════════════════════════════════════════════════════════════════════════════

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

// ═══════════════════════════════════════════════════════════════════════════════
// HOOK
// ═══════════════════════════════════════════════════════════════════════════════

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}

/**
 * The same toast layer, for a surface that may also render outside the
 * provider (an isolated test, a portal mounted before the app shell). Returns
 * null there instead of throwing; callers skip the toast. Never a second toast
 * system: it reads the one ToastContext.
 */
export function useOptionalToast(): ToastContextValue | null {
  return useContext(ToastContext) ?? null;
}

// ═══════════════════════════════════════════════════════════════════════════════
// TOAST ITEM COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

interface ToastItemProps {
  toast: Toast;
  removeToast: (id: string) => void;
}

function ToastInstrumentIcon({ type }: { type: ToastType }) {
  const mark = (() => {
    switch (type) {
      case 'success':
        return <path className="toast__instrument-signal" d="m13.2 20.6 4.3 4.3 9.6-10" />;
      case 'error':
        return (
          <path
            className="toast__instrument-signal toast__instrument-cut"
            d="m14.2 14.2 11.6 11.6M25.8 14.2 14.2 25.8"
          />
        );
      case 'warning':
        return (
          <>
            <path className="toast__instrument-signal" d="m20 11.7 9 16.1H11Z" />
            <path className="toast__instrument-signal" d="M20 17v5.4" />
            <circle className="toast__instrument-lamp" cx="20" cy="25" r="1.1" />
          </>
        );
      case 'clock':
        return (
          <>
            <circle className="toast__instrument-signal" cx="20" cy="20" r="8" />
            <path className="toast__instrument-signal" d="M20 15.2v5.2l3.7 2.2" />
          </>
        );
      case 'info':
        return (
          <>
            <circle className="toast__instrument-signal" cx="20" cy="20" r="8" />
            <path className="toast__instrument-signal" d="M20 18.8v6" />
            <circle className="toast__instrument-lamp" cx="20" cy="15.3" r="1.1" />
          </>
        );
    }
  })();

  return (
    <span className="toast__icon" data-toast-icon={type} aria-hidden="true">
      <svg className="toast__instrument" viewBox="0 0 40 40" focusable="false">
        <path
          className="toast__instrument-frame"
          d="m20 2.5 12.4 5.1 5.1 12.4-5.1 12.4L20 37.5 7.6 32.4 2.5 20 7.6 7.6Z"
        />
        <circle className="toast__instrument-rotor" cx="20" cy="20" r="13.1" />
        <path className="toast__instrument-scan" d="M9.8 27.2 27.2 9.8" />
        <g>{mark}</g>
        <circle
          className="toast__instrument-lamp toast__instrument-status"
          cx="31.2"
          cy="20"
          r="1.25"
        />
      </svg>
    </span>
  );
}

function ToastItem({ toast, removeToast }: ToastItemProps) {
  // Adding a second notice or re-rendering the shell must never reset expiry.
  const onRemove = useCallback(() => removeToast(toast.id), [removeToast, toast.id]);
  const [isExiting, setIsExiting] = useState(false);

  useEffect(() => {
    const duration = toast.duration ?? 4000;
    const exitTimer = setTimeout(() => setIsExiting(true), duration - 300);
    const removeTimer = setTimeout(onRemove, duration);

    return () => {
      clearTimeout(exitTimer);
      clearTimeout(removeTimer);
    };
  }, [toast.duration, onRemove]);

  const activate = () => {
    if (!toast.onClick || isExiting) return;
    toast.onClick();
    setIsExiting(true);
    setTimeout(onRemove, 300);
  };

  return (
    <div
      className={`toast toast--${toast.type} ${isExiting ? 'toast--exiting' : ''}${toast.onClick ? ' toast--clickable' : ''}`}
      onClick={activate}
      style={{ cursor: toast.onClick ? 'pointer' : 'default' }}
    >
      <ToastInstrumentIcon type={toast.type} />
      <span
        role={toast.onClick ? 'button' : undefined}
        tabIndex={toast.onClick ? 0 : undefined}
        aria-label={toast.onClick ? toast.message : undefined}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        }}
        className="toast__message"
      >
        {toast.message}
      </span>
      {toast.action && (
        <button
          type="button"
          className="toast__action"
          data-testid="toast-action-button"
          style={{
            background: 'rgba(0, 212, 255, 0.16)',
            border: '1px solid rgba(0, 212, 255, 0.45)',
            borderRadius: 8,
            color: '#e6f7ff',
            fontSize: '0.72rem',
            fontWeight: 700,
            padding: '5px 10px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
          onClick={(event) => {
            event.stopPropagation();
            if (isExiting) return;
            toast.action?.onAction();
            setIsExiting(true);
            setTimeout(onRemove, 300);
          }}
        >
          {formatPopupText(toast.action.label)}
        </button>
      )}
      <button
        type="button"
        className="toast__close"
        aria-label="Dismiss Notification"
        onClick={(event) => {
          event.stopPropagation();
          setIsExiting(true);
          setTimeout(onRemove, 300);
        }}
      >
        <span className="toast__close-label">Dismiss</span>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="m7 7 10 10M17 7 7 17" />
        </svg>
      </button>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// PROVIDER
// ═══════════════════════════════════════════════════════════════════════════════

export function ToastProvider({
  children,
  playing = false,
}: {
  children: React.ReactNode;
  playing?: boolean;
}) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);
  // Keep the context stable across route changes (table heartbeat depends on it).
  const playingRef = useRef(playing);
  useLayoutEffect(() => {
    playingRef.current = playing;
    if (playing)
      setToasts((prev) => (prev.every((t) => t.vital) ? prev : prev.filter((t) => t.vital)));
  }, [playing]);
  // Originals already sent to error reporting, with the time they were sent. A retrying
  // caller (heartbeat, poll loop) throws the same error every few seconds; the
  // toast dedupes on screen, so the error reporting report dedupes here to match.
  const reportedRef = useRef<Map<string, number>>(new Map());

  /**
   * When each distinct popup was last shown.
   *
   * Dan 2026-08-21: "it shouldn't just keep popping it up over and over."
   *
   * The dedupe below only ever blocked a TWIN THAT WAS STILL ON SCREEN. A
   * toast lives 4 seconds; a heartbeat, a poll loop or a reconnect retries on
   * a shorter cycle than that gap, so the same message re-fired the moment its
   * predecessor expired. To the player that is one popup that will not go
   * away, which is what the screenshots show. An identical message now cannot
   * come back for a full minute, whether or not the first is still visible.
   */
  const lastShownRef = useRef<Map<string, number>>(new Map());

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (
      message: string,
      type: ToastType = 'info',
      timing: ToastTiming = 4000,
      onClick?: () => void,
      receiptId?: string,
      action?: ToastAction
    ) => {
      // Dan's house rule (2026-08-20), enforced at the ONLY door every toast
      // walks through: Title Case every word, no em dashes. See popupStyle.ts.
      // a rule in the render path cannot drift, a rule in a doc does.
      //
      // SAME DOOR, SECOND LOCK (Dan, 2026-08-20): "stop allowing server error
      // messages to appear for users." Hundreds of call sites do
      // `toast.error(e?.message || '...')`. Sanitising HERE makes every one of
      // them safe without editing any of them, and no caller can opt out by
      // passing `e.message` straight through. See utils/safeErrorMessage.ts.
      if (isRetiredNotice(message)) return;
      const vital =
        type === 'error' ||
        type === 'warning' ||
        type === 'clock' ||
        (typeof timing === 'object' && timing.vital) ||
        !!receiptId ||
        !!action;
      if (playingRef.current && !vital) return;
      const duration = typeof timing === 'number' ? timing : (timing.duration ?? 4000);
      let text = message;
      if (type === 'error') {
        const original = typeof message === 'string' ? message : String(message ?? '');

        /* SILENCE THE INFRASTRUCTURE (Dan, 2026-08-21, with two screenshots).
         "The Table Is Busy" and "Connection Problem" are the retry loop
         talking to itself: the client has already retried, and will retry
         again, so the message is stale before it is read and asks the player
         to do nothing. Dropped here rather than at 392 call sites, and still
         reported, so this is quieter for the player and no quieter for us.
         The disconnection notice Dan wants kept is DisconnectToast, driven by
         the engine's own FSM, and does not come through this door. */
        if (!shouldSurfaceError(original)) {
          const now = Date.now();
          const key = 'silent:' + extractRawErrorText(original);
          const lastSeen = reportedRef.current.get(key);
          if (lastSeen === undefined || now - lastSeen > 30_000) {
            reportedRef.current.set(key, now);
            reportError(new Error(original), 'Toast.error.suppressed', { shownToPlayer: false });
          }
          return;
        }

        text = safeErrorMessage(original);
        if (wasSanitized(original, text)) {
          // The player is spared the detail; error reporting is not. Diagnostics survive.
          const now = Date.now();
          const lastSeen = reportedRef.current.get(original);
          if (lastSeen === undefined || now - lastSeen > 30_000) {
            reportedRef.current.set(original, now);
            if (reportedRef.current.size > 50) {
              for (const [k, t] of reportedRef.current) {
                if (now - t > 30_000) reportedRef.current.delete(k);
              }
            }
            reportError(new Error(original), 'Toast.error.sanitized', { shownToPlayer: text });
          }
        } else {
          // Shown to the player as written. Counted by the first-party sink
          // (2026-10-03) so we see what players actually read; sink only, the
          // message is already on screen and needs no console line.
          captureClientError(new Error(original), 'Toast.error.shown', {
            code: 'PLAYER_ERROR_SHOWN',
          });
        }
      }
      const styled = formatPopupText(text);
      if (!styled || isRetiredNotice(styled)) return;

      /* COOLDOWN. See lastShownRef: the on-screen dedupe below cannot stop a
       message that returns after its predecessor expired, which is how one
       error reads as an endless stream of them. */
      const cooldownKey = type + ':' + (receiptId || styled);
      const nowMs = Date.now();
      const shownAt = lastShownRef.current.get(cooldownKey);
      if (shownAt !== undefined && nowMs - shownAt < TOAST_COOLDOWN_MS) return;
      lastShownRef.current.set(cooldownKey, nowMs);
      if (lastShownRef.current.size > 100) {
        for (const [k, t] of lastShownRef.current) {
          if (nowMs - t > TOAST_COOLDOWN_MS) lastShownRef.current.delete(k);
        }
      }

      const id = `toast-${++toastIdRef.current}`;
      setToasts((prev) => {
        // DEDUPE (Dan, same session: "connection lost pop ups need to stop").
        // An identical message already on screen does not stack a twin. The
        // heartbeat loop and its friends retry on intervals, and a column of
        // five matching warnings reads as five separate emergencies.
        if (
          prev.some(
            (t) => t.type === type && (receiptId ? t.receiptId === receiptId : t.message === styled)
          )
        )
          return prev;
        const next = [
          ...prev,
          { id, type, message: styled, duration, vital, onClick, receiptId, action },
        ];
        // Cap at 5 visible toasts; dismiss oldest if overflow
        return next.length > 5 ? next.slice(-5) : next;
      });
    },
    []
  );

  const success = useCallback(
    (message: string, duration?: ToastTiming, onClick?: () => void, receiptId?: string) =>
      showToast(message, 'success', duration, onClick, receiptId),
    [showToast]
  );
  const error = useCallback(
    (message: string, duration?: number, onClick?: () => void) =>
      showToast(message, 'error', duration, onClick),
    [showToast]
  );
  const warning = useCallback(
    (message: string, duration?: number, onClick?: () => void, receiptId?: string) =>
      showToast(message, 'warning', duration, onClick, receiptId),
    [showToast]
  );
  const info = useCallback(
    (message: string, duration?: ToastTiming, onClick?: () => void) =>
      showToast(message, 'info', duration, onClick),
    [showToast]
  );
  const clock = useCallback(
    (message: string, duration?: number, onClick?: () => void) =>
      showToast(message, 'clock', duration, onClick),
    [showToast]
  );

  // 2026-08-22: MEMOIZE. This value was a fresh object on every provider
  // render, so every consumer with `toast` in a dependency array re-ran its
  // effect on every toast add/remove. TablePage's 5s heartbeat effect was the
  // casualty: each toast tore the interval down, fired an extra immediate
  // heartbeat, and RESET the consecutive-miss counter. During an outage
  // (when toasts fire most) the "connection lost" warning could never
  // accumulate its three misses. All members are useCallback/state, so this
  // only changes identity stability, not behaviour.
  // Live ref so getToasts always returns current state without destabilising
  // the memoized context value.
  const toastsRef = useRef<Toast[]>(toasts);
  toastsRef.current = toasts;
  const getToasts = useCallback(() => toastsRef.current, []);
  const value: ToastContextValue = useMemo(
    () => ({
      getToasts,
      showToast,
      success,
      error,
      warning,
      info,
      clock,
      removeToast,
    }),
    [getToasts, showToast, success, error, warning, info, clock, removeToast]
  );

  return (
    <ToastContext.Provider value={value}>
      <TopNoticeHost
        notices={toasts
          .slice()
          .reverse()
          .map((toast) => (
            <ToastItem key={toast.id} toast={toast} removeToast={removeToast} />
          ))}
      >
        {children}
      </TopNoticeHost>
    </ToastContext.Provider>
  );
}

export default ToastProvider;
