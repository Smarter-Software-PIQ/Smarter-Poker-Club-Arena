/**
 * THE FREE 25 SIGNUP CHIPS WINDOW, AS THE PAGES SAY IT.
 *
 * An account made from December 23, 2026 through January 31, 2027 (Chicago) earns
 * them once its phone is verified and its Midway Union club is joined. The
 * database decides who is paid, from smarter_private.free_signup_chips_from() and
 * free_signup_chips_until(); tests/the-free-signup-chips-window-has-one-source.law.test.ts
 * fails when these dates and those differ. The $1 first month of VIP is a separate
 * offer with no end date, once per player.
 */
export const FREE_SIGNUP_CHIPS_FROM = Date.parse('2026-12-23T06:00:00Z');
/** Exclusive: midnight in Chicago as February 1 begins. */
export const FREE_SIGNUP_CHIPS_UNTIL = Date.parse('2027-02-01T06:00:00Z');

export const FREE_SIGNUP_CHIPS_FIRST_DAY = 'December 23, 2026';
export const FREE_SIGNUP_CHIPS_LAST_DAY = 'January 31, 2027';
