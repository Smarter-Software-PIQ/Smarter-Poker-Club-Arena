/**
 * Tracking for the Sign Up For VIP row (Dan, 2026-12-17: tracking on both
 * rows, tied to completed $1 signups).
 *
 * Two records per event, neither ever awaited and neither able to throw:
 *   - `capture` (PostHog), like every other Club Arena navigation event;
 *   - the World Hub's first-party store funnel, POST /api/store/analytics-events,
 *     under the SAME tab session id the World Hub store uses
 *     (sessionStorage 'smarter-marketplace-analytics-session'). The purchase
 *     page opens in this tab, so its checkout_started and checkout_complete
 *     land in that session too, and a tap is tied to the signup it led to.
 */

import { capture } from './analytics';
import { getFreshAccessToken } from './authToken';
import type { VipMenuOfferState, VipSignupEntry, VipSignupVariant } from './vipMenuOffer';

/** The World Hub store's tab-session key (src/lib/store/storeAnalytics there). */
export const STORE_ANALYTICS_SESSION_KEY = 'smarter-marketplace-analytics-session';

export type VipSignupRowEvent = 'viewed' | 'tapped';

export interface VipSignupRowEventProps {
  entry: VipSignupEntry;
  state: VipMenuOfferState;
  /** The wording test arm; intro is the only state that has one. */
  variant: VipSignupVariant | null;
  native: boolean;
}

function newId(): string | null {
  try {
    return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : null;
  } catch {
    return null;
  }
}

/** The World Hub store's tab session id, created the same way it creates it. */
export function storeAnalyticsSessionId(): string | null {
  try {
    const held = sessionStorage.getItem(STORE_ANALYTICS_SESSION_KEY);
    if (held) return held;
    const created = newId();
    if (created) sessionStorage.setItem(STORE_ANALYTICS_SESSION_KEY, created);
    return created;
  } catch {
    return null;
  }
}

/** The World Hub's own mark (src/lib/store/vipOfferSeen.js there), so the two apps send one between them. */
export const VIP_OFFER_SEEN_KEY = 'sp-vip-offer-seen';

/**
 * This signed-in player had the $1 first month on screen. The row receipts below
 * carry a browser session and no player, so they cannot be joined to who paid.
 * The server takes the player from the token, keeps one a day (Chicago) and
 * stores nothing else about them. Signed out: no token, nothing sent.
 */
async function recordVipOfferSeen(): Promise<void> {
  try {
    const token = await getFreshAccessToken();
    const eventId = newId();
    if (!token || !eventId || typeof fetch !== 'function') return;
    const subject = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub;
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Chicago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const mark = `${subject}:${day}`;
    if (localStorage.getItem(VIP_OFFER_SEEN_KEY) === mark) return;
    const response = await fetch('/api/store/analytics-events', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        eventId,
        sessionId: eventId,
        eventName: 'store_vip_offer_seen',
        route: 'vip',
      }),
    });
    if (response.ok) localStorage.setItem(VIP_OFFER_SEEN_KEY, mark);
  } catch {
    /* analytics never breaks the menu */
  }
}

/** Record a row view or tap. Never awaited, never throws, never blocks a tap. */
export function trackVipSignupRow(kind: VipSignupRowEvent, props: VipSignupRowEventProps): void {
  try {
    capture(`vip_signup_row_${kind}`, {
      surface: props.entry,
      state: props.state,
      variant: props.variant,
      native: props.native,
    });
  } catch {
    /* analytics never breaks the menu */
  }
  // The native app has no World Hub session to join.
  if (props.native) return;
  if (kind === 'viewed' && props.state === 'intro') void recordVipOfferSeen();
  try {
    const eventId = newId();
    const sessionId = storeAnalyticsSessionId();
    if (!eventId || !sessionId || typeof fetch !== 'function') return;
    void fetch('/api/store/analytics-events', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId,
        sessionId,
        eventName: `store_vip_signup_row_${kind}`,
        route: 'vip',
        properties: {
          entry: props.entry,
          state: props.state,
          variant: props.variant ?? 'none',
          native: props.native,
        },
      }),
    }).catch(() => undefined);
  } catch {
    /* analytics never breaks the menu */
  }
}
