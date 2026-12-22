# 2026-12-22: the daily collusion scan skips a Horse pair

Owner ruling (Dan, 2026-12-22): "there can never be collusion if its against a horse".

## What was wrong

`public.fn_ca_collusion_scan` (cron `ca-collusion-daily`, 04:20 UTC) writes one
`ca_collusion_signals` row for every pair with a one-directional chip flow (20
hands, 5,000 chips, 80% one way) and never asked who the players were. Those rows
feed the integrity review queue.

Checked on production, read-only, 2026-12-22, rows written in 14 days:

| Pair                 | Rows  |
| -------------------- | ----- |
| Two Horses           | 5,007 |
| A person and a Horse | 4     |
| Two people           | 0     |

## What changed

Migration `20261222171903`, one clause added to the qualified pairs by an anchored
edit of the installed function (pre-image `41c09223092dc82931bd5bf7ef17fd8e`,
post-image `fa74caeb2eb4e6c6f35bcd6cdf14ce36`): a pair that includes a Horse does
not qualify. Thresholds, columns, the insert target and the retired incident loop
are untouched. Rows already written stay as history.

The clause runs only on pairs that already passed the three thresholds, one
primary-key lookup each. The install probe runs the function on an empty window.

Companion to `20261222170143`, which does the same for `collusion_tracking` and
`anti_cheat_flags`.

Pinned by `tests/the-daily-collusion-scan-skips-a-horse-pair.law.test.ts` (real
PostgreSQL; its first test shows the replaced shape writing all four pairs).
