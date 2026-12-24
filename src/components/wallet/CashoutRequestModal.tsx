import {
  chipCents,
  formatCashierAmountInput,
  cashierAmountInputValue,
  sumChips,
} from '../../utils/cashierAmount';
import { formatWalletChips } from '../../utils/format';
import { CASHOUT_NOTE_LIMIT } from '../../utils/cashoutNote';
import { CASHOUT_AMOUNT_LIMIT, validateCashoutAmount } from '../../utils/cashoutAmount';
import { copyText } from '../../lib/share';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CASHOUT REQUEST MODAL — Player Chip Cashout UI
 * ═══════════════════════════════════════════════════════════════════════════════
 * Modal for players to request chip cashouts from their agent
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { cashoutService, CashoutRefusedError, CashoutRequest } from '../../services/CashoutService';
import {
  outcomeNeedsReceiptCheck,
  CashoutReceiptChecks,
  useCashoutReceiptChecks,
} from './CashoutReceiptChecks';
import { useCashoutScope, useCashoutScopeKey } from '../../hooks/useCashoutScope';
import {
  runCashoutOperation,
  recoverCashoutOperation,
  captureCashoutStart,
  assertCashoutStartCurrent,
  type CashoutStart,
} from '../../services/CashoutOperation';
import {
  usePreparedCashoutOperations,
  isCashoutStartCurrent,
} from '../../hooks/usePreparedCashoutOperations';
import { formatRelativeShort } from '@/lib/date';
import { SpadeConsole } from '../console/SpadeConsole';
import { PromoPlayThroughProgress } from './PromoPlayThroughProgress';
import * as PromoPlayThroughService from '../../services/PromoPlayThroughService';
import type {
  CashoutTimelineItem,
  PlayerCashoutTimeline,
  PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import { PromoRulesInlineLink } from '../legal/PromoRulesInlineLink';
import './CashoutRequestModal.css';
import { reportError } from '../../utils/errorReporter';
import { fireVibration } from '../../utils/vibrationGate';

import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { useOptionalToast } from '../common/Toast';
import { titleCase } from '../../utils/titleCase';

/**
 * The exact figures on this sheet (the balance and each pending request) print
 * whole when they are whole and to two places when they are not: a bare
 * `toLocaleString()` printed 18,400.50 as "18,400.5 Chips" (launch audit R-10).
 */
const TWO_PLACES = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
// Haptic feedback for mobile-first financial interactions
const triggerHaptic = (pattern: number | number[] = 10) => {
  try {
    // AUDIT 2026-08-20: private copy that called navigator.vibrate directly,
    // so neither vibration switch reached it. Routed through the shared gate.
    fireVibration(pattern);
  } catch (err) {
    reportError(err, 'CashoutRequestModal.Error');
    /* silent */
  }
};

/**
 * THE TEN MINUTE COUNTDOWN THAT USED TO BE HERE WAS THE WRONG WINDOW.
 *
 * This modal rendered "Cancel Window: 9m 41s Remaining" against a pending
 * cashout, on the same screen as its own footer promising "You Can Cancel
 * Anytime Before Approval." Both cannot be true, and the footer is the one that
 * matches the server: fn_cashout_release accepts a player's cancel for as long
 * as the request is pending, with no clock on it at all.
 *
 * The ten minute window is a different rule about different money: an AGENT may
 * undo a send THEY made for ten minutes (fn_agent_wallet_claim_back). Borrowing
 * its constant to decorate a cashout told players their chips were about to
 * become unrecoverable, which was never true.
 */

// ═══════════════════════════════════════════════════════════════════
// CASHOUT STEP PROGRESS TRACKER — Shows cashout lifecycle stage
// ═══════════════════════════════════════════════════════════════════

/**
 * The `icon` field on every step was never rendered - the dot shows a tick or an
 * ordinal, never the emoji - so five astral-plane characters sat in a source
 * file for nothing. CLAUDE.md section 5 rule 3: no emoji in source, it breaks
 * the SWC compiler. Dead AND against the house rule, so both are gone.
 */
const CASHOUT_STEPS = [
  { key: 'requested', label: 'Requested' },
  { key: 'reviewing', label: 'Awaiting Review' },
  { key: 'approved', label: 'Cashout Approved' },
];

function CashoutStepTracker({ status }: { status: string }) {
  // This tracker shows request workflow only. Invoice receipts prove chip movement.
  const stepMap: Record<string, number> = {
    pending: 1, // escrowed, waiting on the agent
    approved: 2, // request workflow; the invoice proves the transfer
    completed: 2, // legacy status; no external payment assertion
    rejected: -1, // declined, chips returned
    cancelled: -1, // withdrawn by the player, chips returned
    expired: -1, // closed request; a legacy status alone does not prove refund
  };
  const currentStep = stepMap[status] ?? 0;
  const isClosed = currentStep === -1;

  /* Printed on the glass, one engraved row per step: the ordinal and the
     label in the master's inks. No dot, no connector line and no tick glyph;
     the ink says where the request stands. */
  return (
    <ol className="cashout-step-tracker">
      {CASHOUT_STEPS.map((step, i) => {
        const isComplete = i < currentStep;
        const isCurrent = i === currentStep;
        const ink = isClosed
          ? 'sc-ink--red'
          : isComplete
            ? 'sc-ink--green'
            : isCurrent
              ? 'sc-ink--blue'
              : 'sc-ink--muted';
        return (
          <li key={step.key} className="cashout-step" aria-current={isCurrent ? 'step' : undefined}>
            <span className={`cro-step-num ${ink}`}>{i + 1}</span>
            <span className={`cro-step-label ${ink}`}>{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function formatCooldownCountdown(nextEligibleAt: string | null): string | null {
  if (!nextEligibleAt) return null;
  const targetMs = Date.parse(nextEligibleAt);
  if (!Number.isFinite(targetMs)) return null;
  const remainingMs = targetMs - Date.now();
  if (remainingMs <= 0) return null;
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
}

function formatTimelineStageLabel(item: CashoutTimelineItem): {
  trail: string;
  ink: 'sc-ink--green' | 'sc-ink--blue' | 'sc-ink--red';
} {
  switch (item.status) {
    case 'approved':
    case 'completed':
      return { trail: 'Requested -> Under Review -> Paid', ink: 'sc-ink--green' };
    case 'pending':
      return { trail: 'Requested -> Under Review', ink: 'sc-ink--blue' };
    case 'rejected':
      return { trail: 'Requested -> Under Review -> Returned (Declined)', ink: 'sc-ink--red' };
    case 'cancelled':
      return { trail: 'Requested -> Returned (Cancelled)', ink: 'sc-ink--red' };
    case 'expired':
      return { trail: 'Requested -> Expired', ink: 'sc-ink--red' };
    default:
      return { trail: `Requested -> ${titleCase(item.status)}`, ink: 'sc-ink--blue' };
  }
}

function formatTimelineTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatFillAmountString(value: number): string {
  const normalized = chipCents(value);
  return Number.isInteger(normalized) ? String(normalized) : normalized.toFixed(2);
}

interface CashoutRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  playerId: string;
  clubId: string;
  currentBalance: number | null;
  minCashout?: number | null;
  pendingRakeback?: number | null;
  onComplete?: () => void;
}

export default function CashoutRequestModal(props: CashoutRequestModalProps) {
  const key = useCashoutScopeKey(props.playerId, JSON.stringify([props.clubId, props.isOpen]));
  if (!props.isOpen) return null;
  return <CashoutRequestContent key={key} {...props} />;
}

function CashoutRequestContent({
  isOpen,
  onClose,
  playerId,
  clubId,
  currentBalance,
  minCashout,
  pendingRakeback,
  onComplete,
}: CashoutRequestModalProps) {
  const toast = useOptionalToast();
  const balanceAvailable =
    currentBalance !== null && Number.isFinite(currentBalance) && currentBalance >= 0;
  const isCurrent = useCashoutScope(playerId, JSON.stringify([clubId, isOpen]));
  const pendingGeneration = useRef(0);
  const [successText, setSuccessText] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const rowsCurrent = useRef<(() => boolean) | null>(null);
  const rowsScope = useRef<(() => boolean) | null>(null);
  const [pendingCashouts, setPendingCashouts] = useState<CashoutRequest[]>([]);
  const [promoSummary, setPromoSummary] = useState<PromoPlayThroughSummary | null>(null);
  const [timeline, setTimeline] = useState<PlayerCashoutTimeline | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timelineGeneration = useRef(0);
  const visiblePendingCashouts = rowsScope.current?.() ? pendingCashouts : [];
  const [loadingPending, setLoadingPending] = useState(true);
  const autoCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  /**
   * DOUBLE SUBMIT. `disabled={isSubmitting}` only takes effect after React has
   * rendered; two taps inside one frame - which is what a fast double tap on a
   * phone is - both read the old `false` and both call the RPC. A ref flips
   * synchronously, so the second tap is refused in the same tick.
   */
  const submitLockRef = useRef(false);
  const cancelLockRef = useRef(false);
  const queuedPendingReload = useRef(false);

  /**
   * Declared HERE, above the effects that list it as a dependency. It used to be
   * a plain `const` further down the body: an effect below listing it in its
   * dependency array would have read it during render, before the binding was
   * initialised, and thrown on the temporal dead zone. Hoisting it is what makes
   * the honest dependency array possible.
   */
  const loadPendingCashouts = useCallback(async () => {
    if (!playerId || !clubId || !isCurrent()) return;
    // Defer ordinary refreshes through receipt acknowledgment, never account or
    // dialog retirement. A read started before acceptance still retires old rows.
    if (submitLockRef.current || cancelLockRef.current) {
      queuedPendingReload.current = true;
      return;
    }
    const generation = ++pendingGeneration.current;
    const current = () => isCurrent() && generation === pendingGeneration.current;
    setLoadingPending(true);
    try {
      const cashouts = await cashoutService.getPlayerCashouts(playerId, clubId, 'pending');
      if (current()) {
        rowsCurrent.current = current;
        rowsScope.current = isCurrent;
        setPendingCashouts(cashouts.filter((c) => c.status === 'pending'));
      }
    } catch (err) {
      reportError(err, 'CashoutRequestModal.Failed_to_load_pending_cashouts');
      if (current()) {
        rowsScope.current = isCurrent;
        setPendingCashouts([]);
        setError('Could Not Verify Pending Cashouts. Refresh To Try Again.');
      }
    }
    if (current()) setLoadingPending(false);
  }, [playerId, clubId, isCurrent]);

  const loadCashoutTimeline = useCallback(
    async (signal?: AbortSignal) => {
      if (!playerId || !clubId || !isCurrent()) return;
      const generation = ++timelineGeneration.current;
      try {
        const readTimeline = PromoPlayThroughService.readMyCashoutTimeline;
        if (typeof readTimeline !== 'function') return;
        const snapshot = await readTimeline(clubId, 10, signal);
        if (!signal?.aborted && isCurrent() && generation === timelineGeneration.current) {
          setTimeline(snapshot);
        }
      } catch {
        // Non-blocking diagnostic timeline; never interfere with cashout submission.
      }
    },
    [playerId, clubId, isCurrent]
  );

  const preparedAmount = validateCashoutAmount(amount);
  const requestFormError = !amount ? null : !preparedAmount.ok ? preparedAmount.error : null;
  const requests = usePreparedCashoutOperations(
    isOpen && preparedAmount.ok
      ? [
          {
            key: 'request',
            intent: {
              userId: playerId,
              playerId,
              clubId,
              targetId: playerId,
              kind: 'cashout_request',
              amount: preparedAmount.amount,
              note,
            },
          },
        ]
      : [],
    isCurrent,
    null
  );
  const cancellations = usePreparedCashoutOperations(
    pendingCashouts.map((row) => ({
      key: row.id,
      intent: {
        userId: playerId,
        receiptViewCurrent: isCurrent,
        playerId: row.playerId,
        clubId: row.clubId,
        targetId: row.id,
        kind: 'cashout_cancel',
        amount: row.amount,
      },
    })),
    rowsCurrent.current,
    pendingCashouts
  );
  const editAmount = (value: string) => {
    requests.invalidate();
    setAmount(value);
  };
  const editNote = (value: string) => {
    requests.invalidate();
    setNote(value);
  };

  // CA-16 BUG FIX: autoCloseTimer had no unmount-guard useEffect. If the parent
  // destroys the modal (route change) while the 2s post-success auto-close
  // countdown is running, setSuccess(false)/onClose fire on an unmounted component.
  useEffect(() => {
    return () => {
      if (autoCloseTimer.current) {
        clearTimeout(autoCloseTimer.current);
        autoCloseTimer.current = null;
      }
      if (copyResetTimer.current) {
        clearTimeout(copyResetTimer.current);
        copyResetTimer.current = null;
      }
    };
  }, []);

  // ── Focus Trap: trap focus inside modal when open ──
  const handleFocusTrap = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Same rule as the overlay and the X: never leave while chips are in
        // flight. Read from the refs so this callback stays stable.
        if (submitLockRef.current || cancelLockRef.current) return;
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !modalRef.current) return;

      const focusable = modalRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    [onClose]
  );

  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement;
      document.addEventListener('keydown', handleFocusTrap);
      // Auto-focus the first focusable element after mount animation
      const t = setTimeout(() => {
        if (modalRef.current) {
          const first = modalRef.current.querySelector<HTMLElement>(
            'input:not([disabled]):not([tabindex="-1"]), button:not([disabled])'
          );
          first?.focus();
        }
      }, 100);
      return () => {
        document.removeEventListener('keydown', handleFocusTrap);
        clearTimeout(t);
        // Restore focus when modal closes
        previousFocusRef.current?.focus();
      };
    }
  }, [isOpen, handleFocusTrap]);

  /**
   * `mounted` used to be set here on a 50ms timer and read by nothing at all -
   * a piece of state, a timer and a render per open, for an entrance animation
   * that is done in CSS by `@keyframes cashoutSheetUp` on .cashout-modal. Gone
   * with its timer; what is left is the reset the effect actually performs.
   */
  useEffect(() => {
    if (!isOpen) {
      // Reset form state so reopening shows fresh form, not stale success/error
      setSuccess(false);
      setError(null);
      setAmount('');
      setNote('');
      // Unknown request identities remain in the durable operation store.
      submitLockRef.current = false;
      cancelLockRef.current = false;
      // Clear auto-close timer if modal is closed externally
      if (autoCloseTimer.current) {
        clearTimeout(autoCloseTimer.current);
        autoCloseTimer.current = null;
      }
    }
  }, [isOpen]);

  // Load pending cashouts and recent cashout timeline
  useEffect(() => {
    if (!isOpen || !playerId || !clubId) return;
    loadPendingCashouts();
    const controller = new AbortController();
    void loadCashoutTimeline(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isOpen, playerId, clubId, loadPendingCashouts, loadCashoutTimeline]);

  // Pending requests load on open and after this user's completed command.
  // Background status/balance events never refresh a working Cashier form.

  const handleSubmit = async () => {
    if (submitLockRef.current || !isCurrent()) return;
    const validation = validateCashoutAmount(amount);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    setError(null);
    let start: CashoutStart | null = null;
    try {
      const prepared = requests.get('request', 'cashout_request');
      if (!prepared) throw new Error('Wait For This Cashout Request To Be Verified');
      const accepted = captureCashoutStart(prepared);
      start = accepted;
      const recovery = await recoverCashoutOperation(accepted);
      assertCashoutStartCurrent(start);
      // The locked RPC owns the current balance and promo restrictions.
      // A cached display must never refuse an otherwise eligible request.
      const result = recovery.found ? recovery.result : await runCashoutOperation(accepted);
      assertCashoutStartCurrent(start);
      setSuccessText(
        result.status === 'pending'
          ? 'Cashout Requested. Chips Are Held For Review. Your Invoice Is Available In Messenger.'
          : `This Cashout Is Already ${titleCase(result.status)}. Check Its Invoice For Details.`
      );
      setSuccess(true);
      setAmount('');
      setNote('');
      triggerHaptic([20, 100, 20]);
      void loadPendingCashouts();
      void loadCashoutTimeline();
      onComplete?.();
      autoCloseTimer.current = setTimeout(() => {
        if (!isCurrent()) return;
        setSuccess(false);
        onClose();
        autoCloseTimer.current = null;
      }, 2000);
    } catch (err) {
      if (isCurrent() && (!start || isCashoutStartCurrent(start))) {
        const promoRefusal = err instanceof CashoutRefusedError && err.code === 'P0001';
        const message = promoRefusal
          ? err.message
          : safeErrorMessage(err, 'Refresh To Check The Cashout Outcome');
        setError(message);
        if (promoRefusal) toast?.warning(message, 15000);
      }
    } finally {
      submitLockRef.current = false;
      if (isCurrent()) {
        setIsSubmitting(false);
        if (!cancelLockRef.current && queuedPendingReload.current) {
          queuedPendingReload.current = false;
          void loadPendingCashouts();
        }
      }
    }
  };

  const receiptChecks = useCashoutReceiptChecks(isCurrent, () => {
    void loadPendingCashouts();
    onComplete?.();
  });

  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const handleCancel = async (cashoutId: string) => {
    if (cancelLockRef.current || !isCurrent() || !rowsCurrent.current?.()) return;
    const cashout = pendingCashouts.find(
      (row) => row.id === cashoutId && row.playerId === playerId
    );
    if (!cashout) {
      setError('Refresh To Verify This Cashout Before Cancelling');
      return;
    }
    cancelLockRef.current = true;
    setCancellingId(cashoutId);
    let start: CashoutStart | null = null;
    let checkingOutcome = false;
    try {
      const prepared = cancellations.get(cashout.id, 'cashout_cancel');
      if (!prepared) throw new Error('Wait For This Cashout Request To Be Verified');
      start = captureCashoutStart(prepared);
      checkingOutcome = true;
      const recovery = await recoverCashoutOperation(start);
      assertCashoutStartCurrent(start);
      if (!recovery.found) await runCashoutOperation(start);
      checkingOutcome = false;
      assertCashoutStartCurrent(start);
      triggerHaptic(15);
      void loadPendingCashouts();
      void loadCashoutTimeline();
      onComplete?.();
    } catch (err) {
      if (checkingOutcome && start && isCurrent() && outcomeNeedsReceiptCheck(err))
        receiptChecks.retain(cashout.id, cashout.amount, 'Cashout Cancellation', start);
      if (isCurrent() && (!start || isCashoutStartCurrent(start))) {
        setSuccess(false);
        setError(safeErrorMessage(err, 'Refresh To Check The Cashout Outcome'));
      }
    } finally {
      cancelLockRef.current = false;
      if (isCurrent()) {
        setCancellingId(null);
        if (!submitLockRef.current && queuedPendingReload.current) {
          queuedPendingReload.current = false;
          void loadPendingCashouts();
        }
      }
    }
  };

  /**
   * Closing the sheet mid-flight does not stop the RPC; it just hides the
   * outcome. The durable operation survives unmount, and ordinary close
   * controls keep the sheet visible while the request is in flight.
   */
  const isBusy = isSubmitting || cancellingId !== null;
  const closeIfIdle = () => {
    if (isBusy) return;
    onClose();
  };

  if (!isOpen) return null;

  /* Held, not spent: chips inside a pending request are escrowed, which is
     what the master's gold ink is for. Only rows this scope has verified
     count; a stale scope's rows are not shown and not counted. */
  const heldCount = visiblePendingCashouts.length;
  const effectiveMinCashout =
    typeof minCashout === 'number' && Number.isFinite(minCashout) && minCashout > 0
      ? minCashout
      : timeline && Number.isFinite(timeline.minCashout) && timeline.minCashout > 0
        ? timeline.minCashout
        : null;
  const promoLocked = promoSummary
    ? promoSummary.wallet_locked !== undefined || promoSummary.wallet_profit_locked !== undefined
      ? sumChips([promoSummary.wallet_locked ?? 0, promoSummary.wallet_profit_locked ?? 0])
      : typeof promoSummary.locked === 'number' && Number.isFinite(promoSummary.locked)
        ? promoSummary.locked
        : 0
    : 0;
  const hasPromoLocked = Number.isFinite(promoLocked) && promoLocked > 0;
  const promoFeesRemaining = promoSummary
    ? Math.max(
        Number.isFinite(promoSummary.fee_remaining) ? promoSummary.fee_remaining : 0,
        Number.isFinite(promoSummary.profit_fee_remaining ?? 0)
          ? (promoSummary.profit_fee_remaining ?? 0)
          : 0
      )
    : 0;
  const promoIncomplete =
    hasPromoLocked ||
    (promoSummary !== null && (promoSummary.open_grants ?? 0) > 0 && promoFeesRemaining > 0);
  // Only a player who never deposited is blocked outright. A depositor may cash
  // out his own chips while the promo part stays locked; the server holds both.
  const promoBlocksCashout = promoIncomplete && timeline?.isPromoOnly === true;
  const promoCapRemaining = timeline?.promoOnlyRemainingCap ?? null;
  const accountAgeEligibleMs = timeline?.accountAgeEligibleAt
    ? Date.parse(timeline.accountAgeEligibleAt)
    : Number.NaN;
  const accountAgeBlocked =
    Number.isFinite(accountAgeEligibleMs) && accountAgeEligibleMs > Date.now();
  const accountAgeUnlockLabel = accountAgeBlocked
    ? new Date(accountAgeEligibleMs).toLocaleDateString()
    : null;
  const availableCashable =
    promoSummary &&
    typeof promoSummary.cashable === 'number' &&
    Number.isFinite(promoSummary.cashable)
      ? promoSummary.cashable
      : balanceAvailable
        ? currentBalance
        : null;
  const showEligibilitySummary = hasPromoLocked || effectiveMinCashout !== null;
  const cashableShortfall =
    effectiveMinCashout !== null &&
    availableCashable !== null &&
    availableCashable < effectiveMinCashout
      ? chipCents(effectiveMinCashout - availableCashable)
      : null;
  const hasPendingRakeback =
    typeof pendingRakeback === 'number' && Number.isFinite(pendingRakeback) && pendingRakeback > 0;
  const maxPerRequest = timeline?.maxCashoutPerRequest ?? null;
  const maxDailyCashout = timeline?.maxDailyCashout ?? null;
  const used24h = timeline?.used24h ?? 0;
  const dailyRemaining =
    maxDailyCashout !== null ? Math.max(0, chipCents(maxDailyCashout - used24h)) : null;
  const hasCapsConfigured = maxPerRequest !== null || maxDailyCashout !== null;
  const maxCashableFill = (() => {
    if (
      availableCashable === null ||
      !Number.isFinite(availableCashable) ||
      availableCashable <= 0
    ) {
      return null;
    }
    let cap = chipCents(availableCashable);
    if (maxPerRequest !== null) cap = Math.min(cap, chipCents(maxPerRequest));
    if (dailyRemaining !== null) cap = Math.min(cap, dailyRemaining);
    if (promoCapRemaining !== null) cap = Math.min(cap, chipCents(promoCapRemaining));
    return cap > 0 ? chipCents(cap) : 0;
  })();
  const maxFillBelowMin =
    effectiveMinCashout !== null &&
    maxCashableFill !== null &&
    maxCashableFill < effectiveMinCashout;
  const canFillMaxCashable =
    !isSubmitting &&
    !promoBlocksCashout &&
    !accountAgeBlocked &&
    maxCashableFill !== null &&
    maxCashableFill > 0 &&
    !maxFillBelowMin;
  const maxCashableTooltip =
    maxCashableFill === null || maxCashableFill <= 0
      ? 'No Cashable Chips Available To Fill'
      : maxFillBelowMin && effectiveMinCashout !== null
        ? `Available (${formatWalletChips(maxCashableFill)}) Is Below The ${formatWalletChips(effectiveMinCashout)} Minimum`
        : `Fill Maximum Eligible Amount (${formatWalletChips(maxCashableFill)} Chips)`;
  const cooldownCountdown = formatCooldownCountdown(timeline?.cooldownNextEligibleAt ?? null);
  const cooldownActive = cooldownCountdown !== null;
  const hasPendingBlock = heldCount > 0 || timeline?.hasPendingRequest === true;
  const balanceMeetsMin =
    availableCashable !== null &&
    (effectiveMinCashout === null
      ? availableCashable > 0
      : availableCashable >= effectiveMinCashout);
  const capsPass =
    !hasCapsConfigured ||
    (dailyRemaining === null
      ? true
      : effectiveMinCashout !== null
        ? dailyRemaining >= effectiveMinCashout
        : dailyRemaining > 0);
  const handleCopySupportSummary = async () => {
    const lines = [
      'Smarter Poker Cash-Out Support Summary',
      `Club: ${clubId}`,
      `Timestamp UTC: ${new Date().toISOString()}`,
      `Wallet Balance: ${balanceAvailable ? `${formatWalletChips(currentBalance)} Chips` : 'Unavailable'}`,
      `Cashable Balance: ${availableCashable !== null ? `${formatWalletChips(availableCashable)} Chips` : 'Unavailable'}`,
      `Promo Locked: ${formatWalletChips(promoLocked)} Chips`,
      `Promo Fee Remaining: ${promoSummary ? `${formatWalletChips(promoSummary.fee_remaining)} Chips` : 'Unavailable'}`,
      `Club Minimum Cash-Out: ${effectiveMinCashout !== null ? `${formatWalletChips(effectiveMinCashout)} Chips` : 'None'}`,
      `Cooldown Status: ${cooldownActive ? `Active (${cooldownCountdown} remaining, next eligible ${timeline?.cooldownNextEligibleAt ?? ''})` : 'Clear'}`,
      `Pending Cash-Out: ${hasPendingBlock ? 'Yes (Open Request)' : 'None'}`,
      `Pending Weekly Rakeback: ${hasPendingRakeback ? `${formatWalletChips(pendingRakeback)} Chips (Not Yet Credited)` : 'None'}`,
    ];
    if (maxPerRequest !== null) {
      lines.push(`Per-Request Cap: ${formatWalletChips(maxPerRequest)} Chips`);
    }
    if (maxDailyCashout !== null && dailyRemaining !== null) {
      lines.push(
        `24h Daily Cap: ${formatWalletChips(dailyRemaining)} Remaining Of ${formatWalletChips(maxDailyCashout)} Chips`
      );
    }
    const text = lines.join('\n');
    try {
      const ok = await copyText(text, 'cashout_support_summary');
      if (!ok) return;
      setCopiedSummary(true);
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
      copyResetTimer.current = setTimeout(() => {
        setCopiedSummary(false);
        copyResetTimer.current = null;
      }, 2500);
    } catch (err) {
      reportError(err, 'CashoutRequestModal.copySupportSummary');
    }
  };
  const belowMinHint =
    effectiveMinCashout !== null && preparedAmount.ok && preparedAmount.amount < effectiveMinCashout
      ? `Minimum Cash Out Is ${formatWalletChips(effectiveMinCashout)} Chips.`
      : null;
  const combinedError = error || requests.error || cancellations.error || requestFormError;
  const canRequest =
    !isSubmitting &&
    !promoBlocksCashout &&
    !accountAgeBlocked &&
    !!requests.get('request', 'cashout_request');

  return (
    <div
      className="cro-overlay"
      onClick={closeIfIdle}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cashout-modal-title"
    >
      <div
        className="cashout-modal ac-popup sc-held"
        ref={modalRef}
        onClick={(e) => e.stopPropagation()}
      >
        <SpadeConsole
          onClose={isBusy ? undefined : onClose}
          as="div"
          eyebrow="Chip Cashout"
          title="Request Cashout"
          titleId="cashout-modal-title"
          // The head's pill slot is painted in the master, so the pill is never
          // left empty: the title would run into an unlabelled plate.
          pill={
            heldCount > 0
              ? `${heldCount} Held`
              : success
                ? 'Submitted'
                : combinedError || !balanceAvailable
                  ? 'Attention'
                  : isSubmitting || loadingPending
                    ? 'Checking'
                    : 'Ready'
          }
          pillInk={
            heldCount > 0
              ? 'blue'
              : success
                ? 'green'
                : combinedError || !balanceAvailable
                  ? 'red'
                  : isSubmitting || loadingPending
                    ? 'blue'
                    : 'green'
          }
          plates={{
            secondary: {
              label: 'Close',
              onClick: closeIfIdle,
              disabled: isBusy,
              'aria-label': 'Close Cashout Request',
            },
            primary: success
              ? { label: 'Submitted', ink: 'green', disabled: true }
              : {
                  // The painted face holds twelve characters at its smallest
                  // fit; the full instruction stays the accessible name and
                  // the copy under the form says what the check is.
                  label: isSubmitting ? 'Checking...' : 'Request Cashout',
                  'aria-label': isSubmitting ? 'Checking...' : 'Check Or Request Cashout',
                  ink: canRequest ? 'white' : 'muted',
                  onClick: handleSubmit,
                  disabled: !canRequest,
                },
          }}
        >
          {/* The receipt checks print unstyled markup; this hook types it on
              the glass (display: contents, so it adds no box and no gap). */}
          <PromoPlayThroughProgress
            clubId={clubId}
            cashoutRequested
            onSummaryChange={setPromoSummary}
          />
          <div className="cro-receipts">
            <CashoutReceiptChecks checks={receiptChecks} />
          </div>

          {/* The balance every check on this sheet is made against. Exact, and
              never abbreviated: it is the ceiling the request is measured by.
              An unreadable balance says so; it never prints as zero. */}
          {showEligibilitySummary ? (
            <div className="cro-eligibility" data-testid="cashout-eligibility-summary">
              <div className="cro-row">
                <span className="sc-label sc-ink--blue">Wallet Balance</span>
                <strong
                  className={`cro-value ${balanceAvailable ? 'sc-ink--silver' : 'sc-ink--red'}`}
                >
                  {balanceAvailable ? `${formatWalletChips(currentBalance)} Chips` : 'Unavailable'}
                </strong>
              </div>
              {hasPromoLocked && (
                <div className="cro-row" data-testid="cashout-promo-locked-row">
                  <span className="sc-label sc-ink--blue">Promo Locked</span>
                  <strong className="cro-value sc-ink--silver">
                    {formatWalletChips(promoLocked)} Chips
                  </strong>
                </div>
              )}
              <div className="cro-row" data-testid="cashout-available-row">
                <span className="sc-label sc-ink--blue">Available To Cash Out</span>
                <strong
                  className={`cro-value ${availableCashable !== null ? 'sc-ink--silver' : 'sc-ink--red'}`}
                >
                  {availableCashable !== null
                    ? `${formatWalletChips(availableCashable)} Chips`
                    : 'Unavailable'}
                </strong>
              </div>
              {effectiveMinCashout !== null && (
                <div className="cro-row" data-testid="cashout-min-row">
                  <span className="sc-label sc-ink--blue">Minimum Cash Out</span>
                  <strong className="cro-value sc-ink--silver">
                    {formatWalletChips(effectiveMinCashout)} Chips
                  </strong>
                </div>
              )}
              {cashableShortfall !== null &&
                cashableShortfall > 0 &&
                effectiveMinCashout !== null && (
                  <p
                    className="sc-copy sc-copy--center sc-ink--red cro-note"
                    data-testid="cashout-shortfall-note"
                  >
                    {formatWalletChips(cashableShortfall)} More Cashable Chips Needed To Reach The{' '}
                    {formatWalletChips(effectiveMinCashout)} Minimum.
                  </p>
                )}
              {hasPromoLocked && (
                <p className="sc-copy sc-copy--center cro-note">
                  {timeline?.isPromoOnly === true &&
                    'Promo-Only Players Who Have Never Deposited Collect Approved Cashouts On The 15th Of Every Month. '}
                  <PromoRulesInlineLink label="How Promo Chips Work" className="cro-promo-link" />
                </p>
              )}
            </div>
          ) : (
            <div className="cro-row">
              <span className="sc-label sc-ink--blue">Balance</span>
              <strong
                className={`cro-value ${balanceAvailable ? 'sc-ink--silver' : 'sc-ink--red'}`}
              >
                {balanceAvailable ? `${formatWalletChips(currentBalance)} Chips` : 'Unavailable'}
              </strong>
            </div>
          )}

          {hasPendingRakeback && (
            <p
              className="sc-copy sc-copy--center sc-ink--muted cro-note"
              data-testid="cashout-pending-rakeback"
            >
              Pending Weekly Rakeback: {formatWalletChips(pendingRakeback)} (Not Yet Credited To
              Wallet)
            </p>
          )}

          {/* 5-Point Live Eligibility Checklist (+ automatic 6th cap row when configured) */}
          <div className="cro-checklist" data-testid="cashout-eligibility-checklist">
            <div className="cro-checklist__header">
              <span className="sc-label sc-ink--blue">Cash-Out Eligibility Checklist</span>
              <button
                type="button"
                className="cro-support-btn sc-ink--blue"
                data-testid="cashout-copy-support-btn"
                onClick={() => void handleCopySupportSummary()}
              >
                {copiedSummary ? 'Copied!' : 'Copy Support Summary'}
              </button>
            </div>
            <ul className="cro-checklist__list">
              <li className="cro-checklist__item" data-testid="checklist-min-balance">
                <span
                  className={`cro-checklist__badge ${balanceMeetsMin ? 'sc-ink--green' : 'sc-ink--red'}`}
                >
                  {balanceMeetsMin ? 'Pass' : 'Blocked'}
                </span>
                <span className="cro-checklist__text">
                  {effectiveMinCashout !== null
                    ? availableCashable !== null
                      ? `Cashable ${formatWalletChips(availableCashable)} Vs ${formatWalletChips(effectiveMinCashout)} Club Minimum`
                      : `Cashable Balance Unavailable (${formatWalletChips(effectiveMinCashout)} Minimum)`
                    : availableCashable !== null
                      ? `Cashable ${formatWalletChips(availableCashable)} (No Club Minimum)`
                      : 'Cashable Balance Unavailable'}
                </span>
              </li>
              <li className="cro-checklist__item" data-testid="checklist-cooldown">
                <span
                  className={`cro-checklist__badge ${cooldownActive ? 'sc-ink--red' : 'sc-ink--green'}`}
                >
                  {cooldownActive ? 'Blocked' : 'Pass'}
                </span>
                <span className="cro-checklist__text">
                  {cooldownActive
                    ? `Cooldown Active: ${cooldownCountdown} Remaining${
                        formatTimelineTimestamp(timeline?.cooldownNextEligibleAt ?? null)
                          ? ` (${formatTimelineTimestamp(timeline?.cooldownNextEligibleAt ?? null)})`
                          : ''
                      }`
                    : timeline && timeline.cooldownHours > 0
                      ? `Cooldown Clear (${timeline.cooldownHours}h Club Window)`
                      : 'Cooldown Clear'}
                </span>
              </li>
              <li className="cro-checklist__item" data-testid="checklist-pending">
                <span
                  className={`cro-checklist__badge ${hasPendingBlock ? 'sc-ink--red' : 'sc-ink--green'}`}
                >
                  {hasPendingBlock ? 'Blocked' : 'Pass'}
                </span>
                <span className="cro-checklist__text">
                  {hasPendingBlock
                    ? 'Pending Cash-Out Already Open'
                    : 'No Pending Cash-Out Already Open'}
                </span>
              </li>
              <li className="cro-checklist__item" data-testid="checklist-promo">
                <span
                  className={`cro-checklist__badge ${
                    promoBlocksCashout ? 'sc-ink--red' : 'sc-ink--green'
                  }`}
                >
                  {promoBlocksCashout ? 'Blocked' : 'Pass'}
                </span>
                <span className="cro-checklist__text">
                  {promoBlocksCashout
                    ? `Cashouts Locked Until 100% Met (${formatWalletChips(promoFeesRemaining)} Fees Remaining)`
                    : promoIncomplete
                      ? `${formatWalletChips(promoLocked)} Promo Chips Stay Locked. Your Own Chips Can Be Cashed Out`
                      : 'No Active Promo Lock'}{' '}
                  <PromoRulesInlineLink label="Promo Rules" className="cro-promo-link" />
                </span>
              </li>
              {accountAgeBlocked && accountAgeUnlockLabel && (
                <li className="cro-checklist__item" data-testid="checklist-account-age">
                  <span className="cro-checklist__badge sc-ink--red">Blocked</span>
                  <span className="cro-checklist__text">
                    14-Day Minimum From Signup Required (Eligible {accountAgeUnlockLabel})
                  </span>
                </li>
              )}
              {promoCapRemaining !== null && (
                <li className="cro-checklist__item" data-testid="checklist-promo-cap">
                  <span
                    className={`cro-checklist__badge ${promoCapRemaining > 0 ? 'sc-ink--green' : 'sc-ink--red'}`}
                  >
                    {promoCapRemaining > 0 ? 'Pass' : 'Blocked'}
                  </span>
                  <span className="cro-checklist__text">
                    {`${formatWalletChips(promoCapRemaining)} Chips Left Of The 10x Promo Limit`}
                  </span>
                </li>
              )}
              <li className="cro-checklist__item" data-testid="checklist-rakeback">
                <span
                  className={`cro-checklist__badge ${hasPendingRakeback ? 'sc-ink--blue' : 'sc-ink--green'}`}
                >
                  {hasPendingRakeback ? 'Pending' : 'Pass'}
                </span>
                <span className="cro-checklist__text">
                  {hasPendingRakeback
                    ? `${formatWalletChips(pendingRakeback)} Weekly Rakeback Pending Settlement`
                    : 'Weekly Rakeback Separated Until Settlement'}
                </span>
              </li>
              {hasCapsConfigured && (
                <li className="cro-checklist__item" data-testid="checklist-caps">
                  <span
                    className={`cro-checklist__badge ${capsPass ? 'sc-ink--green' : 'sc-ink--red'}`}
                  >
                    {capsPass ? 'Pass' : 'Blocked'}
                  </span>
                  <span className="cro-checklist__text">
                    {[
                      maxPerRequest !== null
                        ? `Max Per Request: ${formatWalletChips(maxPerRequest)}`
                        : null,
                      maxDailyCashout !== null && dailyRemaining !== null
                        ? `24h Remaining: ${formatWalletChips(dailyRemaining)} Of ${formatWalletChips(maxDailyCashout)}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </li>
              )}
            </ul>
          </div>

          {/* LOADING STATE. `loadingPending` was declared, set true, set false,
              and never read once - so on a slow connection the sheet showed a
              form with no sign that a request might already be pending, and the
              row appeared underneath the player's finger a second later. */}
          {(loadingPending || !rowsScope.current?.()) && heldCount === 0 && (
            <div className="cro-block" aria-busy="true">
              <span className="sc-label sc-ink--blue">Pending Requests</span>
              <p className="sc-copy sc-copy--center cro-loading">
                Checking For Pending Requests...
              </p>
            </div>
          )}

          {heldCount === 100 && (
            <p className="sc-copy sc-copy--center cro-note sc-ink--muted">
              Showing The Most Recent 100 Pending Requests.
            </p>
          )}
          {heldCount > 0 && (
            <div className="cro-block">
              <span className="sc-label sc-ink--blue">Pending Requests</span>
              {visiblePendingCashouts.map((cashout) => (
                <div key={cashout.id} className="cro-pending">
                  <div className="cro-row cro-row--plain">
                    <strong className="cro-value sc-ink--blue">
                      {Number.isInteger(cashout.amount)
                        ? cashout.amount.toLocaleString()
                        : cashout.amount.toLocaleString(undefined, TWO_PLACES)}{' '}
                      Chips
                    </strong>
                    <span className="cro-when sc-ink--muted">
                      {titleCase(formatRelativeShort(cashout.createdAt))}
                    </span>
                  </div>
                  <CashoutStepTracker status={cashout.status} />
                  <button
                    type="button"
                    className="cro-cancel sc-ink--red"
                    disabled={
                      cancellingId === cashout.id ||
                      !cancellations.get(cashout.id, 'cashout_cancel')
                    }
                    onClick={() => handleCancel(cashout.id)}
                  >
                    {cancellingId === cashout.id ? 'Cancelling...' : 'Cancel'}
                  </button>
                </div>
              ))}
              <p className="sc-copy sc-copy--center cro-note sc-ink--blue">
                These Chips Are Locked Until Your Agent Processes The Request Or You Cancel.
              </p>
            </div>
          )}

          {success ? (
            <p role="status" className="sc-copy sc-copy--center sc-ink--green cro-success">
              {successText}
            </p>
          ) : (
            <div className="cro-form">
              <div className="cro-field">
                <label className="sc-label sc-ink--blue" htmlFor="cashout-amount">
                  Amount
                </label>
                <div className="cro-amount cro-amount--with-max">
                  <input
                    id="cashout-amount"
                    className="cro-input cro-input--amount"
                    type="text"
                    placeholder="0"
                    value={formatCashierAmountInput(amount)}
                    onChange={(e) => editAmount(cashierAmountInputValue(e.target.value))}
                    disabled={isSubmitting}
                    max={CASHOUT_AMOUNT_LIMIT}
                    min={0.01}
                    step={0.01}
                    inputMode="decimal"
                  />
                  <span className="sc-label sc-ink--muted cro-unit">Chips</span>
                  <button
                    type="button"
                    className="cro-max-btn sc-ink--blue"
                    data-testid="cashout-max-cashable-btn"
                    aria-label={
                      canFillMaxCashable
                        ? `Fill Max Cashable (${formatWalletChips(maxCashableFill!)} Chips)`
                        : maxFillBelowMin
                          ? 'Fill Max Cashable (Below Minimum)'
                          : 'Fill Max Cashable (Unavailable)'
                    }
                    title={maxCashableTooltip}
                    disabled={!canFillMaxCashable}
                    onClick={() => {
                      if (!canFillMaxCashable || maxCashableFill === null) return;
                      editAmount(formatFillAmountString(maxCashableFill));
                      triggerHaptic(10);
                    }}
                  >
                    Max Cashable
                  </button>
                </div>
                {belowMinHint && (
                  <p
                    className="sc-copy sc-copy--center sc-ink--red cro-note"
                    data-testid="cashout-below-min-hint"
                  >
                    {belowMinHint}
                  </p>
                )}
              </div>

              <div className="cro-field">
                <label className="sc-label sc-ink--blue" htmlFor="cashout-note">
                  Note For Agent (Optional)
                </label>
                <textarea
                  id="cashout-note"
                  maxLength={CASHOUT_NOTE_LIMIT}
                  className="cro-input cro-textarea"
                  placeholder="Any Message For Your Agent..."
                  value={note}
                  onChange={(e) => editNote(e.target.value)}
                  disabled={isSubmitting}
                  rows={2}
                />
              </div>

              {combinedError && (
                <p role="alert" className="sc-copy sc-copy--center sc-ink--red cro-error">
                  {combinedError}
                  {requests.error && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="cro-preset sc-ink--blue"
                        onClick={requests.invalidate}
                      >
                        Refresh
                      </button>
                    </>
                  )}
                </p>
              )}

              <p className="sc-copy sc-copy--center cro-note">
                Your Chips Will Be Locked Until Your Agent Approves The Cashout. You Can Cancel
                Anytime Before Approval.
              </p>

              {/* Collapsible Recent Cash-Out Timeline */}
              <div className="cro-timeline">
                <button
                  type="button"
                  className="cro-timeline__toggle sc-ink--blue"
                  data-testid="cashout-timeline-toggle"
                  aria-expanded={timelineOpen}
                  onClick={() => setTimelineOpen((open) => !open)}
                >
                  Recent Cash-Out Timeline
                  {timeline ? ` (${timeline.items.length})` : ''}
                </button>
                {timelineOpen && (
                  <div className="cro-timeline__body" data-testid="cashout-recent-timeline">
                    {!timeline || timeline.items.length === 0 ? (
                      <p className="sc-copy sc-copy--center sc-ink--muted cro-note">
                        No Recent Cash-Out Requests In This Club.
                      </p>
                    ) : (
                      <ul className="cro-timeline__list">
                        {timeline.items.map((item) => {
                          const stage = formatTimelineStageLabel(item);
                          const createdLabel = formatTimelineTimestamp(item.createdAt);
                          const terminalTs =
                            item.completedAt || item.cancelledAt || item.acknowledgedAt;
                          const terminalLabel = formatTimelineTimestamp(terminalTs);
                          return (
                            <li
                              key={item.id}
                              className="cro-timeline__item"
                              data-testid="cashout-timeline-item"
                            >
                              <div className="cro-timeline__row">
                                <strong className="cro-timeline__amount sc-ink--silver">
                                  {formatWalletChips(item.amount)} Chips
                                </strong>
                                {createdLabel && (
                                  <span className="cro-timeline__time sc-ink--muted">
                                    {createdLabel}
                                  </span>
                                )}
                              </div>
                              <div className={`cro-timeline__stage ${stage.ink}`}>
                                {stage.trail}
                              </div>
                              {terminalLabel && terminalTs !== item.createdAt && (
                                <div className="cro-timeline__meta sc-ink--muted">
                                  Updated: {terminalLabel}
                                </div>
                              )}
                              {item.agentNote && (
                                <div className="cro-timeline__note sc-ink--silver">
                                  Agent Note: {item.agentNote}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}
