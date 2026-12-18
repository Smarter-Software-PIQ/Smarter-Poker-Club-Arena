/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE SIGN UP FOR VIP ROW: one server decision, one rule, one set of words
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-12-17: "the top setting under both the world hub page, and the
 * poker arena page in the hamburger menu's should be 'sign up for vip'". Then
 * "THEY SHOULD BOTH SAY $1", then the whole follow-up list built.
 *
 * WHAT THE ROW SAYS IS DECIDED ON THE SERVER. GET /api/store/vip-membership-status
 * returns `menuOffer` (World Hub resolveVipMenuOffer): member, intro ($1),
 * verify, comeback ($10), regular ($20), update_card (a renewal failed and VIP
 * is off) or term_ending (a free or prepaid term ends within a week). The two
 * menus used to decide this each on their own, from different reads, and
 * drifted (see docs/changelog/2026-12-17-vip-signup-row-states-and-hardening.md).
 * This file only reads the decision; it never makes a money call.
 *
 * Small on purpose: the menu imports it on first paint. The storefront module
 * that fetches the answer is loaded on demand by useVipMenuOffer.
 *
 * Every rule and word here is the World Hub's too (VipSignupMenuRow.jsx and
 * vipMenuOffer.mjs there), from the shared contract. A change to one is a
 * change to both.
 */

import { vipUsd } from './arenaDisplay/vipUsd';

export const VIP_MENU_OFFER_STATES = [
  'member',
  'intro',
  'verify',
  'comeback',
  'regular',
  'update_card',
  'term_ending',
  'unknown',
] as const;
export type VipMenuOfferState = (typeof VIP_MENU_OFFER_STATES)[number];

export const VIP_MENU_AFTER_TERM_STATES = ['intro', 'comeback', 'regular', 'unknown'] as const;
export type VipMenuAfterTermState = (typeof VIP_MENU_AFTER_TERM_STATES)[number];

export interface VipMenuOffer {
  state: VipMenuOfferState;
  firstPeriodCents: number | null;
  regularCents: number;
  termEndsAt: string | null;
  afterTermState: VipMenuAfterTermState | null;
}

/** Whole US dollars, matching the World Hub offer terms. */
export const VIP_MENU_PRICE_CENTS = Object.freeze({
  intro: 100,
  comeback: 1000,
  regular: 2000,
});

export const UNKNOWN_VIP_MENU_OFFER: VipMenuOffer = Object.freeze({
  state: 'unknown',
  firstPeriodCents: null,
  regularCents: VIP_MENU_PRICE_CENTS.regular,
  termEndsAt: null,
  afterTermState: null,
}) as VipMenuOffer;

const STATE_SET = new Set<string>(VIP_MENU_OFFER_STATES);
const AFTER_TERM_SET = new Set<string>(VIP_MENU_AFTER_TERM_STATES);

/** The first-period price the words for a state promise, or null when they promise none. */
function promisedCents(
  state: VipMenuOfferState,
  afterTermState: VipMenuAfterTermState | null
): number | null {
  if (state === 'intro') return VIP_MENU_PRICE_CENTS.intro;
  if (state === 'comeback') return VIP_MENU_PRICE_CENTS.comeback;
  if (state === 'regular') return VIP_MENU_PRICE_CENTS.regular;
  if (state === 'term_ending') {
    if (afterTermState === 'intro') return VIP_MENU_PRICE_CENTS.intro;
    if (afterTermState === 'comeback') return VIP_MENU_PRICE_CENTS.comeback;
    if (afterTermState === 'regular') return VIP_MENU_PRICE_CENTS.regular;
  }
  return null;
}

/**
 * Read the server's `menuOffer`. Anything that is not exactly the contract,
 * including a price that differs from the one the words promise, is unknown:
 * a wrong price is worse than no price.
 */
