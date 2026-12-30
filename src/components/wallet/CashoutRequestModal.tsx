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
 *  REQUEST CASHOUT - the player's cashout page inside the Cashier
 * ═══════════════════════════════════════════════════════════════════════════════
 * A #SmarterDesign page, not a popup (Dan 2026-12-24). The Cashier renders it
 * IN PLACE of its own content while `isOpen`, so it scrolls with the page, sits
 * under the app header and answers to the browser's Back. The file keeps its
 * name because the money laws read it by path.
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
import ArenaWorkspaceHeader from '../lobby/ArenaWorkspaceHeader';
import { PromoPlayThroughProgress } from './PromoPlayThroughProgress';
import * as PromoPlayThroughService from '../../services/PromoPlayThroughService';
import type {
  CashoutTimelineItem,
  PlayerCashoutDiagnostic,
  PlayerCashoutTimeline,
  PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import { promoFeesFirstLine, promoPayoutDay, promoPayoutLabel } from '../../utils/promoPayoutGate';
import { PROMO_CASHOUT_LIMIT_TIMES } from '../legal/promoPlayThroughTerms';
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
          ? 'cro-ink--red'
          : isComplete
            ? 'cro-ink--green'
            : isCurrent
              ? 'cro-ink--blue'
              : 'cro-ink--muted';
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
  ink: 'cro-ink--green' | 'cro-ink--blue' | 'cro-ink--red';
} {
  switch (item.status) {
    case 'approved':
    case 'completed':
      return { trail: 'Requested -> Under Review -> Paid', ink: 'cro-ink--green' };
    case 'pending':
      return { trail: 'Requested -> Under Review', ink: 'cro-ink--blue' };
    case 'rejected':
      return { trail: 'Requested -> Under Review -> Returned (Declined)', ink: 'cro-ink--red' };
    case 'cancelled':
      return { trail: 'Requested -> Returned (Cancelled)', ink: 'cro-ink--red' };
    case 'expired':
      return { trail: 'Requested -> Expired', ink: 'cro-ink--red' };
    default:
      return { trail: `Requested -> ${titleCase(item.status)}`, ink: 'cro-ink--blue' };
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

/** A read that has not answered, or could not, is never shown as a passed check. */
type CheckState = 'loading' | 'error' | 'ready';
type CheckBadge = 'Pass' | 'Blocked' | 'Checking' | 'Not Checked';

function checkBadge(read: CheckState, blocked: boolean): CheckBadge {
  if (read === 'loading') return 'Checking';
  if (read === 'error') return 'Not Checked';
  return blocked ? 'Blocked' : 'Pass';
}

const CHECK_INK: Record<CheckBadge, string> = {
  Pass: 'cro-ink--green',
  Blocked: 'cro-ink--red',
  Checking: 'cro-ink--blue',
  'Not Checked': 'cro-ink--blue',
};

function CheckMark({ badge }: { badge: CheckBadge }) {
  return <span className={`cro-checklist__badge ${CHECK_INK[badge]}`}>{badge}</span>;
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
  const [promoRead, setPromoRead] = useState<CheckState>('loading');
  const [timeline, setTimeline] = useState<PlayerCashoutTimeline | null>(null);
  const [timelineRead, setTimelineRead] = useState<CheckState>('loading');
  const [myDiagnostic, setMyDiagnostic] = useState<PlayerCashoutDiagnostic | null>(null);
  const [forfeitingDust, setForfeitingDust] = useState(false);
  const prevBlockedRef = useRef<boolean | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timelineGeneration = useRef(0);
  const visiblePendingCashouts = rowsScope.current?.() ? pendingCashouts : [];
  const [loadingPending, setLoadingPending] = useState(true);
  const autoCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const loadMyDiagnostic = useCallback(async () => {
    if (!playerId || !clubId || !isCurrent()) return;
    try {
      const readDiag = PromoPlayThroughService.readMyCashoutDiagnostic;
      if (typeof readDiag !== 'function') return;
      const diag = await readDiag(clubId);
      if (!isCurrent()) return;
      if (prevBlockedRef.current === true && diag.blocked === false) {
        toast?.success('Your Cashout Is Now Unlocked For This Club.');
      }
      prevBlockedRef.current = diag.blocked;
      setMyDiagnostic(diag);
    } catch {
      // Optional enrichment; core balance & timeline checks stay authoritative.
    }
  }, [clubId, playerId, isCurrent, toast]);

  useEffect(() => {
    void loadMyDiagnostic();
  }, [loadMyDiagnostic, currentBalance]);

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
        const snapshot = await PromoPlayThroughService.readMyCashoutTimeline(clubId, 10, signal);
        if (!signal?.aborted && isCurrent() && generation === timelineGeneration.current) {
          setTimeline(snapshot);
          setTimelineRead('ready');
        }
      } catch {
        // It never stops a request: the server owns every rule. The page says
        // that it could not check, and never shows an old answer as today's.
        if (!signal?.aborted && isCurrent() && generation === timelineGeneration.current) {
          setTimeline(null);
          setTimelineRead('error');
        }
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

  // A page, so no focus trap: Tab reaches the app header and nav as on any
  // other page. Opening moves focus to the page and shows its top; Escape is
  // Back, under the same rule as the button: never while chips are in flight.
  useEffect(() => {
    pageRef.current?.focus({ preventScroll: true });
    pageRef.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (submitLockRef.current || cancelLockRef.current) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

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

  const readPromo = useCallback((summary: PromoPlayThroughSummary | null, state: CheckState) => {
    setPromoSummary(summary);
    setPromoRead(state);
  }, []);
  const retryTimeline = () => {
    setTimelineRead('loading');
    void loadCashoutTimeline();
  };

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
  /** The date stamped on this request, else the club-wide one. */
  const payoutOpensAt = (id: string): string | null =>
    timeline?.items.find((item) => item.id === id)?.payoutOpensAt ??
    timeline?.payoutOpensAt ??
    null;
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
  const promoCapRemaining = timeline?.promoOnlyRemainingCap ?? null;
  const accountAgeEligibleMs = timeline?.accountAgeEligibleAt
    ? Date.parse(timeline.accountAgeEligibleAt)
    : Number.NaN;
  const accountAgeBlocked =
    Number.isFinite(accountAgeEligibleMs) && accountAgeEligibleMs > Date.now();
  /** The database refuses any request while this is on; the wallet says the same sentence. */
  const promoFeesFirst = promoFeesFirstLine(timeline);
  const accountAgeOpensLabel = accountAgeBlocked
    ? new Date(accountAgeEligibleMs).toLocaleDateString()
    : null;
  // Never the whole wallet: until the promo read answers, nobody knows how much of it can go.
  const availableCashable =
    promoSummary &&
    typeof promoSummary.cashable === 'number' &&
    Number.isFinite(promoSummary.cashable)
      ? promoFeesFirst
        ? 0
        : promoSummary.cashable
      : null;
  const unreadWord = promoRead === 'loading' ? 'Checking' : 'Unavailable';
  const isPromoOnlyPlayer = timeline?.isPromoOnly === true;
  /** A depositor with unlocked promo money: more than this waits for the owner and the 15th. */
  const ownCashableNow = timeline?.ownCashableNow ?? null;
  const asksPromoMoney =
    ownCashableNow !== null &&
    preparedAmount.ok &&
    chipCents(preparedAmount.amount) > chipCents(ownCashableNow);
  const approver = isPromoOnlyPlayer || asksPromoMoney ? 'The Club Owner' : 'Your Agent';
  /** Requests already waiting are judged by their own payout date, never by the amount being typed. */
  const heldBy = isPromoOnlyPlayer
    ? 'The Club Owner Processes'
    : !pendingCashouts.some((row) => payoutOpensAt(row.id))
      ? 'Your Agent Processes'
      : pendingCashouts.every((row) => payoutOpensAt(row.id))
        ? 'The Club Owner Processes'
        : 'Your Agent Or The Club Owner Processes';
  const promoPartDay = promoPayoutDay(timeline?.promoPartOpensAt);
  const capLiftsAt = timeline?.promoCapLiftsAtDeposit ?? null;
  const showEligibilitySummary =
    hasPromoLocked || isPromoOnlyPlayer || effectiveMinCashout !== null;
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
    !accountAgeBlocked &&
    !promoFeesFirst &&
    maxCashableFill !== null &&
    maxCashableFill > 0 &&
    !maxFillBelowMin;
  const maxCashableTooltip =
    availableCashable === null
      ? `Available Chips: ${unreadWord}`
      : maxCashableFill === null || maxCashableFill <= 0
        ? 'No Cashable Chips Available To Fill'
        : maxFillBelowMin && effectiveMinCashout !== null
          ? `Available (${formatWalletChips(maxCashableFill)}) Is Below The ${formatWalletChips(effectiveMinCashout)} Minimum`
          : `Fill Maximum Eligible Amount (${formatWalletChips(maxCashableFill)} Chips)`;
  const cooldownCountdown = formatCooldownCountdown(timeline?.cooldownNextEligibleAt ?? null);
  const cooldownActive = cooldownCountdown !== null;
  const hasPendingBlock = heldCount > 0 || timeline?.hasPendingRequest === true;
  const balanceBlocked =
    availableCashable !== null &&
    !(effectiveMinCashout === null
      ? availableCashable > 0
      : availableCashable >= effectiveMinCashout);
  // Without a club minimum from the page, only the timeline can say there is none.
  const minimumRead: CheckState =
    promoRead === 'ready' && effectiveMinCashout === null ? timelineRead : promoRead;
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
      `Free Chips Not Cashable Yet: ${promoSummary ? `${formatWalletChips(promoLocked)} Chips` : 'Unavailable'}`,
      `Promo Fee Remaining: ${promoSummary ? `${formatWalletChips(promoSummary.fee_remaining)} Chips` : 'Unavailable'}`,
      `Club Minimum Cash-Out: ${effectiveMinCashout !== null ? `${formatWalletChips(effectiveMinCashout)} Chips` : timeline ? 'None' : 'Unavailable'}`,
      `Cooldown Status: ${cooldownActive ? `Active (${cooldownCountdown} remaining, next eligible ${timeline?.cooldownNextEligibleAt ?? ''})` : timeline ? 'Clear' : 'Unavailable'}`,
      `Pending Cash-Out: ${hasPendingBlock ? 'Yes (Open Request)' : timeline ? 'None' : 'Unavailable'}`,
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
    !accountAgeBlocked &&
    !promoFeesFirst &&
    !!requests.get('request', 'cashout_request');

  const blockedCount = [
    balanceBlocked,
    cooldownActive,
    hasPendingBlock,
    accountAgeBlocked,
    promoFeesFirst !== null,
    promoCapRemaining !== null && promoCapRemaining <= 0,
    hasCapsConfigured && !capsPass,
  ].filter(Boolean).length;
  const reads = [promoRead, timelineRead];
  const checks: { label: string; tone: 'green' | 'blue' | 'red' } =
    blockedCount > 0
      ? { label: `${blockedCount} Blocked`, tone: 'red' }
      : reads.includes('error')
        ? { label: 'Not Checked', tone: 'blue' }
        : reads.includes('loading')
          ? { label: 'Checking', tone: 'blue' }
          : { label: 'All Clear', tone: 'green' };
  const status: { label: string; tone: 'green' | 'blue' | 'red' } =
    heldCount > 0
      ? { label: `${heldCount} Held`, tone: 'blue' }
      : success
        ? { label: 'Submitted', tone: 'green' }
        : combinedError || !balanceAvailable
          ? { label: 'Attention', tone: 'red' }
          : isSubmitting || loadingPending
            ? { label: 'Checking', tone: 'blue' }
            : blockedCount > 0
              ? { label: 'Not Eligible Yet', tone: 'red' }
              : checks.tone === 'green'
                ? { label: 'Ready', tone: 'green' }
                : { label: checks.label, tone: 'blue' };
  const showPromoCase =
    promoSummary !== null &&
    (hasPromoLocked || (promoSummary.open_grants ?? 0) > 0 || promoFeesRemaining > 0);

  const handleForfeitPromoDust = async () => {
    if (
      forfeitingDust ||
      !clubId ||
      typeof PromoPlayThroughService.forfeitPromoDust !== 'function'
    ) {
      return;
    }
    setForfeitingDust(true);
    try {
      const res = await PromoPlayThroughService.forfeitPromoDust(clubId);
      if (!isCurrent()) return;
      setMyDiagnostic(res.diagnostic);
      toast?.success(
        `Cleared ${formatWalletChips(res.forfeited_amount)} Promo Dust Back To The Club Promo Fund.`
      );
      onComplete?.();
    } catch (err) {
      reportError(err, 'CashoutRequestModal.forfeitPromoDust');
      toast?.error(safeErrorMessage(err, 'Promo Dust Could Not Be Cleared'));
    } finally {
      if (isCurrent()) setForfeitingDust(false);
    }
  };

  const formatGrantSource = (kind: string) => titleCase(kind.replace(/_/g, ' '));

  return (
    <div
      className="arena-workspace arena-cashier cashout-page"
      ref={pageRef}
      tabIndex={-1}
      role="region"
      aria-labelledby="cashout-page-title"
      data-cashier-surface="cashout"
    >
      <span className="arena-switch cashout-page__back">
        <button type="button" onClick={closeIfIdle} disabled={isBusy}>
          Back To Cashier
        </button>
      </span>
      <ArenaWorkspaceHeader
        area="cashier"
        title="Request Cashout"
        id="cashout-page-title"
        context={myDiagnostic?.club_name ? `Cashier - ${myDiagnostic.club_name}` : 'Cashier'}
        summary="Ask Your Agent To Cash Out Your Chips, See What You Can Cash Out Now, And Follow Every Request."
      />

      {/* The balance every check on this page is made against. Exact, and never
          abbreviated: it is the ceiling the request is measured by. An
          unreadable balance says so; it never prints as zero. */}
      {showEligibilitySummary ? (
        <div data-testid="cashout-eligibility-summary">
          <dl className="cashout-page__meters">
            <div className="arena-meter">
              <dt>Wallet Balance</dt>
              <dd data-tone={balanceAvailable ? undefined : 'red'}>
                {balanceAvailable ? `${formatWalletChips(currentBalance)} Chips` : 'Unavailable'}
              </dd>
            </div>
            <div className="arena-meter" data-testid="cashout-available-row">
              <dt>
                {hasPromoLocked
                  ? 'Cashable Now (Deposits & Real Profits)'
                  : 'Available To Cash Out'}
              </dt>
              <dd
                data-tone={
                  availableCashable !== null ? 'live' : promoRead === 'loading' ? undefined : 'red'
                }
              >
                {availableCashable !== null
                  ? `${formatWalletChips(availableCashable)} Chips`
                  : unreadWord}
              </dd>
            </div>
            {hasPromoLocked && (
              <div className="arena-meter" data-testid="cashout-promo-locked-row">
                <dt>Promo Locked (4x Play-Through)</dt>
                <dd>{formatWalletChips(promoLocked)} Chips</dd>
              </div>
            )}
            {myDiagnostic && myDiagnostic.in_play_chips > 0 && (
              <div className="arena-meter" data-testid="cashout-in-play-row">
                <dt>In Play At Tables</dt>
                <dd>{formatWalletChips(myDiagnostic.in_play_chips)} Chips</dd>
              </div>
            )}
            {effectiveMinCashout !== null && (
              <div className="arena-meter" data-testid="cashout-min-row">
                <dt>Minimum Cash Out</dt>
                <dd>{formatWalletChips(effectiveMinCashout)} Chips</dd>
              </div>
            )}
          </dl>
          {(hasPromoLocked || isPromoOnlyPlayer || ownCashableNow !== null) && (
            <p className="cro-note cashout-page__rules" data-testid="cashout-payout-day-note">
              {isPromoOnlyPlayer &&
                `Promo-Only Cashouts Need Owner Approval And Are Paid From ${promoPayoutDay(timeline?.payoutOpensAt) ?? 'The Payout Date'}. `}
              {ownCashableNow !== null &&
                `Up To ${formatWalletChips(ownCashableNow)} Chips Go To Your Agent Now. A Larger Request Includes Promo Money: The Club Owner Approves It And It Is Paid ${promoPartDay ? `From ${promoPartDay}` : 'From The Payout Date'}. `}
              <PromoRulesInlineLink label="How Promo Chips Work" className="cro-promo-link" />
            </p>
          )}
          {myDiagnostic?.deposit_unlock_eligible && (
            <p className="cro-note cashout-page__rules" data-testid="cashout-deposit-unlock-hint">
              Deposit Over 25 Real Chips (
              {formatWalletChips(myDiagnostic.deposit_needed_to_unblock)} More) To Unlock Cashouts
              On Your Deposits And Real Profits Immediately.
            </p>
          )}
          {myDiagnostic?.can_forfeit_dust && (
            <div className="cro-note cashout-page__rules">
              <button
                type="button"
                className="promo-progress__retry"
                data-testid="cashout-forfeit-dust-btn"
                disabled={forfeitingDust}
                onClick={() => void handleForfeitPromoDust()}
              >
                {forfeitingDust
                  ? 'Clearing Promo Dust...'
                  : `Clear ${formatWalletChips(myDiagnostic.open_promo_chips)} Promo Dust`}
              </button>
            </div>
          )}
          {myDiagnostic && (myDiagnostic.open_promo_chips > 0 || myDiagnostic.blocked) && (
            <details
              className="cro-note cashout-page__rules"
              data-testid="player-cashout-breakdown"
            >
              <summary>Cashout Eligibility Breakdown</summary>
              <p>
                Club: {myDiagnostic.club_name || clubId} · Status:{' '}
                {myDiagnostic.blocked
                  ? `Blocked (${myDiagnostic.block_detail || myDiagnostic.block_reason || 'Restricted'})`
                  : `Ready - Routes To ${myDiagnostic.routes_to === 'owner_15th' ? 'Club Owner (15th)' : 'Agent Immediately'}`}
              </p>
              <p>
                Open Promo: {formatWalletChips(myDiagnostic.open_promo_chips)} · Net Deposits:{' '}
                {formatWalletChips(myDiagnostic.net_deposits)} · Fees Paid:{' '}
                {formatWalletChips(myDiagnostic.fees_paid)} /{' '}
                {formatWalletChips(myDiagnostic.fees_required)}
                {myDiagnostic.is_promo_only && myDiagnostic.account_age_unlocks_at
                  ? ` · 14-Day Unlock: ${new Date(myDiagnostic.account_age_unlocks_at).toLocaleDateString()}`
                  : ''}
              </p>
              {myDiagnostic.active_grants.length > 0 && (
                <ul data-testid="player-active-promo-grants">
                  {myDiagnostic.active_grants.map((grant) => (
                    <li key={grant.grant_id}>
                      {formatGrantSource(grant.source_kind)} ·{' '}
                      {grant.granted_at ? new Date(grant.granted_at).toLocaleDateString() : ''} ·{' '}
                      {formatWalletChips(grant.remaining_amount)} Of{' '}
                      {formatWalletChips(grant.original_amount)} Chips Remaining
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
        </div>
      ) : (
        <dl className="cashout-page__meters">
          <div className="arena-meter">
            <dt>Balance</dt>
            <dd data-tone={balanceAvailable ? 'live' : 'red'}>
              {balanceAvailable ? `${formatWalletChips(currentBalance)} Chips` : 'Unavailable'}
            </dd>
          </div>
        </dl>
      )}

      <div className="cro-receipts">
        <CashoutReceiptChecks checks={receiptChecks} />
      </div>

      <div className="cashout-page__columns">
        <div className="cashout-page__column">
          <section className="arena-case cashout-page__case" aria-labelledby="cashout-amount-title">
            <h2 className="arena-section-title" id="cashout-amount-title">
              Cash Out Chips
              <small data-tone={status.tone}>{status.label}</small>
            </h2>
            {success ? (
              <p role="status" className="cro-note cro-success">
                {successText}
              </p>
            ) : (
              <div className="cro-form">
                <div className="cro-field">
                  <label className="cro-label" htmlFor="cashout-amount">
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
                    <span className="cro-unit">Chips</span>
                    <button
                      type="button"
                      className="cro-max-btn cro-ink--blue"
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
                    <p className="cro-note cro-error" data-testid="cashout-below-min-hint">
                      {belowMinHint}
                    </p>
                  )}
                  {cashableShortfall !== null &&
                    cashableShortfall > 0 &&
                    effectiveMinCashout !== null && (
                      <p className="cro-note cro-error" data-testid="cashout-shortfall-note">
                        {formatWalletChips(cashableShortfall)} More Cashable Chips Needed To Reach
                        The {formatWalletChips(effectiveMinCashout)} Minimum.
                      </p>
                    )}
                </div>
                <div className="cro-field">
                  <label className="cro-label" htmlFor="cashout-note">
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
                  <p role="alert" className="cro-note cro-error">
                    {combinedError}
                    {requests.error && (
                      <>
                        {' '}
                        <button type="button" className="cro-preset" onClick={requests.invalidate}>
                          Refresh
                        </button>
                      </>
                    )}
                  </p>
                )}
                <div className="arena-switch cashout-page__actions">
                  <button
                    type="button"
                    className="cashout-page__primary"
                    aria-label={isSubmitting ? 'Checking...' : 'Check Or Request Cashout'}
                    disabled={!canRequest}
                    onClick={handleSubmit}
                  >
                    {isSubmitting ? 'Checking...' : 'Request Cashout'}
                  </button>
                </div>
                <p className="cro-note">
                  Your Chips Will Be Held Until {approver} Approves The Cashout
                  {asksPromoMoney && promoPartDay ? `, From ${promoPartDay}` : ''}. You Can Cancel
                  Anytime Before Approval.
                </p>
              </div>
            )}
          </section>

          {(loadingPending || !rowsScope.current?.() || heldCount > 0) && (
            <section
              className="arena-case cashout-page__case"
              aria-labelledby="cashout-pending-title"
            >
              <h2 className="arena-section-title" id="cashout-pending-title">
                Pending Requests
                {heldCount > 0 && <small>{heldCount} Held</small>}
              </h2>
              {(loadingPending || !rowsScope.current?.()) && heldCount === 0 && (
                <div className="cro-block" aria-busy="true">
                  <p className="cro-loading">Checking For Pending Requests...</p>
                </div>
              )}

              {heldCount === 100 && (
                <p className="cro-note cro-ink--muted">
                  Showing The Most Recent 100 Pending Requests.
                </p>
              )}
              {heldCount > 0 && (
                <div className="cro-block">
                  {visiblePendingCashouts.map((cashout) => (
                    <div key={cashout.id} className="arena-ledger-row cro-pending">
                      <div className="cro-row cro-row--plain">
                        <strong className="cro-value cro-ink--blue">
                          {Number.isInteger(cashout.amount)
                            ? cashout.amount.toLocaleString()
                            : cashout.amount.toLocaleString(undefined, TWO_PLACES)}{' '}
                          Chips
                        </strong>
                        <span className="cro-when cro-ink--muted">
                          {titleCase(formatRelativeShort(cashout.createdAt))}
                        </span>
                      </div>
                      {payoutOpensAt(cashout.id) && (
                        <span className="cro-payout" data-testid="cashout-payout-opens">
                          {promoPayoutLabel(payoutOpensAt(cashout.id))}
                        </span>
                      )}
                      <CashoutStepTracker status={cashout.status} />
                      <button
                        type="button"
                        className="cro-cancel cro-ink--red"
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
                  <p className="cro-note cro-ink--blue">
                    These Chips Are Held Until {heldBy} The Request Or You Cancel.
                  </p>
                </div>
              )}
            </section>
          )}

          <section
            className="arena-case cashout-page__case cro-timeline"
            aria-labelledby="cashout-timeline-title"
          >
            <h2 className="arena-section-title" id="cashout-timeline-title">
              Cash-Out History
            </h2>
            <button
              type="button"
              className="arena-ledger-row cro-timeline__toggle"
              data-testid="cashout-timeline-toggle"
              aria-expanded={timelineOpen}
              onClick={() => setTimelineOpen((open) => !open)}
            >
              Recent Cash-Out Timeline
              {timeline ? ` (${timeline.items.length})` : ''}
            </button>
            {timelineOpen && (
              <div className="cro-timeline__body" data-testid="cashout-recent-timeline">
                {!timeline ? (
                  <p className="cro-ink--muted cro-note">
                    {timelineRead === 'error' ? (
                      <>
                        Your Cash-Out History Could Not Be Read.{' '}
                        <button type="button" className="cro-preset" onClick={retryTimeline}>
                          Retry
                        </button>
                      </>
                    ) : (
                      'Reading Your Cash-Out History...'
                    )}
                  </p>
                ) : timeline.items.length === 0 ? (
                  <p className="cro-ink--muted cro-note">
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
                          className="arena-ledger-row cro-timeline__item"
                          data-testid="cashout-timeline-item"
                        >
                          <div className="cro-timeline__row">
                            <strong className="cro-timeline__amount cro-ink--silver">
                              {formatWalletChips(item.amount)} Chips
                            </strong>
                            {createdLabel && (
                              <span className="cro-timeline__time cro-ink--muted">
                                {createdLabel}
                              </span>
                            )}
                          </div>
                          <div className={`cro-timeline__stage ${stage.ink}`}>{stage.trail}</div>
                          {terminalLabel && terminalTs !== item.createdAt && (
                            <div className="cro-timeline__meta cro-ink--muted">
                              Updated: {terminalLabel}
                            </div>
                          )}
                          {item.agentNote && (
                            <div className="cro-timeline__note cro-ink--silver">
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
          </section>
        </div>

        <div className="cashout-page__column">
          <section
            className="arena-case cashout-page__case cashout-page__checklist"
            aria-labelledby="cashout-checklist-title"
            data-testid="cashout-eligibility-checklist"
          >
            <h2 className="arena-section-title" id="cashout-checklist-title">
              Eligibility Checklist
              <small data-tone={checks.tone} data-testid="cashout-checks">
                {checks.label}
              </small>
            </h2>
            <ul className="cro-checklist__list">
              <li
                className="arena-ledger-row cro-checklist__item"
                data-testid="checklist-min-balance"
              >
                <CheckMark badge={balanceBlocked ? 'Blocked' : checkBadge(minimumRead, false)} />
                <span className="cro-checklist__text">
                  {`${
                    availableCashable !== null
                      ? `Cashable ${formatWalletChips(availableCashable)}`
                      : `Cashable Balance: ${unreadWord}`
                  }${
                    effectiveMinCashout !== null
                      ? `, Club Minimum ${formatWalletChips(effectiveMinCashout)}`
                      : timeline
                        ? ' (No Club Minimum)'
                        : ''
                  }`}
                </span>
              </li>
              <li className="arena-ledger-row cro-checklist__item" data-testid="checklist-cooldown">
                <CheckMark badge={checkBadge(timelineRead, cooldownActive)} />
                <span className="cro-checklist__text">
                  {cooldownActive
                    ? `Cooldown Active: ${cooldownCountdown} Remaining${
                        formatTimelineTimestamp(timeline?.cooldownNextEligibleAt ?? null)
                          ? ` (${formatTimelineTimestamp(timeline?.cooldownNextEligibleAt ?? null)})`
                          : ''
                      }`
                    : !timeline
                      ? 'Cooldown And Limits'
                      : timeline.cooldownHours > 0
                        ? `Cooldown Clear (${timeline.cooldownHours}h Club Window)`
                        : 'Cooldown Clear'}
                  {timelineRead === 'error' && (
                    <>
                      {' '}
                      <button type="button" className="cro-preset" onClick={retryTimeline}>
                        Retry
                      </button>
                    </>
                  )}
                </span>
              </li>
              <li className="arena-ledger-row cro-checklist__item" data-testid="checklist-pending">
                <CheckMark badge={hasPendingBlock ? 'Blocked' : checkBadge(timelineRead, false)} />
                <span className="cro-checklist__text">
                  {hasPendingBlock
                    ? 'Pending Cash-Out Already Open'
                    : timeline
                      ? 'No Pending Cash-Out Already Open'
                      : 'Pending Cash-Out'}
                </span>
              </li>
              <li className="arena-ledger-row cro-checklist__item" data-testid="checklist-promo">
                <CheckMark badge={checkBadge(promoRead, false)} />
                <span className="cro-checklist__text">
                  {!promoSummary
                    ? 'Promo Chips'
                    : hasPromoLocked
                      ? `${formatWalletChips(promoLocked)} Free Chips Need More Fees First${promoFeesFirst ? '' : '. The Rest Can Be Cashed Out'}`
                      : promoIncomplete
                        ? 'Your Free Chips In Play Still Need Fees'
                        : 'No Promo Fees Left To Pay'}{' '}
                  <PromoRulesInlineLink label="Promo Rules" className="cro-promo-link" />
                </span>
              </li>
              {promoFeesFirst && (
                <li
                  className="arena-ledger-row cro-checklist__item"
                  data-testid="checklist-promo-fees-first"
                >
                  <span className="cro-checklist__badge cro-ink--red">Blocked</span>
                  <span className="cro-checklist__text">{promoFeesFirst}</span>
                </li>
              )}
              {accountAgeBlocked && accountAgeOpensLabel && (
                <li
                  className="arena-ledger-row cro-checklist__item"
                  data-testid="checklist-account-age"
                >
                  <span className="cro-checklist__badge cro-ink--red">Blocked</span>
                  <span className="cro-checklist__text">
                    Your First Cashout Opens {accountAgeOpensLabel}
                  </span>
                </li>
              )}
              {promoCapRemaining !== null && (
                <li
                  className="arena-ledger-row cro-checklist__item"
                  data-testid="checklist-promo-cap"
                >
                  <span
                    className={`cro-checklist__badge ${promoCapRemaining > 0 ? 'cro-ink--green' : 'cro-ink--red'}`}
                  >
                    {promoCapRemaining > 0 ? 'Pass' : 'Blocked'}
                  </span>
                  <span className="cro-checklist__text">
                    {`${formatWalletChips(promoCapRemaining)} Chips Left Of The ${PROMO_CASHOUT_LIMIT_TIMES}x Promo Limit${
                      capLiftsAt !== null && capLiftsAt > 25
                        ? `. It Ends Once You Have Deposited ${formatWalletChips(capLiftsAt)}`
                        : ''
                    }`}
                  </span>
                </li>
              )}
              <li className="arena-ledger-row cro-checklist__item" data-testid="checklist-rakeback">
                <span
                  className={`cro-checklist__badge ${hasPendingRakeback ? 'cro-ink--blue' : 'cro-ink--green'}`}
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
                <li className="arena-ledger-row cro-checklist__item" data-testid="checklist-caps">
                  <span
                    className={`cro-checklist__badge ${capsPass ? 'cro-ink--green' : 'cro-ink--red'}`}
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
            <div className="arena-switch cashout-page__actions">
              <button
                type="button"
                data-testid="cashout-copy-support-btn"
                onClick={() => void handleCopySupportSummary()}
              >
                {copiedSummary ? 'Copied!' : 'Copy Support Summary'}
              </button>
            </div>
            {hasPendingRakeback && (
              <p className="cro-note" data-testid="cashout-pending-rakeback">
                Pending Weekly Rakeback: {formatWalletChips(pendingRakeback)} (Not Yet Credited To
                Wallet)
              </p>
            )}
          </section>

          <section
            className={`cashout-page__promo ${showPromoCase ? 'arena-case cashout-page__case' : ''}`}
            aria-label="Promo Play Through"
          >
            {showPromoCase && <h2 className="arena-section-title">Promo Play Through</h2>}
            <PromoPlayThroughProgress
              clubId={clubId}
              cashoutRequested
              onSummaryChange={readPromo}
            />
          </section>
        </div>
      </div>
    </div>
  );
}
