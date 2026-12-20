# A PostgreSQL test never ages out of its own rolling window (2026-12-19)

## Why it broke

On 2026-11-19 `tests/unit/reportingFunctionsMustMove.pg.test.ts` seeded `public.ca_hand_facts` with fixed calendar timestamps (`2026-11-19 07:15:00+00` and `2026-11-19 07:35:00+00`) and queried `public.ca_player_hand_grid_by_club(..., 30, ...)`, which filters `played_at >= now() - make_interval(days => p_days)`. Thirty days later (`2026-12-19 07:35:01Z`) those rows crossed 30 days old, turning `publish-club-arena.yml` runs `50475106643`, `50475110458` and `50497181373` red on `main` and blocking client publication of `#13721` (`LightningPrimeTimeBanner`).

## What changed

- `tests/unit/reportingFunctionsMustMove.pg.test.ts` anchors its must-move fixture day to `(now() AT TIME ZONE 'America/Chicago')::date - 1` (`15:00-16:05 UTC`, inside the same Chicago day in both CST and CDT and always ~24 hours before `now()`), proving both `p_days = 30` and `p_days = NULL`.
- `tests/a-postgres-test-never-ages-out-of-its-own-window.law.test.ts` (`docs/laws.d/tests-a-postgres-test-never-ages-out-of-its-own-window.md`) scans every `*.pg.test.ts` and refuses fixed calendar `ca_hand_facts` timestamps paired with a numeric `p_days` rolling window.
