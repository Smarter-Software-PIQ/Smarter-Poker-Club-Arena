# The Horse start reads the open floor once (2026-12-18)

Follow-up to `20261218170931` (Dan 2026-12-18 11:01 Chicago: "When a game is "first started" it can be created with up to 15 horses, the 2-4 minute rule is only in place when a human starts a game").

## Why it broke

- The first install of `20261218170931` timed out (57014) at 1:11 PM CST: a probe evaluated the rule on every tournament table, and production holds 1,125,958. The schema-only rehearsal copy has no rows, so it passed there. #13697 bounded that probe so the file can install.
- The same file has the fleet's admissions read ask the rule once per open table, and each ask read `fn_cash_cluster_human_demand`, whose departure dwell scans every table the game ever had (about 20,000 Lightning-game tables). On production that adds about 550 ms to a 588 ms read the fleet makes every cycle.

## What `20261218212220` changes (functions only)

- `fn_cash_horse_start_unpaced_tables()`: the rule for the whole open floor in one pass, 46 ms on production for 134 tables. The admissions read joins it.
- `fn_cash_horse_start_unpaced(table, horse)`: same five conditions; departure dwell read from the game's open tables.
- A probe proves the two answers agree on every open cash table.

What the rule says is unchanged.

## Hardening

- Law `tests/the-horse-start-reads-the-open-floor-once.law.test.ts` refuses a per-table ask, a history scan for the dwell, a probe over tournament history and a wall-clock abort.
- The ordinary-migration rehearsal check (#13689) proves a migration on production's schema before merge, but that copy has no rows, so this law is what guards the row-count trap.
- `tests/a-feeder-the-hourly-cap-would-refuse-is-not-opened.law.test.ts` chose "the latest migration that names `FUNCTION public.fn_cash_hourly_table_admissions(`" as the one that defines it, so a GRANT or REVOKE line counted as a definition and the law read a file with no body. It now counts only `CREATE [OR REPLACE] FUNCTION`.