export function parseVipMenuOffer(raw: unknown): VipMenuOffer {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return UNKNOWN_VIP_MENU_OFFER;
  const offer = raw as Record<string, unknown>;
  if (offer.version !== 1) return UNKNOWN_VIP_MENU_OFFER;
  if (typeof offer.state !== 'string' || !STATE_SET.has(offer.state)) {
    return UNKNOWN_VIP_MENU_OFFER;
  }
  if (offer.regularCents !== VIP_MENU_PRICE_CENTS.regular) return UNKNOWN_VIP_MENU_OFFER;
  const state = offer.state as VipMenuOfferState;
  const firstPeriodCents =
    typeof offer.firstPeriodCents === 'number' && Number.isFinite(offer.firstPeriodCents)
      ? offer.firstPeriodCents
      : null;

  let termEndsAt: string | null = null;
  let afterTermState: VipMenuAfterTermState | null = null;
  if (state === 'term_ending') {
    if (typeof offer.termEndsAt !== 'string' || !Number.isFinite(Date.parse(offer.termEndsAt))) {
      return UNKNOWN_VIP_MENU_OFFER;
    }
    if (typeof offer.afterTermState !== 'string' || !AFTER_TERM_SET.has(offer.afterTermState)) {
      return UNKNOWN_VIP_MENU_OFFER;
    }
    termEndsAt = offer.termEndsAt;
    afterTermState = offer.afterTermState as VipMenuAfterTermState;
  }

  const promised = promisedCents(state, afterTermState);
  if (promised !== null && firstPeriodCents !== promised) return UNKNOWN_VIP_MENU_OFFER;

  return {
    state,
    firstPeriodCents,
    regularCents: VIP_MENU_PRICE_CENTS.regular,
    termEndsAt,
    afterTermState,
  };
}

/**
 * Whether the row is drawn. `offer` null means the server has not answered;
 * `localVip` null means this device does not know yet whether the account is
 * VIP. A member is never shown a sign-up plate, not even for a frame.
 */
export function vipSignupRowVisible({
  offer,
  localVip,
}: {
  offer: VipMenuOffer | null;
  localVip: boolean | null;
}): boolean {
  if (!offer) return false;
  if (offer.state === 'member') return false;
  // A free or prepaid term ending this week: the account is VIP right now.
  if (offer.state === 'term_ending') return true;
  // VIP on this device (a payment that just landed) wins over a cached answer.
  return localVip === false;
}

/* ── THE WORDING TEST (intro only) ──────────────────────────────────────── */

export type VipSignupVariant = 'a' | 'b';

/** FNV-1a 32-bit over UTF-8, identical to the World Hub's. */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The same account sees the same words on every device, in both apps. */
export function vipSignupVariant(key: string | null | undefined): VipSignupVariant {
  if (!key) return 'a';
  return fnv1a32(`vip-signup-copy-v1:${key}`) % 2 === 0 ? 'a' : 'b';
}

/* ── THE WORDS ──────────────────────────────────────────────────────────── */

export const VIP_SIGNUP_ROW_LABEL = 'Sign Up For VIP';
export const VIP_UPDATE_CARD_ROW_LABEL = 'Update Your Card';
export const VIP_TERM_ENDING_ROW_LABEL = 'Keep Your VIP';
export const VIP_SIGNUP_ROW_UNKNOWN_LINE = 'Unlimited Play And Every VIP Perk';

export interface VipSignupRowCopy {
  label: string;
  line: string;
  /** The lit price under the line; null when the row names no price. */
  pill: string | null;
  /** gold for an offer, alert for a failed renewal. */
  tone: 'gold' | 'alert';
}

/** "Dec 24", in the platform's own time zone. */
export function vipTermEndLabel(termEndsAt: string): string {
  return new Date(termEndsAt).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'America/Chicago',
  });
}

function keepVipLine(afterTermState: VipMenuAfterTermState | null, end: string): string {
  return afterTermState === 'intro'
    ? `Your VIP Ends ${end}. Keep It With 25 Chips And 500 Diamonds`
    : `Your VIP Ends ${end}. Keep It Going`;
}

/** The price after the term, on the pill; none when it is not known. */
function keepVipPill(afterTermState: VipMenuAfterTermState | null): string | null {
  if (afterTermState === 'intro') return `${vipUsd(1)} First Month`;
  if (afterTermState === 'comeback') return `${vipUsd(10)} First Month`;
  if (afterTermState === 'regular') return `${vipUsd(20)}/Month`;
  return null;
}

/**
 * The row's words for a server answer. Inside the native app the store sets
 * the price, so no price is named anywhere and there is no pill.
 */
