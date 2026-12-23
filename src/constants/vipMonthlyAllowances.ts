/**
 * WHAT AN ORDINARY VIP GETS EACH MONTH. THE SERVER OWNS THESE NUMBERS.
 *
 * The one place they are written is the database function
 * `public.fn_vip_monthly_allowances()` (migration
 * 20261223044912_vip_monthly_allowances_have_one_server_source, see
 * docs/changelog/2026-12-22-vip-monthly-allowances-have-one-server-source.md).
 * Every function that meters an allowance reads it from there. This file is
 * the client's copy, keyed by the same feature names, and
 * `tests/vip-monthly-allowances-have-one-source.law.test.ts` fails when the
 * two differ or when any other file writes one of these numbers again.
 *
 * Owner ruling, December 22, 2026: 500 rabbit hunts, 500 throwables and 200
 * time banks a month (200 uses of 20 seconds, so 4,000 seconds). Before it the
 * figures were 100 rabbit hunts and 120 seconds, written separately in seven
 * database functions and in VIPService.
 *
 * To change an allowance: change the database function in a new migration and
 * change this object in the same pull request. Nothing else.
 *
 * This module imports nothing, so copy and settings files can read it without
 * loading the VIP service.
 */
export const VIP_MONTHLY_ALLOWANCE_BY_FEATURE = {
  rabbit_hunt: 500,
  time_bank_seconds: 4000,
  throwable: 500,
  emoji_pack: 1200,
  tag_pack: 1000,
} as const;

/** Bible V8 6.2: one time bank adds exactly 20 seconds to the clock. */
export const TIME_BANK_SECONDS_PER_USE = 20;

/** The time bank allowance as players count it: whole 20-second time banks. */
export const VIP_MONTHLY_TIME_BANKS = Math.trunc(
  VIP_MONTHLY_ALLOWANCE_BY_FEATURE.time_bank_seconds / TIME_BANK_SECONDS_PER_USE
);

/** Whole time banks in a number of seconds. A part-used bank is not a bank. */
export const wholeTimeBanks = (seconds: number): number =>
  Number.isFinite(seconds) && seconds > 0 ? Math.trunc(seconds / TIME_BANK_SECONDS_PER_USE) : 0;
