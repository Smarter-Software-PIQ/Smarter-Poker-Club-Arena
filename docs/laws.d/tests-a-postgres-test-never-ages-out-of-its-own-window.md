# tests/a-postgres-test-never-ages-out-of-its-own-window.law.test.ts

A PostgreSQL integration test (`*.pg.test.ts`) that queries a `ca_player_*` reporting RPC with a numeric `p_days` rolling window (`now() - make_interval(days => p_days)`) must seed `public.ca_hand_facts` timestamps relative to PostgreSQL `now()`, never fixed calendar dates that age past `p_days` and fail client publication 30 days later.
