# tests/the-admin-dashboard-shows-what-is-true.law.test.ts

Live tables are the ones marked `waiting` or `running`, named once in `src/services/clubHealth.ts`; no screen asks for `active` tables, which the engine never writes. The Admin Dashboard's week comes from `ca_club_dashboard_stats`, never from lifetime `player_stats`, its printed weights are the ones the score uses, and a saved template opens in its builder. `tests/the-admin-dashboard-renders.test.tsx` renders the page to prove it.
