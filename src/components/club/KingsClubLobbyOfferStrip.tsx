/**
 * Machined In-Lobby KINGS CLUB Pending Ad-Offer Unlock Strip.
 *
 * Queries World Hub `/api/email/verify-code` once for signed-in KINGS CLUB
 * members and renders a compact, zero-radius unlock bar ONLY when the player
 * has a pending KINGS CLUB ad offer (`chips25` | `ticket35`) waiting on phone,
 * 6-digit email code, Poker Alias, or club join. Lets players unlock their
 * chips or 35-chip tournament ticket right inside the Club Arena lobby.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import styles from './KingsClubLobbyOfferStrip.module.css';

export const KINGS_CLUB_UUID = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
export const KINGS_CLUB_NUMBER = 25450;
const DISMISS_KEY = 'ca_kc_lobby_offer_strip_dismissed';
const DENIAL_DISMISS_PREFIX = 'sp_kc_dup_denied_dismissed_v1';
const DUPLICATE_DENIAL_REASONS = new Set(['duplicate_device', 'duplicate_identity']);

function denialDismissStorageKey(userId?: string | null): string {
  return userId ? `${DENIAL_DISMISS_PREFIX}:${userId}` : DENIAL_DISMISS_PREFIX;
}

function isDuplicateDenial(
  offer?: { status?: string; holdReason?: string | null; reason?: string | null } | null
): boolean {
  if (!offer) return false;
  const st = String(offer.status || '').toLowerCase();
  const reason = String(offer.holdReason || offer.reason || '').toLowerCase();
  return st === 'declined' && DUPLICATE_DENIAL_REASONS.has(reason);
}

function isIssuedAdOffer(adOffer?: { success?: boolean; status?: string } | null): boolean {
  if (!adOffer) return false;
  const st = String(adOffer.status || '').toLowerCase();
  return adOffer.success === true && (st === 'auto_issued' || st === 'already_issued');
}

/** World Hub `/api/*` routes are same-origin on smarter.poker (not on static CDN `ca-static.*`). */
function isWorldHubApiAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const host = String(window.location?.hostname || '').toLowerCase();
  return !host.startsWith('ca-static.');
}

interface OfferStatusResponse {
  ok: boolean;
  emailMasked?: string;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  needsAlias?: boolean;
  needsClubJoin?: boolean;
  autoUnlocked?: boolean;
  deniedDuplicateAccount?: boolean;
  playUrl?: string;
  adOffer?: {
    offerType?: 'chips25' | 'ticket35';
    status?: string;
    reason?: string | null;
  } | null;
  offer?: {
    offerType: 'chips25' | 'ticket35';
    status: string;
    amount: number;
    holdReason?: string | null;
    emailBounceReason?: string | null;
    cooldownRemainingSec?: number;
  } | null;
  nextTournament35?: {
    id: string;
    name: string;
    startLabel?: string;
    path?: string;
    url?: string;
  } | null;
}

interface UnlockedPayload {
  ok: boolean;
  playUrl?: string;
  adOffer?: {
    success?: boolean;
    offerType?: 'chips25' | 'ticket35';
    status?: string;
    reason?: string | null;
  };
  nextTournament35?: {
    name?: string;
    startLabel?: string;
    path?: string;
  } | null;
}

interface KingsClubLobbyOfferStripProps {
  clubId?: string | null;
  clubNumber?: number | string | null;
  userId?: string | null;
}

