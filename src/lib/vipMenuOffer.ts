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
 * verify, regular ($20), update_card (a renewal failed and VIP is off) or
 * term_ending (a free or prepaid term ends within a week).
 *
 * THERE IS NO $10 PRICE (Dan, 2026-12-25: "THERE IS NO $10 VIP PRICE"). A
 * `comeback` state at $10 was added on 2026-11-27 without his order and is
 * removed here and in the World Hub. VIP is the $1 first month, then $20 a
 * month; an answer that names any other state or price is read as unknown. The two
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
import { hubSignInUrl } from './signIn';

/** The World Hub's cross-tab VIP channel (its AvatarContext listens on it too). */
export const VIP_SYNC_CHANNEL = 'smarter_poker_vip_sync';

export const VIP_MENU_OFFER_STATES = [
  'member',
  'intro',
  'verify',
  'regular',
  'update_card',
  'term_ending',
  'unknown',
] as const;
export type VipMenuOfferState = (typeof VIP_MENU_OFFER_STATES)[number];

export const VIP_MENU_AFTER_TERM_STATES = ['intro', 'regular', 'unknown'] as const;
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
  if (state === 'regular') return VIP_MENU_PRICE_CENTS.regular;
  if (state === 'term_ending') {
    if (afterTermState === 'intro') return VIP_MENU_PRICE_CENTS.intro;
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
 * The states that keep the row on the menu while the account has VIP access
 * (Dan, 2026-12-17: "make sure if they have never signed up for the $1 vip it
 * is never hidden"). VIP access is not a VIP signup: a member on a free phone
 * month who never took the $1 is answered `intro` or `verify`, and a paid term
 * that Card checkout would refuse, in its last week, is `term_ending`. Every
 * other state is hidden from a member.
 */
export const VIP_SIGNUP_SHOWN_TO_A_MEMBER: readonly VipMenuOfferState[] = Object.freeze([
  'intro',
  'verify',
  'term_ending',
]);

/**
 * Whether the row is drawn. `offer` null means the server has not answered;
 * `localVip` is this device's live VIP state (null while it does not know).
 * The server answer decides first; the live flag only hides a state that is
 * not offered to members, so a payment that just landed hides `regular`
 * before the cached answer is re-read.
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
  if (VIP_SIGNUP_SHOWN_TO_A_MEMBER.includes(offer.state)) return true;
  // The server could not say, so only a profile read that said "no" may show it.
  if (offer.state === 'unknown') return localVip === false;
  return localVip !== true;
}

/**
 * Whether this account can still take the $1 first month (Dan, 2026-12-25, on
 * the Promotions page: "THE $1 VIP IF THEY DON'T ALREADY HAVE IT. AND ONCE THEY
 * USE IT ONCE, IT SHOULD NEVER REAPPEAR"). The server alone knows whether the
 * $1 was ever used: it answers `intro` (or `verify`, the same $1 behind an
 * unverified email, or `term_ending` into `intro`) only for an account that
 * never took it, and `regular` forever after. An unread answer
 * is not an open offer.
 */
export function vipDollarOfferOpen(offer: VipMenuOffer | null | undefined): boolean {
  if (!offer) return false;
  if (offer.state === 'intro' || offer.state === 'verify') return true;
  return offer.state === 'term_ending' && offer.afterTermState === 'intro';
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
  /** chrome for every offer, alert (red) for a failed renewal. No gold anywhere. */
  tone: 'chrome' | 'alert';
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
  if (native) return { label, line: VIP_SIGNUP_ROW_UNKNOWN_LINE, pill: null, tone: 'chrome' };

  switch (offer.state) {
    case 'intro':
      return variant === 'b'
        ? {
            label,
            line: 'Get 25 Chips And 500 Diamonds With VIP',
            pill: `Just ${vipUsd(1)}`,
            tone: 'chrome',
          }
        : {
            label,
            line: 'Includes 25 Chips And 500 Diamonds',
            pill: `${vipUsd(1)} First Month`,
            tone: 'chrome',
          };
    case 'verify':
      // The free phone month no longer exists: VIP is the $1 first month only
      // (Dan, 2026-12-17). `verify` means the email is not verified yet.
      return {
        label,
        line: 'Verify Your Email To Unlock It',
        pill: `${vipUsd(1)} First Month`,
        tone: 'chrome',
      };
    case 'regular':
      return {
        label,
        line: '25 Promo Chips And 500 Diamonds Every Month',
        pill: `${vipUsd(20)}/Month`,
        tone: 'chrome',
      };
    case 'term_ending': {
      const end = offer.termEndsAt ? vipTermEndLabel(offer.termEndsAt) : '';
      return {
        label,
        line: keepVipLine(offer.afterTermState, end),
        pill: keepVipPill(offer.afterTermState),
        tone: 'chrome',
      };
    }
    default:
      return { label, line: VIP_SIGNUP_ROW_UNKNOWN_LINE, pill: null, tone: 'chrome' };
  }
}

/* ── WHERE A TAP GOES (World Hub pages, on smarter.poker) ───────────────── */

/** Club Arena has one row, in the menu. The lobby's middle strip is retired (owner, 2026-10-22). */
export type VipSignupEntry = 'ca_menu';

/** Shared sessionStorage key holding the active VIP funnel entry channel across World Hub and Club Arena. */
export const VIP_ENTRY_STORAGE_KEY = 'sp-vip-entry';

/** Known VIP signup and recovery funnel entry tokens (shared across World Hub and Club Arena). */
export const VIP_SIGNUP_ENTRIES = Object.freeze([
  'wh_menu',
  'ca_menu',
  'ca_lobby_week',
  'vip_nudge_message',
  'vip_nudge_push',
  'vip_nudge_email',
  'vip_nudge_48h_message',
  'vip_nudge_48h_push',
  'vip_nudge_48h_email',
  'vip_checkout_recovery',
  'club_arena_storefront',
] as const);

export type VipFunnelEntry = (typeof VIP_SIGNUP_ENTRIES)[number];

/** Sanitize a stored or query-string VIP funnel entry token; returns null when missing or malformed. */
export function readVipSignupEntry(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(trimmed) ? trimmed : null;
}

/**
 * The page a tap opens. No tap starts a checkout: the membership page shows
 * the renewal terms ($20 a month with 25 promo chips, 500 diamonds and VIP)
 * before the player pays (Dan, 2026-12-17). `verify` opens the same plan page,
 * which asks for the email; the row never links a phone verification.
 */
export function vipSignupRowHref(state: VipMenuOfferState, entry: VipSignupEntry): string {
  switch (state) {
    case 'update_card':
      return `/hub/vip-membership/manage?entry=${entry}`;
    default:
      return `/hub/vip-membership/monthly?entry=${entry}`;
  }
}

/**
 * A signed-out visitor signs in first (through the one sign-in seam,
 * src/lib/signIn.ts) and lands on the same page an account
 * would have opened (the World Hub sign-in, which returns to `redirect`).
 */
export function vipSignupVisitorHref(state: VipMenuOfferState, entry: VipSignupEntry): string {
  void state;
  return hubSignInUrl(`/hub/vip-membership/monthly?entry=${entry}`);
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
