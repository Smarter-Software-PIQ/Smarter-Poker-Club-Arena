# One Horse Exposure Episode Is One Alert Row (2026-12-23)

`PersonBeatsHorsesBeyondTwoSE` opened a new alert row every hour for one person in one game: 31 rows from
2026-12-21 22:46 to 2026-12-23 04:46 UTC, most with identical figures.

**Cause.** The first episode uses the key `exposure:<game>:<user>`. Once that row is resolved, the next episode adds the
run's minute to the key. The first row stays resolved for ever, so every hourly run made another key and another row.

**Fix.** Migration `20261223051045` makes the run use the key of the row that is already open. It makes a new key only when
none is open. What fires, the figures, the severity and the resolve step are unchanged.

**Proof.** `scripts/ci/test-a-person-beating-the-horses-reaches-production-alerts.py` never ran a repeat inside a second
episode. It now rebuilds the exact production body, shows the extra row, installs the migration and shows none.
