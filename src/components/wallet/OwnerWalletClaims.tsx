import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import {
  CLAIM_SOURCE_LABELS,
  findOpenOwnerClaim,
  isOpenOwnerClaim,
  ownerClaimPendingNote,
  summarizeOpenOwnerClaims,
  type OpenOwnerClaimSummary,
  type OwnerClaimWalletSource,
} from '../../services/ownerWalletClaim';
import { exactChipFigure } from '../../utils/cashierAmount';
import { platformFrozenMessage } from '../../utils/platformFrozen';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { CLAIM_DESTINATION_LABELS, type ClaimDestination } from './claimReturnWallets';
import styles from './OwnerWalletClaims.module.css';

const RELEASE_FALLBACK_ERROR = 'The Release Could Not Be Verified. Refresh To Check The Claim.';

function releaseFailureMessage(err: unknown, serverRefusal?: string | null): string {
  const frozen = platformFrozenMessage(err);
  if (frozen) return frozen;
  const code = (err as { code?: string } | null)?.code;
  const rawMessage =
    typeof (err as { message?: unknown } | null)?.message === 'string'
      ? (err as { message: string }).message
      : '';
  if (code === '28000' || /\bSESSION_REVOKED\b/i.test(rawMessage)) {
    return 'Your Session Has Signed Out. Sign In Again To Release This Claim.';
  }
  if (code === 'P0428' || /\bSECOND_FACTOR_REQUIRED\b/i.test(rawMessage)) {
    return 'Confirm Your Authenticator Code To Release This Claim.';
  }
  if (typeof serverRefusal === 'string' && serverRefusal.trim()) {
    return safeErrorMessage(serverRefusal.trim(), RELEASE_FALLBACK_ERROR);
  }
  return RELEASE_FALLBACK_ERROR;
}

function isPositiveClaimAmount(
  text: string | undefined,
  value: string | number | null | undefined
): boolean {
  const raw = text ?? value;
  if (raw === undefined || raw === null) return false;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric > 0;
}

/** Long exact figures print smaller so a readout never breaks a number in two. */
function figureLength(text: string): 'long' | 'longest' | undefined {
  if (text.length > 10) return 'longest';
  if (text.length > 7) return 'long';
  return undefined;
}

const sourceLabels: Record<OwnerClaimWalletSource, string> = {
  ...CLAIM_SOURCE_LABELS,
  club_bank: 'Club Bank',
  club_promo_wallet: 'Club Promo Wallet',
};
const destinationLabels: Record<ClaimDestination | 'union_bank' | 'union_promo_wallet', string> = {
  ...CLAIM_DESTINATION_LABELS,
  union_bank: 'Union Bank',
  union_promo_wallet: 'Union Promo Wallet',
};
const statusLabels: Record<string, string> = {
  queued: 'Queued',
  partially_collected: 'Partially Collected',
  collected: 'Collected',
  cancelled: 'Released',
  pending_review: 'Pending Review',
};
interface Claim extends OpenOwnerClaimSummary {
  holder_name?: string;
  destination: ClaimDestination | 'union_bank' | 'union_promo_wallet';
  cancelled_amount?: string | number;
  cancelled_amount_text?: string;
  last_error?: string | null;
  pending_reason?: string | null;
  promo_restricted_amount?: number | string | null;
  promo_locks_released?: number | string | null;
  earlier_open_claims?: number | string | null;
  earlier_open_outstanding?: number | string | null;
}

