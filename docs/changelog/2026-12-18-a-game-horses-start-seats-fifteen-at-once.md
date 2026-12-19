# A game Horses start seats its first fifteen at once (2026-12-18)

Dan, 2026-12-18 11:01 Chicago: "When a game is "first started" it can be created with up to 15 horses, the 2-4 minute rule is only in place when a human starts a game, and horses start... change that law and logic now."

## What the rule was

Every new cash table took its Horses one at a time, whoever started it. Three clocks at the database seat door did it, and one read told the fleet about them:

- the table clock: 2-4 minutes between Horses on a table until it is full (`fn_cash_hourly_table_admit`, `cash_hourly_table_starts`);
- the floor clock: 2-4 minutes between any two new Horse-only tables on the floor (`cash_hourly_table_pacing`);
- the Lightning clock: 70-90 seconds between Horses into any Lightning game (`fn_lightning_horse_admit_paced`, called from `fn_ca_horse_roster_seat_guard`);
- `fn_cash_hourly_table_admissions` offered one chair for any empty or building table.

Three six-max tables of Horses took about an hour, which is why Lightning prime time needed a 90-minute ramp.

## What it is now (`20261218170931`, functions only)

- `fn_cash_horse_start_unpaced(table, horse)`: true when the game has no person at any open table, none within the departure dwell, none holding a chair, and fewer than fifteen Horses seated. `fn_cash_horse_start_limit()` holds the 15.
- Where it is true, the seat door applies no table clock and no floor clock, the roster guard does not call the Lightning clock, and the fleet is offered the whole table.
- With a person at the game, or from the sixteenth Horse, every clock applies exactly as before. The fleet's own one-Horse-at-a-time arrival beside a seated person is unchanged.
- Not touched: the Horse-only table cap and slot plan, roster and stake policy, pool sizing, a called name's place, and `fn_lightning_horse_admit_paced` itself.

The three doors are patched in place against production's bodies (md5-pinned) and rehearsed on a restore of production's schema: applied, probes passed, live proof true.

Superseded for Horse-started games only: the one-at-a-time Lightning arrival (2026-11-11) and the 2-4 minute new-table spacing. The engine half (`docs/changelog/2026-12-18-a-horse-started-game-fills-without-engine-pacing.md`) lifts the fleet's own paces for the same games, including the one Horse a cycle on a second table (2026-11-07), so the fifteen arrive in one seeding cycle.

Law: `tests/a-game-horses-start-seats-fifteen-at-once.law.test.ts`.
