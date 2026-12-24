# Why #14220 is rolled back (2026-12-24)

Its client went live at 10:24:36Z and asks for terms production cannot record. By 13:14Z, 13 players had been refused
130 times and nobody had accepted. Its two migrations never installed, and neither can be relied on to:

| File | What production holds (read-only, 13:19Z to 13:21Z) |
|---|---|
| `20261224054959` | It sets 421 unlocked winnings gates back to locked. The trigger `ca_promo_profit_gate_final` refuses any such update with `original_winnings_unlock_is_final`, so the whole file rolls back. |
| `20261224065500` | It runs `fn_ca_promo_expire_inactive_profits(1)` as its own test. An equivalent query did not finish in 20 s. |

The terms migration `20261224105002` waits behind both.

What production accepts now: `fn_ca_accept_terms_revision` takes the December 23 and November 16 terms. World Hub's route
takes December 24 and December 23. The December 23 terms are in both, and that is what this client sends again.