export function vipSignupRowCopy(
  offer: VipMenuOffer,
  { variant, native }: { variant: VipSignupVariant; native: boolean }
): VipSignupRowCopy {
  const label =
    offer.state === 'update_card'
      ? VIP_UPDATE_CARD_ROW_LABEL
      : offer.state === 'term_ending'
        ? VIP_TERM_ENDING_ROW_LABEL
        : VIP_SIGNUP_ROW_LABEL;

  if (offer.state === 'update_card') {
    return {
      label,
      line: 'Renewal Failed. Update Your Card To Turn VIP Back On.',
      pill: native ? null : 'Action Needed',
      tone: 'alert',
    };
  }
  if (native) return { label, line: VIP_SIGNUP_ROW_UNKNOWN_LINE, pill: null, tone: 'gold' };

  switch (offer.state) {
    case 'intro':
      return variant === 'b'
        ? {
            label,
            line: 'Get 25 Chips And 500 Diamonds With VIP',
            pill: `Just ${vipUsd(1)}`,
            tone: 'gold',
          }
        : {
            label,
            line: 'Includes 25 Chips And 500 Diamonds',
            pill: `${vipUsd(1)} First Month`,
            tone: 'gold',
          };
    case 'verify':
      return {
        label,
        line: 'Verify Your Phone For 1 Free Month Of VIP',
        pill: 'Free Month',
        tone: 'gold',
      };
    case 'comeback':
      return {
        label,
        line: `Come Back For ${vipUsd(10)}, Then ${vipUsd(20)}/Month`,
        pill: `${vipUsd(10)} First Month`,
        tone: 'gold',
      };
    case 'regular':
      return {
        label,
        line: '20 Promo Chips And 500 Diamonds Every Month',
        pill: `${vipUsd(20)}/Month`,
        tone: 'gold',
      };
    case 'term_ending': {
      const end = offer.termEndsAt ? vipTermEndLabel(offer.termEndsAt) : '';
      return {
        label,
        line: keepVipLine(offer.afterTermState, end),
        pill: keepVipPill(offer.afterTermState),
        tone: 'gold',
      };
    }
    default:
      return { label, line: VIP_SIGNUP_ROW_UNKNOWN_LINE, pill: null, tone: 'gold' };
  }
}

/* ── WHERE A TAP GOES (World Hub pages, on smarter.poker) ───────────────── */

/** Club Arena has one row, in the menu. The lobby's middle strip is retired (owner, 2026-10-22). */
export type VipSignupEntry = 'ca_menu';

/**
 * The page a tap opens. The intro page starts the $1 Card checkout itself,
 * once, after it has confirmed the offer for this account; nothing here starts
 * a checkout. `verifyReturnPath` is where verification hands the player back.
 */
export function vipSignupRowHref(
  state: VipMenuOfferState,
  entry: VipSignupEntry,
  verifyReturnPath: string | null = null
): string {
  switch (state) {
    case 'intro':
      return `/hub/vip-membership/monthly?start=checkout&entry=${entry}`;
    case 'verify':
      return verifyReturnPath
        ? `/hub/verify-phone?next=${encodeURIComponent(verifyReturnPath)}`
        : '/hub/verify-phone';
    case 'update_card':
      return `/hub/vip-membership/manage?entry=${entry}`;
    default:
      return `/hub/vip-membership/monthly?entry=${entry}`;
  }
}

/**
 * A signed-out visitor signs in first and lands on the same page an account
 * would have opened (the World Hub sign-in, which returns to `redirect`).
 */
export function vipSignupVisitorHref(state: VipMenuOfferState, entry: VipSignupEntry): string {
  const destination =
    state === 'intro'
      ? `/hub/vip-membership/monthly?start=checkout&entry=${entry}`
      : `/hub/vip-membership/monthly?entry=${entry}`;
  return `/auth/login?redirect=${encodeURIComponent(destination)}`;
}

/** The visitor's wording-test key, kept on this device (contract section 4). */
export const VIP_VISITOR_ID_KEY = 'sp-vip-visitor-id';

export function vipSignupVisitorKey(): string | null {
  try {
    const held = localStorage.getItem(VIP_VISITOR_ID_KEY);
    if (held) return held;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : null;
    if (created) localStorage.setItem(VIP_VISITOR_ID_KEY, created);
    return created;
  } catch {
    return null;
  }
}
