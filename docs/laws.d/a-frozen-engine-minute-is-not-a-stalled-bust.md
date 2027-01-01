# tests/a-frozen-engine-minute-is-not-a-stalled-bust.law.test.ts

`public.fn_ca_bust_backlog_stalled(integer)` measures bust backlog age using `public.fn_ca_engine_live_minutes(l.created_at, now())` (with a 3x / 30-minute wall-clock safety cap), matching `public.fn_ca_tournament_dark_candidates`, so declared engine maintenance freezes do not trigger false `fn_ca_bust_backlog_page` critical alerts.
