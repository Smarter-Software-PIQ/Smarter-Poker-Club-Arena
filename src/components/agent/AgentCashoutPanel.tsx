/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  AGENT CASHOUT PANEL — Manage Player Cashout Requests
 * ═══════════════════════════════════════════════════════════════════════════════
 * Component for agents to view and process pending cashout requests
 *
 * THE CONSOLE (#ClubArenaConsole). This was an 18px rounded navy panel with a
 * blur and two shadows, a header bar, an orange gradient count pill, a rounded
 * square refresh button, a 44px round avatar disc with an amber ring and a
 * glow, a bordered card per request, a green gradient "Approve" lozenge, a
 * red outlined "Reject" lozenge and a dashed amber notice box.
 *
 * It is now Dan's approved spade master: PENDING CASHOUTS is engraved in the
 * header well, the queue length prints into the master's PAINTED pill slot
 * (the orange gradient badge is gone, not restyled), each request is a ROW on
 * the black glass with the player on the left and the amount in engraved
 * silver on the right, and APPROVE / REJECT are lit words - white for the one
 * that moves chips into the agent wallet, the master's red for the one that
 * sends them back.
 *
 * Each accepted decision keeps its durable operation identity across failures.
 * `inFlightRef` refuses a second tap on the same card; receipt recovery and
 * current-account checks precede the atomic cashout transaction. General
 * settlement locks never gate cashout decisions. Realtime uses a resolved club
 * UUID, and the exact chip amount is never abbreviated.
 *
 * EVERY ANIMATION STILL PLAYS (CLAUDE.md 10.6): the first-load skeleton keeps
 * `animationsShimmerFade` and `animationsShimmerSlide` at their own durations
 * and stagger, moved onto flat engraved bars instead of rounded ones, and the
 * per-row stagger fade is unchanged.
 */

import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  type ComponentProps,
} from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import { cashoutService, CashoutRequest } from '../../services/CashoutService';
import {
  outcomeNeedsReceiptCheck,
  CashoutReceiptChecks,
  useCashoutReceiptChecks,
} from '../wallet/CashoutReceiptChecks';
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
import { useAuthUser } from '../../hooks/useAuthUser';
import { masterBus } from '../../core/MasterBus';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { formatRelativeShort } from '@/lib/date';
import { sumChips } from '../../utils/cashierAmount';
import { formatWalletChips } from '../../utils/format';
import {
  fetchPlayerCashoutVerification,
  type PlayerCashoutVerification,
} from '../../lib/clubMinCashout';
import { escalateCashoutUnionRescue } from '../../services/CashoutSettingsService';
import {
  readFreerollSharedInfraFlags,
  type FreerollSharedInfraFlag,
} from '../../services/PromoOperatorAnalyticsService';
import PlayerPromoForensicDrawer from '../promo/PlayerPromoForensicDrawer';
import { titleCase } from '../../utils/titleCase';
import { promoPayoutGate, promoPayoutLabel } from '../../utils/promoPayoutGate';
import './AgentCashoutPanel.css';
import { reportError } from '../../utils/errorReporter';
import { SpadeConsole } from '../console/SpadeConsole';
import { ClubPageSection } from '../club/ClubPageSection';
import './AgentCashoutArena.css';

import { safeErrorMessage } from '../../utils/safeErrorMessage';

const DEFAULT_CASHOUT_AVATAR = 'https://smarter.poker/avatars/table/free_ninja@2x.webp';

