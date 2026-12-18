# A Lightning game never carries a bomb pot, and why each of last night's faults happened (2026-12-18)

Dan, 2026-12-18 08:15 Chicago: "ONCE YOU ARE COMPLETED AND VERIFIED THAT EVERY SINGLE FIX WAS HARD CODED AND FIXED (WITHOUT PATCHES) YOU NEED TO GO BACK THROUGH EACH ONE, FIGURE OUT WHY IT BROKE AND HOW. THEN HARDEN EACH AND EVERY ONE OF THE ISSUES THAT YOU FIXED SO THEY CAN'T BREAK OR REGRESS AGAIN!"

## 1. Lightning Hold'em and PLO were not running 5-11 PM

How it broke, in order:

| When             | Change                                                 | What it did to a Horse-started Lightning game                                                     |
| ---------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| 2026-11-17       | fleet pool target 12 (`LIGHTNING_SEEDED_POOL_PLAYERS`) | filled to two rings and stopped                                                                   |
| 2026-12-03       | `20261203195013` a Horse-only pool stands down         | no person, no conversion, and a pool with nobody drains                                           |
| 2026-12-06       | `20261206000259` a pool is sized to its people         | a pool with nobody holds 12                                                                       |
| 2026-12-10       | hourly Horse-only table cap                            | a Horse-only Lightning table competes for 6 slots and is drained as excess                        |
| 2026-12-18 04:29 | `20261218102917` a crowd, not five                     | ruled games convert at 18 instead of 5, thirteen minutes after prime time was installed against 5 |

Each rule was right for the case it was written for. None of them was written with "this game must run at a set hour whoever is there" in view, because until 2026-12-17 no such rule existed, so nothing failed when each one landed: a game that does not run raises no error.

Fixed by `20261218031113` (#13646: the ruling as data, demand, pool target, cap exemption) and `20261218142726` (#13672: conversion at the ruled floor, the must-move door, the fleet's target).

Hardened so it cannot recur silently:

- The ruling is data (`cash_lightning_prime_time`) with its own clock functions; every door reads the same `fn_ca_lightning_pool_needs_ring`.
- `prime_time_config` pages at any hour when the ruling cannot be met; `prime_time_ramp` pages 30 minutes before the window; `prime_time_floor` pages 15 minutes in. Each closes itself, so the next evening pages afresh.
- Laws: `tests/lightning-prime-time-and-no-lightning-bombs.law.test.ts`, `tests/lightning-prime-time-reaches-its-crowd.law.test.ts` (the floor sits above the OFF line, the must-move door keeps the read through any later rewrite, the fleet reads the database target, every ruled game is one the fleet starts).

## 2. Lightning readiness read false after the first fix

How it broke: `fn_lightning_rollout_readiness` (`invariants.law_10_5`) refuses any `fn_lightning_` function that reads the Horse flag unless its exact md5 is recognised. #13646 counted "people" inside `fn_lightning_prime_time_check` with `is_horse`, written with `CREATE FUNCTION`, which the repository law (`tests/lightning/a-horse-reading-lightning-function-is-recognised-by-readiness.law.test.ts`) does not scan, so it merged green and readiness read false on production from 04:16 on 2026-12-18.

Fixed by `20261218142726`: the count lives in `fn_cash_prime_time_census`, outside the family; the check reads no Horse flag (asserted by a probe and the live proof).

Hardened: `tests/lightning-prime-time-reaches-its-crowd.law.test.ts` refuses a check body that names the flag, and the law below now reads `CREATE FUNCTION` as well as `CREATE OR REPLACE FUNCTION`.

## 3. Bomb pots on Lightning tables

How it broke: a Lightning game is created from the Madness template, whose defaults turn bombs on (every 30 minutes). `fn_cash_game_floor_from_template` re-stamps the template on every write to the game, so switching bombs off by hand lasted until the next edit. The tick then projected the game's ruleset onto every table, and the felt reads the table row.

Fixed by `20261218031113`: the stamp turns bombs off for every `lightning_enabled` game, existing games were re-stamped and their tables re-projected.

Hardened here (`20261218151736_a_lightning_game_never_carries_a_bomb_pot.sql`):

- `cash_games_lightning_has_no_bomb_pots`: the game row refuses the combination. A later rewrite of the stamp that forgets Lightning now fails loudly on the first write instead of dealing bomb pots.
- `fn_lightning_prime_time_check` also pages `lightning_bomb_pot` at any hour for any open table of a Lightning game with its bomb pot on, and closes the alert when the table is clean.
- The felt draws no bomb line, banner or wheel at a table whose game has Lightning on (`bombPotsShown` in `src/pages/TablePage.tsx`), whatever a stale or wrong snapshot says. Law `tests/a-lightning-table-never-shows-a-bomb-pot.law.test.ts`.
- Law `tests/a-lightning-game-never-carries-a-bomb-pot.law.test.ts`: the constraint is never dropped, every rewrite of the stamp carries the rule, a rewrite of the check keeps the read, and the engine deals bombs only from the table row.

## Check it live

```sql
SELECT conname, convalidated FROM pg_constraint WHERE conname = 'cash_games_lightning_has_no_bomb_pots';
SELECT g.name FROM public.cash_games g JOIN public.tables t ON t.cluster_id = g.id
 WHERE g.lightning_enabled AND t.bomb_pot_enabled AND coalesce(t.lifecycle, '') <> 'closed';  -- none
```
