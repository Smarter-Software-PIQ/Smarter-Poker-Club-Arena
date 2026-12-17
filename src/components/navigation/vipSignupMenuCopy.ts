/**
 * THE ONE PLACE CLUB ARENA PRINTS A DOLLAR SIGN (Dan, 2026-12-17).
 *
 * Shown "First Month 1 USD" on the hamburger menu's Sign Up For VIP row beside
 * the World Hub's "$1 First Month", Dan ruled: "THEY SHOULD BOTH SAY $1".
 *
 * His 2026-10-09 rule still stands everywhere else: no dollar sign in Club
 * Arena, because chips are not dollars and a chip amount must never read as
 * money. The VIP membership price is the opposite case: a real card charge in
 * US dollars. So the exception is exactly this row and exactly these lines:
 *
 *   - this file is the second entry of SKIP_FILES in
 *     scripts/ci/check-ui-dollar.mjs (the source gate);
 *   - the row marks its elements with VIP_USD_PRICE_ATTRIBUTE, the only key
 *     src/lib/arenaDisplay/text.ts lets a dollar sign through for (the render
 *     layer that strips the character from every other element).
 *
 * Do not import these lines anywhere else, and do not add chip amounts here.
 * Pinned by tests/unit/hamburgerMenuLaw.test.ts section 7 and both dollar laws.
 */
import {
  VIP_INTRO_FIRST_MONTH_USD,
  VIP_INTRO_REGULAR_USD,
} from '../../hooks/useVipIntroEligibility';
import { VIP_USD_PRICE_ATTRIBUTE, VIP_USD_PRICE_TOKEN } from '../../lib/arenaDisplay/text';

export const VIP_SIGNUP_MENU_LABEL = 'Sign Up For VIP';
export const VIP_SIGNUP_MENU_INTRO_LINE = `$${VIP_INTRO_FIRST_MONTH_USD} First Month With 25 Chips And 500 Diamonds`;
export const VIP_SIGNUP_MENU_REGULAR_LINE = `$${VIP_INTRO_REGULAR_USD} Per Month. Cancel Anytime.`;
export const VIP_SIGNUP_MENU_VERIFY_LINE = `Verify Your Email Or Phone To Unlock The $${VIP_INTRO_FIRST_MONTH_USD} First Month`;
export const VIP_SIGNUP_MENU_UNKNOWN_LINE = 'Unlimited Play And Every VIP Perk';

/** Spread onto the row's elements so the render layer keeps the price symbol. */
export const VIP_USD_PRICE_PROPS = { [VIP_USD_PRICE_ATTRIBUTE]: VIP_USD_PRICE_TOKEN } as const;

/**
 * One line per server answer, so the row never promises the first-month price
 * to an account that pays the regular one. Unknown, and the native app (where
 * the store sets the price), name no price at all.
 */
export function vipSignupMenuLine(answer: {
  eligible: boolean | null;
  reason: string | null;
  priceLine: string | null;
}): string {
  if (answer.priceLine === null || answer.eligible === null) return VIP_SIGNUP_MENU_UNKNOWN_LINE;
  if (answer.eligible) return VIP_SIGNUP_MENU_INTRO_LINE;
  return answer.reason === 'verify_contact'
    ? VIP_SIGNUP_MENU_VERIFY_LINE
    : VIP_SIGNUP_MENU_REGULAR_LINE;
}

/**
 * Is the Sign Up For VIP row on the menu? Every signed-in player who is not a
 * member sees it. A member sees it too until they have taken the $1 signup
 * (Dan, 2026-12-17: "make sure if they have never signed up for the $1 vip it
 * is never hidden"): a free VIP month from phone verification is not a
 * signup. The server names that member: eligible, or not yet eligible only
 * because a contact is unverified. A Card or Lifetime member, and a member
 * whose answer has not landed, keep the row off.
 *
 * WHY THIS IS A FUNCTION: the row first shipped as `!isVIP`, which read "has
 * VIP access" as "has signed up". Phone verification grants access without a
 * signup, so every verified player lost the row the moment they verified.
 * Access (is_vip) and signup (the server's first-month answer) are two facts;
 * the menu must ask the second one.
 */
export function vipSignupMenuShown(input: {
  signedIn: boolean;
  vipKnown: boolean;
  isVip: boolean;
  answer: { eligible: boolean | null; reason: string | null };
}): boolean {
  if (!input.signedIn || !input.vipKnown) return false;
  if (!input.isVip) return true;
  return (
    input.answer.eligible === true ||
    (input.answer.eligible === false && input.answer.reason === 'verify_contact')
  );
}