function resolveCashoutAvatar(url?: string | null): string {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return DEFAULT_CASHOUT_AVATAR;
  if (/^data:image\/svg\+xml\b/i.test(trimmed)) {
    let decoded = trimmed;
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      // keep raw
    }
    if (
      (/<linearGradient\b/i.test(decoded) && /letter-spacing=["']1["']/i.test(decoded)) ||
      /<text\b[^>]*>\s*[A-Za-z0-9?]{0,3}\s*<\/text>/i.test(decoded)
    ) {
      return DEFAULT_CASHOUT_AVATAR;
    }
  }
  return trimmed.startsWith('/avatars/') ? `https://smarter.poker${trimmed}` : trimmed;
}

/**
 * The amount about to move prints exactly: whole when it is whole, to two
 * places when it is not. A bare `toLocaleString()` printed 18,400.50 as
 * "18,400.5" (launch audit R-10).
 */
const TWO_PLACES = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;

interface AgentCashoutPanelProps {
  clubId?: string;
  onCashoutProcessed?: () => void;
  /** Show only this player's request (the member record, Dan 2026-10-23). */
  playerId?: string;
  /** The well's eyebrow; the Agent Desk keeps its own. */
  eyebrow?: string;
  /** Present when the panel is opened as a dialog over the cashier. */
  onClose?: () => void;
  /** True from a decision's tap until its outcome is known, so a host that
   *  shows the panel as a dialog keeps it open until the operator sees it. */
  onBusyChange?: (busy: boolean) => void;
  /** #SmarterDesign (batch 6, 2026-11-28): a section of an arena workspace
   *  page (Agent Team's Payouts tab and, since batch 7, the player record's
   *  Cash Out Requested panel) wears the thin chrome case, chrome keys and
   *  chrome rows instead of the painted console. The Cashier's dialog leaves
   *  it off and keeps its console. */
  arena?: boolean;
}

/** The arena case takes the console's own props, so the panel passes the
 *  same title, eyebrow, pill and title id to either frame. */
function ArenaCase(props: ComponentProps<typeof SpadeConsole>) {
  return <ClubPageSection {...props} arena />;
}

export default function AgentCashoutPanel(props: AgentCashoutPanelProps) {
  const { user } = useAuthUser();
  const key = useCashoutScopeKey(user?.id, JSON.stringify([props.clubId, props.playerId ?? null]));
  return <AgentCashoutContent key={key} {...props} />;
}

/** A promo cashout is late from the day it may be paid, not the day it was asked for. */
function dueSince(cashout: { createdAt: string; payoutOpensAt?: string | null }): number {
  const opens = Date.parse(cashout.payoutOpensAt ?? '');
  const asked = Date.parse(cashout.createdAt);
  return Number.isFinite(opens) ? Math.max(asked, opens) : asked;
}

function AgentCashoutContent({
  clubId,
  onCashoutProcessed,
  playerId,
  eyebrow = 'Agent Desk',
  onClose,
  onBusyChange,
  arena = false,
}: AgentCashoutPanelProps) {
  const Frame = arena ? ArenaCase : SpadeConsole;
  const frameClass = arena ? 'acp acp--arena' : 'acp';
  /** A painted-console class, worn only on the console. */
  const painted = (cls: string) => (arena ? '' : ` ${cls}`);
  const isMounted = useIsMounted();
  const { user } = useAuthUser();
  const isCurrent = useCashoutScope(user?.id, clubId ?? 'all-clubs');
  const loadGeneration = useRef(0);
  const rowsCurrent = useRef<(() => boolean) | null>(null);
  // Visibility belongs to the original account/view, even during a same-scope
  // refresh. The stricter row generation still controls financial actions.
  const rowsScope = useRef<(() => boolean) | null>(null);
  const [cashouts, setCashouts] = useState<CashoutRequest[]>([]);
  const [loading, setLoading] = useState(true);
  /* One id PER CARD (launch audit D-21): a single id relabelled card A back
     to "Approve Cashout" the moment card B was tapped, and A's finish then
     cleared B's label. Keyed exactly like `inFlightRef`. */
  const [processing, setProcessing] = useState<ReadonlySet<string>>(() => new Set());
  const deciding = processing.size > 0;
  // Before paint, so no key lands between the tap and the host knowing. A panel
  // that leaves mid-decision (account, club or role change) is no longer busy.
  const reportBusy = useRef(onBusyChange);
  reportBusy.current = onBusyChange;
  useLayoutEffect(() => {
    if (!deciding) return;
    reportBusy.current?.(true);
    return () => reportBusy.current?.(false);
  }, [deciding]);
  const [error, setError] = useState<string | null>(null);
  const [visibleItems, setVisibleItems] = useState<Set<number>>(new Set());
  const [openVerifications, setOpenVerifications] = useState<ReadonlySet<string>>(() => new Set());
  const [verificationLoading, setVerificationLoading] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [verificationData, setVerificationData] = useState<
    Record<string, PlayerCashoutVerification | null>
  >({});
  const [infraFlags, setInfraFlags] = useState<Record<string, FreerollSharedInfraFlag>>({});
  /** Cashouts whose shared device check was asked for and could not be read. */
  const [uncheckedInfra, setUncheckedInfra] = useState<ReadonlySet<string>>(() => new Set());
  const [forensicTarget, setForensicTarget] = useState<{ clubId: string; userId: string } | null>(
    null
  );
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  /**
   * `disabled={processing.has(cashout.id)}` needs a render to take effect. Two
   * taps in the same frame both read the old value and both called an RPC that
   * moves real chips. The set is written synchronously, so the second tap on the
   * SAME card is refused in the same tick.
   *
   * Per cashout, not global: two different players' requests are two different
   * decisions, and their buttons are separately enabled on screen. A global lock
   * would leave the second card looking tappable and doing nothing.
   */
  const inFlightRef = useRef<Set<string>>(new Set());
  const queuedCashoutReload = useRef(false);
  const blockedDecisions = useRef(new Set<string>());
  const [, redrawBlockedDecisions] = useState(0);

  /**
   * The skeleton belongs to the FIRST load only. `setLoading(true)` on every
   * refresh meant that each debounced BALANCE_UPDATED - and every cashout row
   * changing anywhere in the club - replaced the whole worked queue with three
   * shimmer bars and then re-ran the 60ms stagger fade. An agent reading a
   * request watched it vanish and slide back in under their thumb.
   */
  const hasLoadedRef = useRef(false);

  // Load pending cashouts
  const loadCashouts = useCallback(async () => {
    if (!user?.id || !isCurrent()) return;
    // Own realtime/balance events must not retire the accepted row while its
    // verified receipt is being acknowledged. Account/route fences stay live.
    if (inFlightRef.current.size > 0) {
      queuedCashoutReload.current = true;
      return;
    }
    const generation = ++loadGeneration.current;
    const current = () => isCurrent() && generation === loadGeneration.current;

    if (!hasLoadedRef.current) setLoading(true);
    try {
      const scoped = await cashoutService.getAgentPendingCashouts(user.id, clubId);
      const pending = playerId ? scoped.filter((row) => row.playerId === playerId) : scoped;
      if (!current()) return;
      rowsCurrent.current = current;
      rowsScope.current = isCurrent;
      blockedDecisions.current.clear();
      setCashouts(pending);
      // A load that succeeded clears the previous failure. Without this the
      // error banner sat above a perfectly fresh list forever.
      setError(null);
      setVisibleItems(new Set());
      // Clear previous stagger timers
      staggerTimersRef.current.forEach((t) => clearTimeout(t));
      staggerTimersRef.current = pending.map((_, i) =>
        setTimeout(() => {
          if (current()) setVisibleItems((prev) => new Set(prev).add(i));
        }, i * 60)
      );
      if (pending.length === 0) {
        setInfraFlags({});
      }
    } catch (err) {
      reportError(err, 'AgentCashoutPanel.Failed_to_load_cashouts');
      if (current()) {
        rowsScope.current = isCurrent;
        setCashouts([]);
        setError(safeErrorMessage(err, 'Failed To Load Cashout Requests'));
      }
    }
    if (current()) {
      hasLoadedRef.current = true;
      setLoading(false);
    }
  }, [user?.id, clubId, playerId, isCurrent]);

  useEffect(() => {
    loadCashouts();

    // Bus listener: instant refresh when any balance changes (cashout requested/cancelled)
    const unsubBalance = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => {
        loadCashouts();
      },
      500
    );

    // Bus listener: refresh when data mutations occur (replaces 30s polling)
    const unsubMutation = masterBus.subscribeDebounced(
      'DATA_MUTATED',
      () => {
        loadCashouts();
      },
      500
    );

    // Supabase real-time via masterBus channel manager: instant refresh on cashout_requests changes
    const channelKey = `agent-cashouts-${user?.id || 'anon'}-${clubId || 'all'}`;

    /**
     * THE FILTER HAS TO CARRY A UUID.
     *
     * `clubId` arrives from a route param and is routinely a 6-digit club code
     * or a slug - that is the entire reason every service call in this file goes
     * through resolveClubUUID first. `club_id=eq.25450` against a uuid column
     * matches nothing, so scoping the subscription silently switched realtime
     * OFF for exactly the clubs whose id was not already a uuid, and the panel
     * fell back to the debounced bus events alone. Resolve first, subscribe
     * second; an unresolvable id subscribes unfiltered rather than to nothing.
     */
    let cancelled = false;
    let acquiredChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
    const setupRealtime = async () => {
      if (!user?.id) return;
      const resolved = clubId ? await resolveClubUUID(clubId) : null;
      if (cancelled || !isMounted.current || (clubId && !resolved)) return;

      const changeFilter: {
        event: '*';
        schema: 'public';
        table: 'cashout_requests';
        filter: string;
      } = {
        event: '*',
        schema: 'public',
        table: 'cashout_requests',
        filter: resolved ? `club_id=eq.${resolved}` : `agent_id=eq.${user.id}`,
      };

      const channel = masterBus.getOrCreateChannel(channelKey);
      acquiredChannel = channel;
      channel.on('postgres_changes', changeFilter, () => {
        loadCashouts();
      });
      if (resolved) {
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'club_notice_board',
            filter: `club_id=eq.${resolved}`,
          },
          (payload: { new?: { cashout_id?: string } }) => {
            // Escalation leaves the financial request and its timestamps intact.
            // Retire idle private actions immediately, then read server capabilities.
            const changedId = payload.new?.cashout_id;
            if (changedId && !inFlightRef.current.has(changedId)) {
              blockedDecisions.current.add(changedId);
              redrawBlockedDecisions((value) => value + 1);
            }
            if (inFlightRef.current.size === 0) rowsCurrent.current = null;
            void loadCashouts();
          }
        );
      }
      channel
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'club_notice_access_events',
            filter: `user_id=eq.${user.id}`,
          },
          (payload: { new: { club_id?: string; can_access?: boolean } }) => {
            if (resolved && payload.new.club_id !== resolved) return;
            if (payload.new.can_access === false) {
              ++loadGeneration.current;
              rowsCurrent.current = null;
              setCashouts([]);
              setError('Club Access Changed. Refresh To Verify Available Requests.');
              masterBus.removeRegisteredChannel(channelKey, channel);
              acquiredChannel = null;
            } else void loadCashouts();
          }
        )
        .subscribe((status: string, err?: Error) => {
          if (status === 'CHANNEL_ERROR') {
            if (err) reportError(err?.message || err, 'AgentCashoutPanel._Realtime_channel_error');
          }
          if (status === 'TIMED_OUT') {
            reportError(
              'Realtime channel timed out',
              'AgentCashoutPanel._Realtime_channel_timeout'
            );
          }
        });
    };
    masterBus.registerChannelFactory?.(channelKey, () => {
      if (!cancelled) void setupRealtime();
    });
    void setupRealtime();
    const refresh = () => void loadCashouts();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      unsubBalance();
      unsubMutation();
      masterBus.removeChannelFactory?.(channelKey);
      if (acquiredChannel) {
        masterBus.removeRegisteredChannel(channelKey, acquiredChannel);
      }
      staggerTimersRef.current.forEach((t) => clearTimeout(t));
      staggerTimersRef.current = [];
    };
  }, [loadCashouts, user?.id, clubId, isMounted]);

  const decisions = usePreparedCashoutOperations(
    cashouts
      .filter((row) => row.canDecide === true)
      .flatMap((row) => [
        {
          key: `${row.id}:approve`,
          intent: {
            userId: user?.id ?? '',
            receiptViewCurrent: isCurrent,
            playerId: row.playerId,
            clubId: row.clubId,
            targetId: row.id,
            kind: 'cashout_approve' as const,
            amount: row.amount,
          },
        },
        {
          key: `${row.id}:reject`,
          intent: {
            userId: user?.id ?? '',
            receiptViewCurrent: isCurrent,
            playerId: row.playerId,
            clubId: row.clubId,
            targetId: row.id,
            kind: 'cashout_decline' as const,
            amount: row.amount,
            note: 'Request Declined',
          },
        },
      ]),
    rowsCurrent.current,
    cashouts
  );

  const receiptChecks = useCashoutReceiptChecks(isCurrent, () => {
    void loadCashouts();
    onCashoutProcessed?.();
  });

  const processCashout = async (
    cashout: CashoutRequest,
    action: 'approve' | 'reject',
    reason?: string
  ) => {
    if (
      !user?.id ||
      !isCurrent() ||
      !rowsCurrent.current?.() ||
      cashout.status !== 'pending' ||
      cashout.canDecide !== true ||
      blockedDecisions.current.has(cashout.id)
    )
      return;
    if (inFlightRef.current.has(cashout.id)) return;
    inFlightRef.current.add(cashout.id);
    setProcessing((prev) => new Set(prev).add(cashout.id));
    setError(null);
    let start: CashoutStart | null = null;
    let checkingOutcome = false;
    try {
      if (action === 'reject' && reason !== 'Request Declined')
        throw new Error('Refresh To Verify This Cashout Decision');
      const prepared = decisions.get(
        `${cashout.id}:${action}`,
        action === 'approve' ? 'cashout_approve' : 'cashout_decline'
      );
      if (!prepared) throw new Error('Wait For This Cashout Request To Be Verified');
      start = captureCashoutStart(prepared);
      checkingOutcome = true;
      const recovery = await recoverCashoutOperation(start);
      checkingOutcome = false;
      assertCashoutStartCurrent(start);
      if (!recovery.found) {
        checkingOutcome = true;
        await runCashoutOperation(start);
        checkingOutcome = false;
      }
      assertCashoutStartCurrent(start);
      void loadCashouts();
      onCashoutProcessed?.();
    } catch (err) {
      if (checkingOutcome && start && isCurrent() && outcomeNeedsReceiptCheck(err))
        receiptChecks.retain(
          `${cashout.id}:${action}`,
          cashout.amount,
          action === 'approve' ? 'Cashout Approval' : 'Cashout Decline',
          start
        );
      if (isCurrent() && (!start || isCashoutStartCurrent(start)))
        setError(safeErrorMessage(err, 'Refresh To Check The Cashout Outcome'));
    } finally {
      inFlightRef.current.delete(cashout.id);
      if (isCurrent()) {
        setProcessing((prev) => {
          const next = new Set(prev);
          next.delete(cashout.id);
          return next;
        });
        if (inFlightRef.current.size === 0 && queuedCashoutReload.current) {
          queuedCashoutReload.current = false;
          void loadCashouts();
        }
      }
    }
  };
  const handleEscalate = async (cashout: CashoutRequest) => {
    if (
      !user?.id ||
      !isCurrent() ||
      !rowsCurrent.current?.() ||
      !cashout.canEscalate ||
      blockedDecisions.current.has(cashout.id) ||
      cashout.isEscalated ||
      inFlightRef.current.has(cashout.id)
    )
      return;
    const current = rowsCurrent.current;
    inFlightRef.current.add(cashout.id);
    decisions.invalidate();
    setProcessing((prev) => new Set(prev).add(cashout.id));
    setError(null);
    let escalated = false;
    try {
      const noticeId = await cashoutService.escalateCashout(cashout, user.id, current);
      if (!current()) return;
      setCashouts((rows) =>
        rows.map((row) =>
          row.id === cashout.id
            ? {
                ...row,
                isEscalated: true,
                canEscalate: false,
                canDecide: false,
                noticeId,
                approvalDestination: 'club_bank',
              }
            : row
        )
      );
      escalated = true;
      onCashoutProcessed?.();
    } catch (err) {
      if (current())
        setError(
          safeErrorMessage(
            err,
            'Could Not Confirm Notice Board Delivery. Refresh Or Retry The Same Request.'
          )
        );
    } finally {
      inFlightRef.current.delete(cashout.id);
      if (isCurrent()) {
        setProcessing((prev) => {
          const next = new Set(prev);
          next.delete(cashout.id);
          return next;
        });
        if (escalated || (queuedCashoutReload.current && inFlightRef.current.size === 0)) {
          queuedCashoutReload.current = false;
          void loadCashouts();
        }
      }
    }
  };

  const handleRescueEscalate = async (cashout: CashoutRequest) => {
    if (
      !user?.id ||
      !isCurrent() ||
      !rowsCurrent.current?.() ||
      cashout.isEscalated ||
      inFlightRef.current.has(cashout.id)
    )
      return;
    const current = rowsCurrent.current;
    inFlightRef.current.add(cashout.id);
    decisions.invalidate();
    setProcessing((prev) => new Set(prev).add(cashout.id));
    setError(null);
    let escalated = false;
    try {
      const res = await escalateCashoutUnionRescue(
        cashout.clubId,
        cashout.id,
        'Overdue cashout escalated to club bank rescue lane'
      );
      if (!current()) return;
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setCashouts((rows) =>
        rows.map((row) =>
          row.id === cashout.id
            ? {
                ...row,
                isEscalated: true,
                canEscalate: false,
                noticeId: res.noticeId,
                approvalDestination: 'club_bank',
              }
            : row
        )
      );
      escalated = true;
      onCashoutProcessed?.();
    } finally {
      inFlightRef.current.delete(cashout.id);
      if (isCurrent()) {
        setProcessing((prev) => {
          const next = new Set(prev);
          next.delete(cashout.id);
          return next;
        });
        if (escalated || (queuedCashoutReload.current && inFlightRef.current.size === 0)) {
          queuedCashoutReload.current = false;
          void loadCashouts();
        }
      }
    }
  };

  const handleApprove = (cashout: CashoutRequest) => processCashout(cashout, 'approve');
  const handleReject = (cashout: CashoutRequest, reason?: string) =>
    processCashout(cashout, 'reject', reason);

  const handleToggleVerification = async (cashout: CashoutRequest) => {
    const isOpen = openVerifications.has(cashout.id);
    if (isOpen) {
      setOpenVerifications((prev) => {
        const next = new Set(prev);
        next.delete(cashout.id);
        return next;
      });
      return;
    }
    setOpenVerifications((prev) => new Set(prev).add(cashout.id));
    if (verificationLoading.has(cashout.id)) return;
    if (
      Object.prototype.hasOwnProperty.call(verificationData, cashout.id) &&
      !uncheckedInfra.has(cashout.id)
    ) {
      return;
    }
    await readVerification(cashout);
  };

  const readVerification = async (cashout: CashoutRequest) => {
    setVerificationLoading((prev) => new Set(prev).add(cashout.id));
    try {
      const [result, flags] = await Promise.all([
        fetchPlayerCashoutVerification(cashout.clubId, cashout.playerId),
        readFreerollSharedInfraFlags(cashout.clubId, [cashout.playerId]),
      ]);
      if (isCurrent()) {
        setVerificationData((prev) => ({ ...prev, [cashout.id]: result }));
        // The check answers for every player it is asked about, so no answer is
        // a check that did not run, and the approver is told so.
        const flag = flags?.[cashout.playerId];
        setUncheckedInfra((prev) => {
          const next = new Set(prev);
          if (flag) next.delete(cashout.id);
          else next.add(cashout.id);
          return next;
        });
        if (flag) {
          setInfraFlags((prev) => ({ ...prev, [`${cashout.clubId}:${cashout.playerId}`]: flag }));
        }
      }
    } finally {
      if (isCurrent()) {
        setVerificationLoading((prev) => {
          const next = new Set(prev);
          next.delete(cashout.id);
          return next;
        });
      }
    }
  };

  if (loading || !rowsScope.current?.()) {
    return (
      <Frame
        eyebrow={eyebrow}
        onClose={deciding ? undefined : onClose}
        title="Pending Cashouts"
        titleId="agent-cashout-title"
        foot="foot"
        className={frameClass}
      >
        <CashoutReceiptChecks checks={receiptChecks} />
        {/* The first-load skeleton: three engraved rows carrying the SAME two
            shimmer animations, at the same durations and the same stagger. */}
        <div className="acp-skeleton" aria-hidden="true">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="acp-skeleton-row" style={{ animationDelay: `${i * 0.1}s` }}>
              <span className="acp-skeleton-face" />
              <span className="acp-skeleton-lines">
                <span className="acp-skeleton-bar" style={{ width: `${50 + ((i * 13) % 30)}%` }} />
                <span className="acp-skeleton-bar acp-skeleton-bar-short" />
              </span>
            </div>
          ))}
        </div>
        {/* The <style> block that used to sit here declared @keyframes
            shimmerSlide and shimmerFade. Every skeleton above asks for
            animationsShimmerSlide / animationsShimmerFade, which live in
            src/styles/animations.css, so these two definitions matched nothing
            and were injected into the document on every render of the loading
            state for nothing. Deleted, not renamed: the real ones already
            exist. */}
        {forensicTarget && (
          <PlayerPromoForensicDrawer
            clubId={forensicTarget.clubId}
            userId={forensicTarget.userId}
            onClose={() => setForensicTarget(null)}
          />
        )}
      </Frame>
    );
  }

  if (error && cashouts.length === 0) {
    return (
      <Frame
        eyebrow={eyebrow}
        onClose={deciding ? undefined : onClose}
        title="Pending Cashouts"
        titleId="agent-cashout-title"
        foot="foot"
        className={frameClass}
      >
        <CashoutReceiptChecks checks={receiptChecks} />
        {/* Words, not glyphs (launch audit D-19): the triangle rendered as an
            emoji on iOS and the arrows were font marks stuck on the glass. */}
        <div className="acp-state">
          <p className={`acp-state-text${painted('sc-copy sc-copy--center')}`}>
            Failed To Load Cashout Requests
          </p>
          {/* Retry is one chrome key on the arena case; on the console the
              wrapper lays nothing out (display: contents). */}
          <div className={arena ? 'acp-keys arena-switch arena-ops-keys' : 'acp-keys'}>
            <button
              type="button"
              className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
              onClick={loadCashouts}
            >
              Retry
            </button>
          </div>
        </div>
        {forensicTarget && (
          <PlayerPromoForensicDrawer
            clubId={forensicTarget.clubId}
            userId={forensicTarget.userId}
            onClose={() => setForensicTarget(null)}
          />
        )}
      </Frame>
    );
  }

  return (
    <Frame
      eyebrow={eyebrow}
      onClose={deciding ? undefined : onClose}
      title="Pending Cashouts"
      titleId="agent-cashout-title"
      pill={String(cashouts.length)}
      foot="foot"
      className={frameClass}
    >
      <CashoutReceiptChecks checks={receiptChecks} />
      <div className={arena ? 'acp-tools arena-switch arena-ops-keys' : 'acp-tools'}>
        <button
          type="button"
          className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
          onClick={loadCashouts}
          title="Refresh"
        >
          Refresh
        </button>
      </div>

      {(error || decisions.error) && (
        <div className={`acp-error${painted('sc-ink--red')}`} role="alert">
          {error || decisions.error}
        </div>
      )}

      {cashouts.length === 0 ? (
        <div className="acp-state">
          <p className={`acp-state-text${painted('sc-copy sc-copy--center')}`}>
            No Pending Cashout Requests
          </p>
        </div>
      ) : (
        <div className="acp-list">
          {cashouts.map((cashout, i) => {
            const gate = promoPayoutGate(cashout);
            return (
              <div
                key={cashout.id}
                className={arena ? 'acp-item arena-ledger-row' : 'acp-item'}
                style={{
                  opacity: visibleItems.has(i) ? 1 : 0,
                  transform: visibleItems.has(i) ? 'translateY(0)' : 'translateY(8px)',
                  transition: 'all 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
                }}
              >
                <div className="acp-row">
                  <span className="acp-face" aria-hidden="true">
                    <img
                      loading="lazy"
                      decoding="async"
                      src={resolveCashoutAvatar(cashout.playerAvatar)}
                      alt=""
                      className="acp-face-img"
                    />
                  </span>
                  <span className="acp-who">
                    <span className={`acp-name${painted('sc-ink--silver')}`}>
                      {cashout.playerName || 'Player'}
                    </span>
                    {/* Relative time is data, so it goes through the house
                      transform: "8h Ago", never "8h ago" (launch audit R-09). */}
                    <span className="acp-time">
                      {titleCase(formatRelativeShort(cashout.createdAt))}
                    </span>
                    {(() => {
                      const createdMs = dueSince(cashout);
                      const ageHours = Number.isFinite(createdMs)
                        ? Math.max(0, (Date.now() - createdMs) / 3_600_000)
                        : 0;
                      const flag = infraFlags[`${cashout.clubId}:${cashout.playerId}`];
                      const showSla = ageHours > 4;
                      const slaCritical = ageHours > 24;
                      const showFlag = flag && flag.riskLevel !== 'none';
                      if (!showSla && !showFlag) return null;
                      return (
                        <span
                          style={{
                            display: 'inline-flex',
                            gap: '6px',
                            flexWrap: 'wrap',
                            marginTop: '3px',
                          }}
                        >
                          {showSla && (
                            <span
                              data-testid={`acp-sla-badge-${cashout.id}`}
                              title={`Pending ${Math.floor(ageHours)} Hours`}
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: '3px',
                                background: slaCritical
                                  ? 'rgba(250, 56, 62, 0.22)'
                                  : 'rgba(69, 173, 255, 0.18)',
                                color: slaCritical ? '#FA383E' : '#74DFFF',
                                border: `1px solid ${slaCritical ? 'rgba(250, 56, 62, 0.5)' : 'rgba(69, 173, 255, 0.5)'}`,
                              }}
                            >
                              {slaCritical ? 'Waiting Over 24 Hours' : 'Waiting Over 4 Hours'}
                            </span>
                          )}
                          {showFlag && (
                            <span
                              data-testid={`acp-infra-flag-${cashout.id}`}
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: '3px',
                                background:
                                  flag.riskLevel === 'high'
                                    ? 'rgba(250, 56, 62, 0.22)'
                                    : 'rgba(69, 173, 255, 0.18)',
                                color: flag.riskLevel === 'high' ? '#FA383E' : '#74DFFF',
                                border: `1px solid ${flag.riskLevel === 'high' ? 'rgba(250, 56, 62, 0.5)' : 'rgba(69, 173, 255, 0.5)'}`,
                              }}
                              title={`Shared Devices: ${flag.sharedDeviceAccounts}, Shared IPs: ${flag.sharedIpAccounts}, Open Abuse Flags: ${flag.openAbuseFlags}`}
                            >
                              Shared Device/IP ({flag.riskLevel === 'high' ? 'High' : 'Watch'})
                            </span>
                          )}
                        </span>
                      );
                    })()}
                  </span>
                  {/* The exact figure that is about to move between two wallets:
                    separators, never an abbreviation. */}
                  <span className="acp-amount">
                    <span className={`acp-amount-value${painted('sc-ink--silver')}`}>
                      {Number.isInteger(cashout.amount)
                        ? cashout.amount.toLocaleString()
                        : cashout.amount.toLocaleString(undefined, TWO_PLACES)}
                    </span>
                    <span className={`acp-amount-label${painted('sc-label sc-ink--blue')}`}>
                      Chips
                    </span>
                  </span>
                </div>

                {gate.state !== 'open' && (
                  <div
                    className="acp-gate"
                    role="note"
                    data-testid={`acp-owner-gate-${cashout.id}`}
                  >
                    <strong>{gate.title}</strong>
                    <span>{gate.payout}</span>
                  </div>
                )}

                {cashout.promoStateSnapshot && (
                  <div
                    className="acp-note"
                    data-testid={`acp-routing-badge-${cashout.id}`}
                    style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}
                  >
                    <strong>
                      {cashout.isPromoOnly || cashout.payoutOpensAt
                        ? 'Promo Funds - 15th Payout'
                        : 'Own Cashable - Agent Immediate'}
                    </strong>
                    <span data-testid={`acp-snapshot-${cashout.id}`}>
                      Cashable:{' '}
                      {formatWalletChips(Number(cashout.promoStateSnapshot.cashable_now ?? 0))} ·
                      Promo Locked:{' '}
                      {formatWalletChips(Number(cashout.promoStateSnapshot.promo_locked ?? 0))} ·
                      Net Deposits:{' '}
                      {formatWalletChips(Number(cashout.promoStateSnapshot.net_deposits ?? 0))} ·
                      Fees: {formatWalletChips(Number(cashout.promoStateSnapshot.fees_paid ?? 0))}/
                      {formatWalletChips(Number(cashout.promoStateSnapshot.fees_required ?? 0))}
                      {Number(
                        cashout.promoStateSnapshot.recent_unrestricted_diamond_spin_wins ?? 0
                      ) > 0 && ' · Includes Purchased Diamond Spin Wins'}
                    </span>
                  </div>
                )}

                {cashout.playerNote && (
                  <div className="acp-note">
                    <strong>Note For Agent</strong>
                    <br />
                    {cashout.playerNote}
                  </div>
                )}

                <div className={arena ? 'acp-keys arena-switch arena-ops-keys' : 'acp-keys'}>
                  <button
                    type="button"
                    className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
                    data-testid={`acp-verify-toggle-${cashout.id}`}
                    onClick={() => void handleToggleVerification(cashout)}
                  >
                    {openVerifications.has(cashout.id) ? 'Hide Breakdown' : 'Verified Breakdown'}
                  </button>
                </div>

                {openVerifications.has(cashout.id) && uncheckedInfra.has(cashout.id) && (
                  <div
                    className="acp-note"
                    role="status"
                    data-testid={`acp-shared-device-unchecked-${cashout.id}`}
                  >
                    <strong>Could Not Check For Shared Devices</strong>
                    <div className={arena ? 'acp-keys arena-switch arena-ops-keys' : 'acp-keys'}>
                      <button
                        type="button"
                        className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
                        disabled={verificationLoading.has(cashout.id)}
                        onClick={() => void readVerification(cashout)}
                      >
                        Try Again
                      </button>
                    </div>
                  </div>
                )}

                {openVerifications.has(cashout.id) && (
                  <div className="acp-verify" data-testid={`acp-verify-strip-${cashout.id}`}>
                    {verificationLoading.has(cashout.id) ? (
                      <span className="acp-verify-status">Loading Verified Breakdown...</span>
                    ) : verificationData[cashout.id] ? (
                      (() => {
                        const v = verificationData[cashout.id]!;
                        return (
                          <>
                            <div className="acp-verify-grid">
                              <span className="acp-verify-cell">
                                <span className="acp-verify-label">Wallet</span>
                                <span className="acp-verify-val">
                                  {formatWalletChips(v.wallet)}
                                </span>
                              </span>
                              <span className="acp-verify-cell">
                                <span className="acp-verify-label">Cashable</span>
                                <span className="acp-verify-val">
                                  {formatWalletChips(v.cashable)}
                                </span>
                              </span>
                              <span className="acp-verify-cell">
                                <span className="acp-verify-label">Not Cashable Yet</span>
                                <span className="acp-verify-val">
                                  {formatWalletChips(sumChips([v.locked, v.profitLocked]))}
                                </span>
                              </span>
                              <span className="acp-verify-cell">
                                <span className="acp-verify-label">4x Fees Paid</span>
                                <span className="acp-verify-val">{Math.round(v.percent)}%</span>
                              </span>
                              <span className="acp-verify-cell">
                                <span className="acp-verify-label">Pending Rakeback</span>
                                <span className="acp-verify-val">
                                  {formatWalletChips(v.pendingRakeback)}
                                </span>
                              </span>
                              {(v.isPromoOnly || cashout.payoutOpensAt || v.payoutOpensAt) && (
                                <span
                                  className="acp-verify-cell"
                                  data-testid={`acp-promo-only-badge-${cashout.id}`}
                                >
                                  <span className="acp-verify-label">
                                    {v.isPromoOnly ? 'Promo-Only' : 'Promo Cashout'}
                                  </span>
                                  <span className="acp-verify-val">
                                    {promoPayoutLabel(cashout.payoutOpensAt ?? v.payoutOpensAt)}
                                  </span>
                                </span>
                              )}
                              {(
                                [
                                  ['Deposited', v.netDeposits],
                                  ['Already Paid', v.cashoutsPaidTotal],
                                  ['Left Of 10x Limit', v.promoCapRemaining],
                                  ['Free Chips Received', v.promoGrantedTotal],
                                ] as const
                              ).map(
                                ([label, chips]) =>
                                  typeof chips === 'number' && (
                                    <span
                                      key={label}
                                      className="acp-verify-cell"
                                      data-testid={`acp-${label.toLowerCase().replace(/ /g, '-')}-${cashout.id}`}
                                    >
                                      <span className="acp-verify-label">{label}</span>
                                      <span className="acp-verify-val">
                                        {formatWalletChips(chips)}
                                      </span>
                                    </span>
                                  )
                              )}
                              {v.cashoutOpensAt && Date.parse(v.cashoutOpensAt) > Date.now() && (
                                <span
                                  className="acp-verify-cell"
                                  data-testid={`acp-opens-${cashout.id}`}
                                >
                                  <span className="acp-verify-label">Cashouts Open</span>
                                  <span className="acp-verify-val">
                                    {new Date(v.cashoutOpensAt).toLocaleDateString()}
                                  </span>
                                </span>
                              )}
                              {typeof v.lifetimeRake === 'number' && v.lifetimeRake >= 0 && (
                                <span
                                  className="acp-verify-cell"
                                  data-testid={`acp-lifetime-rake-${cashout.id}`}
                                >
                                  <span className="acp-verify-label">Lifetime Rake</span>
                                  <span className="acp-verify-val">
                                    {formatWalletChips(v.lifetimeRake)}
                                  </span>
                                </span>
                              )}
                              {v.clusterMatched && (
                                <span
                                  className="acp-verify-cell"
                                  data-testid={`acp-cluster-flag-${cashout.id}`}
                                >
                                  <span className="acp-verify-label">Cluster Review</span>
                                  <span className="acp-verify-val">Owner Review Required</span>
                                </span>
                              )}
                              {v.integrityHeld > 0 && (
                                <span className="acp-verify-cell">
                                  <span className="acp-verify-label">Review Hold</span>
                                  <span className="acp-verify-val">
                                    {formatWalletChips(v.integrityHeld)}
                                  </span>
                                </span>
                              )}
                            </div>
                            <div
                              className={
                                arena ? 'acp-keys arena-switch arena-ops-keys' : 'acp-keys'
                              }
                            >
                              <button
                                type="button"
                                className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
                                data-testid={`acp-forensic-btn-${cashout.id}`}
                                onClick={() =>
                                  setForensicTarget({
                                    clubId: cashout.clubId,
                                    userId: cashout.playerId,
                                  })
                                }
                              >
                                Forensic View
                              </button>
                            </div>
                          </>
                        );
                      })()
                    ) : (
                      <span className="acp-verify-status">Verified Breakdown Unavailable</span>
                    )}
                  </div>
                )}

                {cashout.canDecide && !blockedDecisions.current.has(cashout.id) && (
                  <div
                    className={
                      arena
                        ? `acp-actions arena-switch arena-ops-keys${gate.state === 'waiting' ? '' : ' arena-ops-primary'}`
                        : 'acp-actions'
                    }
                  >
                    {gate.state !== 'waiting' && (
                      <button
                        type="button"
                        className={arena ? 'acp-key' : 'acp-word acp-word-white'}
                        onClick={() => handleApprove(cashout)}
                        disabled={
                          processing.has(cashout.id) ||
                          !decisions.get(`${cashout.id}:approve`, 'cashout_approve')
                        }
                      >
                        {processing.has(cashout.id) ? 'Approving...' : 'Approve Cashout'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={arena ? 'acp-key acp-key--decline' : 'acp-word acp-word-red'}
                      onClick={() => handleReject(cashout, 'Request Declined')}
                      disabled={
                        processing.has(cashout.id) ||
                        !decisions.get(`${cashout.id}:reject`, 'cashout_decline')
                      }
                    >
                      {processing.has(cashout.id) ? 'Working...' : 'Reject'}
                    </button>
                  </div>
                )}
                {cashout.canEscalate &&
                  !cashout.isEscalated &&
                  !blockedDecisions.current.has(cashout.id) && (
                    <div className={arena ? 'acp-keys arena-switch arena-ops-keys' : 'acp-keys'}>
                      <button
                        type="button"
                        className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
                        disabled={processing.has(cashout.id)}
                        onClick={() => handleEscalate(cashout)}
                      >
                        {processing.has(cashout.id) ? 'Sending...' : 'Send To Notice Board'}
                      </button>
                    </div>
                  )}
                {!cashout.isEscalated &&
                  !blockedDecisions.current.has(cashout.id) &&
                  Number.isFinite(dueSince(cashout)) &&
                  Date.now() - dueSince(cashout) > 12 * 3_600_000 && (
                    <div className={arena ? 'acp-keys arena-switch arena-ops-keys' : 'acp-keys'}>
                      <button
                        type="button"
                        className={arena ? 'acp-key' : 'acp-word acp-word-blue'}
                        data-testid={`acp-rescue-escalate-${cashout.id}`}
                        disabled={processing.has(cashout.id)}
                        onClick={() => void handleRescueEscalate(cashout)}
                      >
                        {processing.has(cashout.id)
                          ? 'Escalating...'
                          : 'Union/Admin Rescue Escalate'}
                      </button>
                    </div>
                  )}
                <div className={`acp-escrow${painted('sc-copy')}`}>
                  {cashout.isEscalated
                    ? 'Sent To Notice Board. Only The Owner, CO-Owner Or Admin Can Decide This Request. Approval Transfers The Held Chips To The Club Bank.'
                    : gate.state === 'owner'
                      ? 'Only The Club Owner, CO-Owner Or Admin Can Decide This Promo Cashout. The Chips Stay Held Until They Do.'
                      : gate.state === 'waiting'
                        ? 'You Can Approve This Promo Cashout When Its Payout Opens. The Chips Stay Held Until Then. Rejection Returns Them To The Player.'
                        : 'Approval Transfers The Verified Hold Into Your Agent Wallet. Rejection Returns The Verified Hold To The Player.'}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {forensicTarget && (
        <PlayerPromoForensicDrawer
          clubId={forensicTarget.clubId}
          userId={forensicTarget.userId}
          onClose={() => setForensicTarget(null)}
        />
      )}
    </Frame>
  );
}
