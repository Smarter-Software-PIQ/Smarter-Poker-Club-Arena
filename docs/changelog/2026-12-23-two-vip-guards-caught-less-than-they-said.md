# Two VIP Guards Caught Less Than They Said (2026-12-23)

Each VIP and Diamond reward fix of 2026-12-22 and 2026-12-23 was undone on
purpose in a scratch copy to see whether its law failed. Eleven of thirteen did.

- **Diamond price for VIP.** The database refuses an active Diamond price by
  constraint, but nothing refused a later migration that dropped the constraint.
  `tests/vip-is-bought-with-money-only.law.test.ts` now does.
- **Check-in ladder.** The law looked for amounts written in known shapes, and a
  body that is only `SELECT 4` has none of them. It now also requires the newest
  `daily_v1_amount` to read every amount from the terms, and `daily_v1_owed` to
  read it from `daily_v1_amount`.

Tests only. No behaviour changes.
