# tests/hot-rls-and-views-stay-set-based.law.test.ts

Future migrations never reintroduce per-row `fn_can_read_club_member_data()` or `fn_club_viewer_can_transact()` probes inside `CREATE/ALTER POLICY` statements on `club_members`, `agents`, or `player_stats`.
