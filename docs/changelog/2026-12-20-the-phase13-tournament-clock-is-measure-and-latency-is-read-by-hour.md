# 2026-12-20: the Phase 13 tournament clock is measure, and decision latency is read by hour (slow24)

- The "decisions get slower with uptime" reading of Dec 20 was wrong: the same tournaments stayed slow on a fresh process after the 10 PM restart, small events never slowed, and the rise followed the stage of one 818-entrant event (Phase 7's field ICM). Root cause: `docs/horse-root-causes.d/horse-decisions-looked-slower-with-uptime-it-was-big-field-stage.md`.
- New read-only `scripts/ops/horse-decision-latency-by-hour.mjs --since <boot ISO>`: `sk` / `cs` per worker, per format, per hour since boot, plus the day's latency means; exit 10 when the last full hour is over 2x and 1 point above the first.
- The Phase 13 tournament 4 ms clock and its start are `measure`, not `deciding` (a shadow receipt is the only one that reaches it; an offline candidate now runs with no clock). Deciding ceiling 7 -> 5. Root cause: `docs/horse-root-causes.d/the-phase13-tournament-clock-was-listed-as-deciding.md`.
- No live Horse decision changes.