export default function OwnerWalletClaims({
  clubId = null,
  unionId,
  memberName,
  actionClassName,
  autoExpandKey = 0,
  selectedClubId = null,
  selectedHolderId = null,
  selectedSource = null,
  onOpenClaimsChange,
}: {
  clubId?: string | null;
  unionId?: string;
  memberName: (id: string) => string | undefined;
  actionClassName: string;
  autoExpandKey?: number;
  selectedClubId?: string | null;
  selectedHolderId?: string | null;
  selectedSource?: OwnerClaimWalletSource | null;
  onOpenClaimsChange?: (claims: OpenOwnerClaimSummary[]) => void;
}) {
  const [expanded, setExpanded] = useState(autoExpandKey > 0);
  const [rows, setRows] = useState<Claim[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [cancelling, setCancelling] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const scopeKey = `${clubId ?? ''}:${unionId ?? ''}`;
  const scopeRef = useRef(scopeKey);
  const loadSeqRef = useRef(0);
  const prevAutoExpandKeyRef = useRef(autoExpandKey);
  const onOpenClaimsChangeRef = useRef(onOpenClaimsChange);
  onOpenClaimsChangeRef.current = onOpenClaimsChange;
  const lastAutoExpandedClaimRef = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      loadSeqRef.current += 1;
      onOpenClaimsChangeRef.current?.([]);
    };
  }, []);
  useEffect(() => {
    if (scopeRef.current !== scopeKey) {
      scopeRef.current = scopeKey;
      loadSeqRef.current += 1;
      setRows(null);
      setError('');
      setCancelling('');
      onOpenClaimsChangeRef.current?.([]);
    }
  }, [scopeKey]);
  useEffect(() => {
    if (autoExpandKey > 0 && autoExpandKey !== prevAutoExpandKeyRef.current) {
      setExpanded(true);
      setRevision((value) => value + 1);
    }
    prevAutoExpandKeyRef.current = autoExpandKey;
  }, [autoExpandKey]);
  useEffect(() => {
    if (!clubId && !unionId) {
      loadSeqRef.current += 1;
      setRows(null);
      setError('');
      onOpenClaimsChangeRef.current?.([]);
      return;
    }
    let live = true;
    const seq = ++loadSeqRef.current;
    const activeScope = scopeKey;
    setError('');
    void (async () => {
      try {
        const { data, error: problem } = await supabase.rpc('fn_owner_wallet_claims', {
          p_club_id: clubId,
          ...(unionId ? { p_union_id: unionId } : {}),
        });
        if (problem || !Array.isArray(data))
          throw problem ?? new Error('Could Not Read Wallet Claims');
        if (
          live &&
          mounted.current &&
          seq === loadSeqRef.current &&
          scopeRef.current === activeScope
        ) {
          const loaded = data as Claim[];
          setRows(loaded);
          onOpenClaimsChangeRef.current?.(loaded.filter(isOpenOwnerClaim));
        }
      } catch (err) {
        reportError(err, 'OwnerWalletClaims.load');
        if (
          live &&
          mounted.current &&
          seq === loadSeqRef.current &&
          scopeRef.current === activeScope
        )
          setError('Could Not Read Wallet Claims. Refresh To Try Again.');
      }
    })();
    return () => {
      live = false;
    };
  }, [clubId, unionId, scopeKey, revision]);

  const openClaims = useMemo(() => (rows ?? []).filter(isOpenOwnerClaim), [rows]);
  const openSummary = useMemo(() => summarizeOpenOwnerClaims(openClaims), [openClaims]);
  const activeForSelected = useMemo(
    () =>
      findOpenOwnerClaim(openClaims, {
        clubId: selectedClubId ?? clubId,
        holderId: selectedHolderId,
        source: selectedSource,
      }),
    [openClaims, selectedClubId, clubId, selectedHolderId, selectedSource]
  );

  useEffect(() => {
    if (activeForSelected) {
      if (lastAutoExpandedClaimRef.current !== activeForSelected.op_id) {
        lastAutoExpandedClaimRef.current = activeForSelected.op_id;
        setExpanded(true);
      }
    } else {
      lastAutoExpandedClaimRef.current = null;
    }
  }, [activeForSelected]);

  async function release(claim: Claim) {
    if (inFlight.current) return;
    const activeScope = scopeRef.current;
    inFlight.current = true;
    setCancelling(claim.op_id);
    setError('');
    let serverRefusal: string | null = null;
    try {
      const { data, error: problem } = await supabase.rpc('fn_cancel_owner_wallet_claim', {
        p_op_id: claim.op_id,
      });
      if (!problem && data && data.success === false && typeof data.error === 'string') {
        serverRefusal = data.error;
      }
      if (problem || !data?.success)
        throw problem ?? new Error(serverRefusal || 'The Release Could Not Be Verified');
      if (mounted.current && scopeRef.current === activeScope) setRevision((value) => value + 1);
    } catch (err) {
      reportError(err, 'OwnerWalletClaims.release');
      if (mounted.current && scopeRef.current === activeScope)
        setError(releaseFailureMessage(err, serverRefusal));
    } finally {
      inFlight.current = false;
      if (mounted.current && scopeRef.current === activeScope) setCancelling('');
    }
  }
  const toggleCount =
    openSummary.count > 0
      ? `(${openSummary.count} Active · ${openSummary.totalOutstandingText} Remaining)`
      : '';
  return (
    <section aria-label="Owner Wallet Claims" className={styles.claims}>
      <div className={styles.head}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span className={styles.toggleText}>
            <span className={styles.title}>Pending And Recent Claims</span>
            {toggleCount && (
              <>
                {' '}
                <span className={styles.count}>{toggleCount}</span>
              </>
            )}
          </span>
        </button>
        {expanded && (
          <button
            type="button"
            className={`${actionClassName} ${styles.refresh}`}
            disabled={Boolean(cancelling)}
            onClick={() => setRevision((value) => value + 1)}
          >
            Refresh Claims
          </button>
        )}
      </div>
      {expanded && (
        <>
          {error && (
            <p role="alert" className={styles.state}>
              {error}
            </p>
          )}
          {!error && rows === null && (
            <p role="status" className={styles.state}>
              Reading Claims...
            </p>
          )}
          {rows?.length === 0 && <p className={styles.state}>No Claims Recorded.</p>}
          {rows && rows.length > 0 && (
            <ul className={styles.list}>
              {rows.map((claim) => {
                const hasOutstanding = isPositiveClaimAmount(
                  claim.outstanding_amount_text,
                  claim.outstanding_amount
                );
                const hasCancelled = isPositiveClaimAmount(
                  claim.cancelled_amount_text,
                  claim.cancelled_amount
                );
                const hasPromoLocksReleased = isPositiveClaimAmount(
                  undefined,
                  claim.promo_locks_released
                );
                const pendingNote =
                  hasOutstanding || claim.last_error ? ownerClaimPendingNote(claim) : '';
                const isSelectedActive = activeForSelected?.op_id === claim.op_id;
                const holderName =
                  claim.holder_name || memberName(claim.holder_id) || 'Club Member';
                const requested = exactChipFigure(
                  claim.requested_amount_text ?? claim.requested_amount
                );
                const collected = exactChipFigure(
                  claim.collected_amount_text ?? claim.collected_amount
                );
                const outstanding = exactChipFigure(
                  claim.outstanding_amount_text ?? claim.outstanding_amount
                );
                const hasNotes = hasPromoLocksReleased || Boolean(pendingNote) || hasCancelled;
                return (
                  <li
                    key={claim.op_id}
                    className={styles.row}
                    data-active-for-selected={isSelectedActive ? 'true' : undefined}
                    data-quiet={!hasNotes && !hasOutstanding ? 'true' : undefined}
                  >
                    <div className={styles.who}>
                      <strong className={styles.name} title={holderName}>
                        {holderName}
                      </strong>
                      <span className={styles.status} data-status={claim.status}>
                        {statusLabels[claim.status] ?? claim.status}
                      </span>
                    </div>
                    <div className={styles.meta}>
                      {isSelectedActive && (
                        <span className={styles.activeTag}>Active Claim On Selected Wallet</span>
                      )}
                      <span>
                        {sourceLabels[claim.source] ?? claim.source} To{' '}
                        {destinationLabels[claim.destination] ?? claim.destination}
                      </span>
                      <time className={styles.time} dateTime={claim.opened_at}>
                        {new Date(claim.opened_at).toLocaleString()}
                      </time>
                    </div>
                    <div
                      className={styles.figures}
                      role="group"
                      aria-label={`Requested ${requested} · Collected ${collected} · Outstanding ${outstanding}`}
                    >
                      <span className={styles.figure}>
                        <span className={styles.figureLabel}>Requested</span>
                        <strong
                          className={styles.figureValue}
                          data-length={figureLength(requested)}
                        >
                          {requested}
                        </strong>
                      </span>
                      <span className={styles.figure}>
                        <span className={styles.figureLabel}>Collected</span>
                        <strong
                          className={styles.figureValue}
                          data-length={figureLength(collected)}
                        >
                          {collected}
                        </strong>
                      </span>
                      <span
                        className={styles.figure}
                        data-tone={hasOutstanding ? 'live' : undefined}
                      >
                        <span className={styles.figureLabel}>Outstanding</span>
                        <strong
                          className={styles.figureValue}
                          data-length={figureLength(outstanding)}
                        >
                          {outstanding}
                        </strong>
                      </span>
                    </div>
                    {hasNotes && (
                      <div className={styles.notes}>
                        {hasPromoLocksReleased && (
                          <div>
                            Promo Locks Released {exactChipFigure(claim.promo_locks_released!)}
                          </div>
                        )}
                        {pendingNote && <div>{pendingNote}</div>}
                        {hasCancelled && (
                          <div>
                            Released{' '}
                            {exactChipFigure(
                              claim.cancelled_amount_text ?? claim.cancelled_amount!
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {hasOutstanding && (
                      <button
                        className={`${actionClassName} ${styles.release}`}
                        type="button"
                        disabled={Boolean(cancelling)}
                        onClick={() => void release(claim)}
                      >
                        {cancelling === claim.op_id
                          ? 'Releasing...'
                          : `Release Remaining ${outstanding}`}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
