/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  VipSignupPlate: the Sign Up For VIP row (menu, and the lobby once approved)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-12-17: the top setting of the Poker Arena menu is "Sign Up For
 * VIP", offering the $1 first month with 25 Chips and 500 Diamonds; then the
 * whole follow-up list (a failed renewal, a term about to end, the comeback
 * price, the wording test, tracking, one design with the World Hub row).
 *
 * This component draws; it decides nothing about money. What it says comes
 * from the server's `menuOffer` (src/lib/vipMenuOffer.ts) and whether it is
 * drawn at all from vipSignupRowVisible. A tap opens a World Hub page; the
 * intro page starts the $1 Card checkout itself after confirming the offer.
 */

import { useEffect, useRef } from 'react';
import styles from './VipSignupPlate.module.css';
import {
  vipSignupRowCopy,
  vipSignupRowHref,
  vipSignupRowVisible,
  vipSignupVariant,
  vipSignupVisitorHref,
  vipSignupVisitorKey,
  type VipMenuOffer,
  type VipSignupEntry,
} from '../../lib/vipMenuOffer';
import { trackVipSignupRow } from '../../lib/vipSignupRowTracking';

export interface VipSignupPlateProps {
  offer: VipMenuOffer | null;
  /** This device's live answer: true VIP, false not VIP, null not known yet. */
  localVip: boolean | null;
  /** The signed-in account; it decides the wording test arm. */
  variantKey: string | null;
  /** Signed out: the tap goes through the World Hub sign-in first. */
  visitor?: boolean;
  entry: VipSignupEntry;
  native: boolean;
  /** Asked before leaving the page (unsaved work); false keeps the player here. */
  mayLeave?: () => boolean;
  /** The native app opens its own membership tab instead of the web pages. */
  onNativeOpen?: () => void;
  /** Called after a web tap, before the page changes (the menu closes itself). */
  onTapped?: () => void;
  dataMenuTop?: string;
}

/** Where verification hands the player back: this Club Arena page. */
function verifyReturnPath(): string | null {
  if (typeof window === 'undefined') return null;
  return window.location.pathname.startsWith('/hub/club-arena/')
    ? `${window.location.pathname}${window.location.search}`
    : null;
}

export function VipSignupPlate({
  offer,
  localVip,
  variantKey,
  visitor = false,
  entry,
  native,
  mayLeave,
  onNativeOpen,
  onTapped,
  dataMenuTop,
}: VipSignupPlateProps) {
  const visible = vipSignupRowVisible({ offer, localVip });
  const state = offer?.state ?? 'unknown';
  const variant =
    state === 'intro' && !native
      ? vipSignupVariant(visitor ? vipSignupVisitorKey() : variantKey)
      : null;
  const viewedRef = useRef<string | null>(null);

  // One view per mount and state: the menu mounts the plate each time it opens.
  useEffect(() => {
    if (!visible) return;
    const key = `${state}|${variant ?? ''}`;
    if (viewedRef.current === key) return;
    viewedRef.current = key;
    trackVipSignupRow('viewed', { entry, state, variant, native });
  }, [visible, state, variant, entry, native]);

  if (!visible || !offer) return null;
  const copy = vipSignupRowCopy(offer, { variant: variant ?? 'a', native });

  const open = () => {
    trackVipSignupRow('tapped', { entry, state, variant, native });
    if (native) {
      onNativeOpen?.();
      return;
    }
    if (mayLeave && !mayLeave()) return;
    onTapped?.();
    window.location.assign(
      visitor
        ? vipSignupVisitorHref(state, entry)
        : vipSignupRowHref(state, entry, verifyReturnPath())
    );
  };

  return (
    <button
      type="button"
      className={copy.tone === 'alert' ? `${styles.plate} ${styles.alert}` : styles.plate}
      data-menu-top={dataMenuTop}
      data-vip-signup-state={state}
      data-vip-signup-variant={variant ?? undefined}
      onClick={open}
      aria-label={[copy.label, copy.line, copy.pill].filter(Boolean).join('. ')}
    >
      <span className={styles.crown} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
          <path d="M3 8.2l4.4 3.5L12 4.6l4.6 7.1L21 8.2l-1.7 9.3H4.7L3 8.2zm2 11h14v1.6H5v-1.6z" />
        </svg>
      </span>
      <span className={styles.copy}>
        <span className={styles.label}>{copy.label}</span>
        <span className={styles.line}>{copy.line}</span>
        {copy.pill ? (
          <span className={styles.pill} aria-hidden="true">
            {copy.pill}
          </span>
        ) : null}
      </span>
      <span className={styles.arrow} aria-hidden="true">
        ›
      </span>
    </button>
  );
}