export default function KingsClubLobbyOfferStrip({
  clubId,
  clubNumber,
  userId,
}: KingsClubLobbyOfferStripProps) {
  const isKingsClub =
    String(clubId || '').toLowerCase() === KINGS_CLUB_UUID ||
    Number(clubNumber || 0) === KINGS_CLUB_NUMBER;

  const [dismissed, setDismissed] = useState(false);
  const [statusData, setStatusData] = useState<OfferStatusResponse | null>(null);
  const [emailCode, setEmailCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [editingEmail, setEditingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [okMsg, setOkMsg] = useState('');
  const [unlocked, setUnlocked] = useState<UnlockedPayload | null>(null);
  const [deniedModal, setDeniedModal] = useState<{ offerType: string; reason: string } | null>(
    null
  );

  useEffect(() => {
    try {
      if (sessionStorage.getItem(DISMISS_KEY) === '1') setDismissed(true);
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const getBearerToken = useCallback(async (): Promise<string> => {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) return '';
      return data?.session?.access_token || '';
    } catch {
      return '';
    }
  }, []);

  useEffect(() => {
    if (!isKingsClub || !userId || typeof fetch !== 'function' || !isWorldHubApiAvailable()) {
      return undefined;
    }
    let cancelled = false;
    (async () => {
      const token = await getBearerToken();
      if (!token || cancelled) return;
      try {
        const res = await fetch('/api/email/verify-code', {
          method: 'GET',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json().catch(() => null)) as OfferStatusResponse | null;
        if (!json?.ok || !json.offer || cancelled) return;
        if (json.deniedDuplicateAccount || isDuplicateDenial(json.offer)) {
          const storageKey = denialDismissStorageKey(userId);
          let alreadyDismissed = false;
          try {
            alreadyDismissed = localStorage.getItem(storageKey) === '1';
          } catch {
            /* storage unavailable */
          }
          if (!alreadyDismissed) {
            setStatusData(json);
            setDeniedModal({
              offerType: json.offer.offerType || 'chips25',
              reason: json.offer.holdReason || 'duplicate_device',
            });
          }
          return;
        }
        if (dismissed) return;
        if (json.autoUnlocked && json.adOffer?.status === 'auto_issued') {
          setStatusData(json);
          setUnlocked({
            ok: true,
            playUrl: json.playUrl,
            adOffer: json.adOffer,
            nextTournament35: json.nextTournament35,
          });
          setOkMsg(
            json.adOffer.offerType === 'ticket35'
              ? 'Unlocked! Your 35 Free Tournament Ticket Is In Your KINGS CLUB Cashier.'
              : 'Unlocked! Your 25 Free Bankroll Builder Chips Are In Your KINGS CLUB Wallet.'
          );
          masterBus.emit('BALANCE_UPDATED', { source: 'kings_club_ad_offer', userId });
          return;
        }
        if (
          json.offer.status === 'pending' &&
          (!json.phoneVerified || !json.emailVerified || json.needsAlias || json.needsClubJoin)
        ) {
          setStatusData(json);
          if ((json.offer.cooldownRemainingSec || 0) > 0) {
            setCooldown(Number(json.offer.cooldownRemainingSec));
          }
        }
      } catch {
        /* non-blocking lobby check */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isKingsClub, userId, dismissed, getBearerToken]);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* ignore */
    }
  }, []);

  const handleVerifyCode = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (busy) return;
      const digits = emailCode.replace(/\D/g, '');
      if (digits.length !== 6) {
        setErrMsg('Enter The 6-Digit Code From Your Email.');
        return;
      }
      setBusy(true);
      setErrMsg('');
      setOkMsg('');
      try {
        const token = await getBearerToken();
        if (!token) throw new Error('Sign In Required');
        const res = await fetch('/api/email/verify-code', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: 'verify_code', code: digits }),
        });
        const data = (await res.json().catch(() => ({}))) as UnlockedPayload & { error?: string };
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'Could Not Verify Code');
        }
        if (isDuplicateDenial(data.adOffer)) {
          setDeniedModal({
            offerType: data.adOffer?.offerType || statusData?.offer?.offerType || 'chips25',
            reason: data.adOffer?.reason || 'duplicate_device',
          });
          return;
        }
        if (isIssuedAdOffer(data.adOffer)) {
          setUnlocked(data);
          setOkMsg(
            data.adOffer?.offerType === 'ticket35'
              ? 'Unlocked! Your 35 Free Tournament Ticket Is In Your KINGS CLUB Cashier.'
              : 'Unlocked! Your 25 Free Bankroll Builder Chips Are In Your KINGS CLUB Wallet.'
          );
          masterBus.emit('BALANCE_UPDATED', { source: 'kings_club_ad_offer', userId });
        } else {
          setStatusData((prev) => (prev ? { ...prev, emailVerified: true } : prev));
          setOkMsg('Email Verified! Finish Any Remaining Step Above To Release Your Reward.');
        }
      } catch (err: unknown) {
        setErrMsg(err instanceof Error ? err.message : 'Could Not Verify Code');
      } finally {
        setBusy(false);
      }
    },
    [busy, emailCode, getBearerToken, userId]
  );

  const handleResend = useCallback(
    async (withNewEmail: boolean) => {
      if (busy || (cooldown > 0 && !withNewEmail)) return;
      setBusy(true);
      setErrMsg('');
      setOkMsg('');
      try {
        const token = await getBearerToken();
        if (!token) throw new Error('Sign In Required');
        const payload: { action: string; newEmail?: string } = { action: 'resend' };
        if (withNewEmail && newEmail.trim()) payload.newEmail = newEmail.trim();
        const res = await fetch('/api/email/verify-code', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          retryAfter?: number;
          cooldownSec?: number;
          emailMasked?: string;
        };
        if (!res.ok || !data.ok) {
          if (data.retryAfter) setCooldown(Number(data.retryAfter));
          throw new Error(data.error || 'Could Not Send Code');
        }
        setStatusData((prev) =>
          prev
            ? {
                ...prev,
                emailMasked: data.emailMasked || prev.emailMasked,
                offer: prev.offer ? { ...prev.offer, emailBounceReason: null } : prev.offer,
              }
            : prev
        );
        setCooldown(Number(data.cooldownSec || 60));
        setEditingEmail(false);
        setNewEmail('');
        setOkMsg(`Fresh 6-Digit Code Sent To ${data.emailMasked || 'Your Email'}.`);
      } catch (err: unknown) {
        setErrMsg(err instanceof Error ? err.message : 'Could Not Send Code');
      } finally {
        setBusy(false);
      }
    },
    [busy, cooldown, newEmail, getBearerToken]
  );

  const handleDismissDenial = useCallback(() => {
    setDeniedModal(null);
    setDismissed(true);
    try {
      localStorage.setItem(denialDismissStorageKey(userId), '1');
    } catch {
      /* ignore */
    }
  }, [userId]);

  if (deniedModal) {
    return (
      <div
        className={styles.modalBackdrop}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ca-kc-dup-denied-title"
        data-testid="ca-kc-dup-denied-popup"
      >
        <div className={styles.modalCard}>
          <h2 id="ca-kc-dup-denied-title" className={styles.modalTitle}>
            Not Eligible For Free Chips
          </h2>
          <p className={styles.modalBody}>
            You Already Have Another Account On This Device And Are Not Eligible For Free Chips.
          </p>
          <p className={styles.modalSub}>
            A Copy Of This Notice Has Also Been Sent To Your Club Messenger Thread With Dan
            (KingFish).
          </p>
          <button type="button" onClick={handleDismissDenial} className={styles.modalBtn}>
            OK, Got It
          </button>
        </div>
      </div>
    );
  }

  if (!isKingsClub || !userId || dismissed || !statusData?.offer) return null;

  const isTicket = statusData.offer.offerType === 'ticket35';
  const rewardTitle = isTicket ? '35 Free Tournament Ticket' : '25 Free Bankroll Builder Chips';

  if (unlocked) {
    const cashierHref =
      unlocked.playUrl ||
      (isTicket
        ? `/hub/club-arena/clubs/${KINGS_CLUB_UUID}/cashier?tab=tickets`
        : '/hub/club-arena/');
    return (
      <section
        className={`${styles.strip} ${styles.stripEmerald}`}
        role="status"
        aria-live="polite"
        data-testid="ca-kc-lobby-offer-unlocked"
      >
        <div className={styles.row}>
          <div className={styles.lead}>
            <span className={`${styles.tag} ${styles.tagEmerald}`}>{okMsg}</span>
          </div>
          <div className={styles.lead}>
            {isTicket ? (
              <a href={cashierHref} className={`${styles.primaryBtn} ${styles.primaryBtnEmerald}`}>
                {unlocked.nextTournament35?.name
                  ? 'Redeem & Open Next 35 Tournament'
                  : 'Redeem In Cashier Tickets'}
              </a>
            ) : (
              <button
                type="button"
                onClick={() => {
                  masterBus.emit('BALANCE_UPDATED', { source: 'kings_club_ad_offer', userId });
                  handleDismiss();
                }}
                className={`${styles.primaryBtn} ${styles.primaryBtnEmerald}`}
              >
                Play Tables Now
              </button>
            )}
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Close Offer Strip"
              className={styles.dismissBtn}
            >
              ×
            </button>
          </div>
        </div>
        {isTicket && (
          <ol className={styles.stepsList}>
            <li>Tap Redeem In Cashier Tickets.</li>
            <li>Register For The Nightly 35K Tournament.</li>
          </ol>
        )}
      </section>
    );
  }

  return (
    <section
      className={`${styles.strip} ${isTicket ? '' : styles.stripEmerald}`}
      role="region"
      aria-label="Unlock KINGS CLUB Offer"
      data-testid="ca-kc-lobby-offer-strip"
    >
      <div className={styles.row}>
        <div className={styles.lead}>
          <span className={`${styles.tag} ${isTicket ? '' : styles.tagEmerald}`}>
            {`Reserved In KINGS CLUB: ${rewardTitle}`}
          </span>
          <span className={styles.sub}>
            {!statusData.phoneVerified
              ? 'Verify Your Phone & Email To Auto-Drop Your Reward.'
              : !statusData.emailVerified
                ? `Enter The 6-Digit Code Sent To ${statusData.emailMasked || 'Your Email'} To Unlock Now.`
                : statusData.needsAlias
                  ? 'Pick Your Poker Alias To Release Your Verified Reward.'
                  : 'Complete Club Join To Release Your Verified Reward.'}
          </span>
        </div>
        <div className={styles.lead}>
          {!statusData.phoneVerified && (
            <a
              href="/hub/verify-phone"
              className={`${styles.primaryBtn} ${isTicket ? '' : styles.primaryBtnEmerald}`}
            >
              Verify Phone Now
            </a>
          )}
          {statusData.phoneVerified && statusData.emailVerified && statusData.needsAlias && (
            <a
              href="/hub/profile-edit"
              className={`${styles.primaryBtn} ${isTicket ? '' : styles.primaryBtnEmerald}`}
            >
              Pick Poker Alias
            </a>
          )}
          {statusData.phoneVerified &&
            statusData.emailVerified &&
            !statusData.needsAlias &&
            statusData.needsClubJoin && (
              <Link
                to={`/invite/${KINGS_CLUB_UUID}?i=ZG9YGMZ`}
                className={`${styles.primaryBtn} ${isTicket ? '' : styles.primaryBtnEmerald}`}
              >
                Join KINGS CLUB
              </Link>
            )}
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss Offer Strip"
            className={styles.dismissBtn}
          >
            ×
          </button>
        </div>
      </div>

      {statusData.phoneVerified && !statusData.emailVerified && (
        <div className={styles.actions}>
          <form onSubmit={handleVerifyCode} className={styles.form}>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={emailCode}
              onChange={(e) => {
                setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                setErrMsg('');
              }}
              placeholder="6-Digit Code"
              aria-label="6-Digit Email Code"
              className={styles.input}
            />
            <button
              type="submit"
              disabled={busy || emailCode.length !== 6}
              className={`${styles.primaryBtn} ${isTicket ? '' : styles.primaryBtnEmerald}`}
            >
              {busy ? 'Checking...' : 'Unlock Now'}
            </button>
          </form>
          <button
            type="button"
            disabled={busy || cooldown > 0}
            onClick={() => handleResend(false)}
            className={styles.secondaryBtn}
          >
            {cooldown > 0 ? `Resend In ${cooldown}s` : 'Send New Code'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditingEmail((v) => !v);
              setErrMsg('');
            }}
            className={styles.linkBtn}
          >
            {editingEmail ? 'Cancel' : 'Fix Email Typo'}
          </button>
        </div>
      )}

      {editingEmail && statusData.phoneVerified && !statusData.emailVerified && (
        <div className={styles.actions}>
          <input
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="Enter Correct Email Address"
            aria-label="Corrected Email Address"
            className={`${styles.input} ${styles.emailInput}`}
          />
          <button
            type="button"
            disabled={busy || !newEmail.trim()}
            onClick={() => handleResend(true)}
            className={styles.primaryBtn}
          >
            Update Email &amp; Send Code
          </button>
        </div>
      )}

      {statusData.offer.emailBounceReason && (
        <div className={styles.errorMsg}>
          We Could Not Deliver To Your Current Email Address. Tap Fix Email Typo Above To Unlock
          Your Reward.
        </div>
      )}
      {errMsg && <div className={styles.errorMsg}>{errMsg}</div>}
      {okMsg && <div className={styles.okMsg}>{okMsg}</div>}
    </section>
  );
}
