/**
 * Promotion artwork (Dan, 2026-12-22): "EACH PROMO SHOULD HAVE ITS OWN SPECIAL
 * LOOK AND FEEL ... CREATE ALL NEW CUSTOM PROMOTION ONLY IMAGES". Every promo
 * card draws a banner and an icon from this one library, never from the
 * tournament or cash game art. Files live in public/assets/promotions and are
 * versioned in the name, so a new painting is a new file, never an overwrite.
 */
import { mediaUrl } from '../utils/mediaBase';

export const PROMO_BANNERS = [
  'first-deposit',
  'daily-bonus',
  'refer-a-friend',
  'welcome-back',
  'morning-free-buy',
  'midway-free-buy',
  'afternoon-free-buy',
  'prime-time-free-buy',
  'midnight-free-buy',
  'free-buy-tickets',
  'weekly-rakeback',
  'bad-beat-jackpot',
  'header',
  'fallback',
] as const;
export type PromoBanner = (typeof PROMO_BANNERS)[number];

/** Paintings for the page's own doors. Not in PROMO_BANNERS: the server names
 *  the banners an operator may pick for a promo, and these are not among them. */
export type PromoDoorBanner =
  | 'club-trivia'
  | 'daily-challenges'
  | 'bankroll-challenge'
  | 'achievements'
  | 'leaderboards'
  | 'micro-tasks';

export const PROMO_ICONS = [
  'first-deposit',
  'daily-bonus',
  'refer-a-friend',
  'claim-reward',
  'free-buy-ticket',
  'welcome-back',
  'rakeback',
  'bad-beat-jackpot',
] as const;
export type PromoIcon = (typeof PROMO_ICONS)[number];

export const PROMO_EMBLEMS = ['active', 'upcoming', 'all'] as const;
export type PromoEmblem = (typeof PROMO_EMBLEMS)[number];

const VERSION = 'v1';
const file = (name: string) => mediaUrl(`assets/promotions/${name}-${VERSION}.webp`);

export const promoBannerUrl = (key: PromoBanner | PromoDoorBanner) =>
  file(key === 'header' ? 'promo-header-hero' : `promo-banner-${key}`);
/** The Promotions page's own mast: the header painting recut as a wide strip. */
export const promoMastUrl = () => file('promo-mast');
export const promoIconUrl = (key: PromoIcon) =>
  key === 'refer-a-friend' ? mediaUrl('images/welcome-friend.webp') : file(`promo-icon-${key}`);
export const promoEmblemUrl = (key: PromoEmblem) => file(`promo-emblem-${key}`);

/** A picture that will not load shows the club's own art, never a broken image. */
export function showFallbackArt(event: { currentTarget: HTMLImageElement }) {
  const img = event.currentTarget;
  if (img.dataset.fallback === 'true') return;
  img.dataset.fallback = 'true';
  img.removeAttribute('srcset');
  img.src = promoBannerUrl('fallback');
}

/** A Free Buy wears the banner of its time of day; any other free event the ticket fan. */
export function freeBuyBanner(name: string | null | undefined): PromoBanner {
  const words = (name ?? '').toLowerCase();
  if (/morning|sunrise|breakfast/.test(words)) return 'morning-free-buy';
  if (/afternoon/.test(words)) return 'afternoon-free-buy';
  if (/midday|midway|noon|lunch/.test(words)) return 'midway-free-buy';
  if (/prime ?time|evening/.test(words)) return 'prime-time-free-buy';
  if (/midnight|late ?night/.test(words)) return 'midnight-free-buy';
  return 'free-buy-tickets';
}
