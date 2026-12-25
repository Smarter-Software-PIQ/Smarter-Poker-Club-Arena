# tests/postgrest-embedded-views-stay-single-base-relation.law.test.ts

PostgREST-embedded views (`public.tournament_players_public`) must remain single-base-relation views without top-level `UNION` / `UNION ALL` so PostgREST foreign-key embeds (`profiles!user_id`) never regress with `PGRST200`.
