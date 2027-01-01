/**
 * THE VIP CARD AT THE END OF THE FREE WEEK, IN THE LOBBY: what it says, and when it may open.
 *
 * The World Hub shows the same offer. POST /api/store/vip-week-offer there decides which showing is
 * due and at what price, and records it (public.fn_vip_week_offer_show) before it answers, so a player
 * who saw it in one app is not shown it in the other. Nothing here decides or remembers any of that.
 *
 * Every word is the World Hub's (src/lib/store/vipWeekOffer.mjs there). Both repositories hold the
 * same fixture, tests/fixtures/vip-week-offer-words.json here, and each checks its words against it:
 * a change to one is a change to both.
 */
import { vipUsd } from './arenaDisplay/vipUsd';
import {
  TIME_BANK_SECONDS_PER_USE,
  VIP_MONTHLY_ALLOWANCE_BY_FEATURE,
  VIP_MONTHLY_TIME_BANKS,
} from '../constants/vipMonthlyAllowances';

export type VipWeekMoment = 'day_5' | 'day_6' | 'day_7' | 'ended' | 'day_14' | 'month_ended';
export type VipWeekPrice = 'intro' | 'verify' | 'regular';
export interface VipWeekOffer {
  moment: VipWeekMoment;
  price: VipWeekPrice;
  endsAt: string;
  /** What the player used in the week; null when they used none of it, and at the end of a free month. */
  recap: { rabbitHunts: number; timeBanks: number; throwables: number } | null;
}

const MOMENTS: readonly string[] = ['day_5', 'day_6', 'day_7', 'ended', 'day_14', 'month_ended'];
/** Said when asking. The server keeps a showing this app could not draw: a tab from before it shows nothing. */
export const VIP_WEEK_OFFER_SHOWS = ['month_ended'] as const;
const PRICES: readonly string[] = ['intro', 'verify', 'regular'];
const whole = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** The server's answer, or null when it is not one this app can show whole. */
export function parseVipWeekOffer(ok: boolean, body: unknown): VipWeekOffer | null {
  const answer = body as { success?: unknown; offer?: Record<string, unknown> | null } | null;
  const offer = ok && answer?.success === true ? answer.offer : null;
  if (!offer || !MOMENTS.includes(String(offer.moment)) || !PRICES.includes(String(offer.price)))
    return null;
  if (typeof offer.endsAt !== 'string' || !Number.isFinite(Date.parse(offer.endsAt))) return null;
  const used = (offer.recap ?? {}) as Record<string, unknown>;
  const recap = {
    rabbitHunts: whole(used.rabbitHunts),
    timeBanks: whole(used.timeBanks),
    throwables: whole(used.throwables),
  };
  return {
    moment: offer.moment as VipWeekMoment,
    price: offer.price as VipWeekPrice,
    endsAt: offer.endsAt,
    recap: Object.values(recap).some((n) => n > 0) ? recap : null,
  };
}

/** In the player's own time zone, to the minute: that is when it ends. */
function endText(endsAt: string, timeZone?: string): string {
  const at = new Date(endsAt);
  const day = at.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone,
  });
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });
  return `${day}, At ${time}`;
}

export interface VipWeekOfferCopy {
  title: string;
  line: string;
  price: string;
  then: string;
  verify: string | null;
  cta: string;
  terms: string | null;
  recapTitle: string;
  rows: ReadonlyArray<readonly [string, string]>;
}

export function vipWeekOfferCopy(
  offer: VipWeekOffer,
  { now = Date.now(), timeZone }: { now?: number; timeZone?: string } = {}
): VipWeekOfferCopy {
  const when = endText(offer.endsAt, timeZone);
  const left = Math.max(1, Math.ceil((Date.parse(offer.endsAt) - now) / 86_400_000));
  const running = ['day_5', 'day_6', 'day_7'].includes(offer.moment);
  const intro = offer.price === 'intro';
  const terms = [
    // Joining early does not add the days that are left to the paid month.
    running && 'Your Paid Month Starts The Day You Join.',
    intro &&
      `Next Month Your Card Is Charged ${vipUsd(20)}. Every ${vipUsd(20)} Charge Includes 25 Promo Chips, 500 Diamonds And 1 Month Of VIP. Cancel Anytime After The First 10 Days Of Activation.`,
    intro && '25 Promo Chips Once Per Account With Your Paid VIP Signup.',
    intro &&
      `One ${vipUsd(1)} Signup Per Account And Payment Method. If Your Payment Method Was Used Before, We Refund The ${vipUsd(1)} And Cancel The New Subscription.`,
  ].filter(Boolean);
  let title = left === 1 ? 'Last Day Of Your VIP Week' : `${left} Days Left Of Your VIP Week`;
  let line = `Your Free Week Ends ${when}. Nothing Is Charged When It Ends.`;
  if (offer.moment === 'ended') {
    title = 'Your VIP Week Has Ended';
    line = `It Ended ${when}. Nothing Was Charged.`;
  } else if (offer.moment === 'month_ended') {
    title = 'Your Free VIP Month Has Ended';
    line = `It Ended ${when}. Nothing Was Charged.`;
  } else if (offer.moment === 'day_14') {
    title = 'VIP Is Still Open To You';
    line = `Your Free Week Ended ${when}. This Is Our Only Reminder.`;
  }
  return {
    title,
    line,
    price: intro ? `${vipUsd(1)} Today` : `${vipUsd(20)} A Month`,
    then: intro
      ? `Then ${vipUsd(20)} A Month, Cancel Anytime After The First 10 Days Of Activation`
      : 'Cancel Anytime After The First 10 Days Of Activation',
    verify:
      offer.price === 'verify' ? `Verify Your Email To Unlock The ${vipUsd(1)} First Month` : null,
    cta: intro ? `Start VIP For ${vipUsd(1)}` : 'Join VIP',
    terms: terms.length ? terms.join(' ') : null,
    recapTitle: running ? 'Your Week So Far' : 'Your Week With VIP',
    rows: [
      ['Rabbit Hunt', `${VIP_MONTHLY_ALLOWANCE_BY_FEATURE.rabbit_hunt} A Month`],
      ['Time Bank', `${VIP_MONTHLY_TIME_BANKS} A Month, ${TIME_BANK_SECONDS_PER_USE} Seconds Each`],
      ['Throwables', `${VIP_MONTHLY_ALLOWANCE_BY_FEATURE.throwable} A Month`],
    ],
  };
}

/** A dialog that is on screen. A closed drawer can stay in the page as one. */
function dialogOpen(): boolean {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]'
    )
  ).some((el) => {
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || /hidden|collapse/.test(style.visibility)) return false;
    if (style.pointerEvents === 'none' && Number(style.opacity) === 0) return false;
    const box = el.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.right > 0 &&
      box.bottom > 0 &&
      box.left < window.innerWidth &&
      box.top < window.innerHeight
    );
  });
}

/** The two lobbies: the Arena home, and a club's own. Never a table, Lightning or a tournament. */
export function isVipWeekOfferLobby(path: string): boolean {
  return path === '/' || /^\/clubs\/(?!create(?:\/|$))[^/]+(?:\/lobby)?\/?$/.test(path);
}

/** The tab is being looked at, nothing else is open, and nobody is typing. */
export function lobbyIsQuiet(): boolean {
  if (document.visibilityState !== 'visible' || window.self !== window.top) return false;
  if (dialogOpen()) return false;
  return !document.activeElement?.matches('input, textarea, select, [contenteditable="true"]');
}
