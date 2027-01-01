/**
 * The messages the $1 VIP nudges and abandoned-checkout recovery send
 * (World Hub src/lib/promoCampaigns/vipSignupNudge.mjs).
 */
export const VIP_OFFER_WELCOME_KINDS = Object.freeze([
  'vip_signup_20m',
  'vip_signup_48h',
  'vip_checkout_abandoned',
] as const);

export type VipOfferWelcomeKind = (typeof VIP_OFFER_WELCOME_KINDS)[number];
export type VipOfferEntry = 'vip_nudge_message' | 'vip_nudge_48h_message' | 'vip_checkout_recovery';

export type VipOfferDockMessage = {
  is_deleted?: boolean | null;
  media_metadata?: { welcome_kind?: string } | null;
  metadata?: { welcome_kind?: string } | null;
} | null;

const WELCOME_KIND_SET = new Set<string>(VIP_OFFER_WELCOME_KINDS);

function readWelcomeKind(message?: VipOfferDockMessage): string | undefined {
  return message?.media_metadata?.welcome_kind ?? message?.metadata?.welcome_kind;
}

export function isVipOfferMessage(message?: VipOfferDockMessage): boolean {
  const kind = readWelcomeKind(message);
  return !message?.is_deleted && typeof kind === 'string' && WELCOME_KIND_SET.has(kind);
}

export function vipOfferEntryForMessage(message?: VipOfferDockMessage): VipOfferEntry {
  const kind = readWelcomeKind(message);
  if (kind === 'vip_signup_48h') return 'vip_nudge_48h_message';
  if (kind === 'vip_checkout_abandoned') return 'vip_checkout_recovery';
  return 'vip_nudge_message';
}

export function vipOfferHref(message?: VipOfferDockMessage): string {
  const entry = vipOfferEntryForMessage(message);
  return `https://smarter.poker/hub/vip-membership/monthly?entry=${entry}&next=%2Fhub%2Fclub-arena`;
}
