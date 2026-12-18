/**
 * THE ONLY PLACE CLUB ARENA WRITES A DOLLAR SIGN (Dan, 2026-12-17).
 *
 * Dan's 2026-10-09 rule stands: no dollar sign anywhere in Club Arena, because
 * chips are not dollars and a chip amount must never read as money. A VIP
 * membership price is the opposite case: a real card charge in US dollars.
 * Shown "1 USD" beside the World Hub's "$1", he ruled "THEY SHOULD BOTH SAY
 * $1", and then ordered it everywhere VIP is priced.
 *
 * How the exception works, and why it is shaped this way:
 *   - `vipUsd(1)` returns WORD JOINER (U+2060, invisible) followed by "$1".
 *   - src/lib/arenaDisplay/text.ts strips every dollar character exactly as
 *     before, EXCEPT an ASCII "$" that directly follows U+2060 and is
 *     directly followed by a digit.
 *   - The mark travels inside the string, so a price survives concatenation,
 *     popups, Title Case, aria-labels and every component that renders it.
 *     The per-element marker it replaces had to be remembered on each element
 *     and silently printed "1 First Month" when it was forgotten.
 *   - This file is the only src file allowed to spell "$"
 *     (scripts/ci/check-ui-dollar.mjs SKIP_FILES), and the files that may
 *     import `vipUsd` are pinned by tests/arena-dollar-signs.law.test.tsx, so a
 *     chip amount cannot borrow it.
 *
 * VIP membership prices only. Never chips, diamonds, buy-ins or prizes.
 */

/** Invisible WORD JOINER: marks the one "$" the display layer keeps. */
export const VIP_USD_MARK = '\u2060';

/** A VIP membership price in whole US dollars, for example "$1" or "$20". */
export function vipUsd(amount: number): string {
  const whole = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `${VIP_USD_MARK}$${whole.toLocaleString('en-US')}`;
}
