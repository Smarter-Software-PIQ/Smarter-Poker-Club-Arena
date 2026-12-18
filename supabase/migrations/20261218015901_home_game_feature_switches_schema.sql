-- 20261218015901_home_game_feature_switches_schema
-- @live-proof: (SELECT count(*) = 4 FROM public.hg_feature_switches WHERE key IN ('fill_my_game', 'open_seats_nearby', 'stream_the_room', 'alert_email_fallback'))
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'public.hg_ops_watch_state'::regclass AND attname = 'last_expiry' AND NOT attisdropped)
--
-- TIER:    2
-- AFFECTS: new table public.hg_feature_switches (four rows); new column
--          public.hg_ops_watch_state.last_expiry. No live relation is touched.
-- NEXT:    20261218020023_home_game_feature_switches (the functions).
--
-- WHAT WAS WRONG: if Fill My Game, the open seats nearby list, Stream the Room
-- or the urgent alert email fallback misbehaved in production, the only way to
-- stop it was a new release. And rows that only matter for a few days (sent
-- alert emails, fatigue counters, hourly claim failure counts, trust counters,
-- abandoned setup drafts) were kept forever.
--
-- WHAT THIS CHANGES: one row per switchable feature, on by default. A player may
-- read whether a feature is on (the screens hide a paused one), never who
-- paused it or why; only the staff function in the next file changes them. last_expiry lets the existing
-- five-minute Home Games watch run the expiry sweep once a day.
-- periodic-work: none added (the sweep rides the existing hg_ops_watch run).
--
-- UNDO: drop the table and the column.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

CREATE TABLE public.hg_feature_switches (
 key text PRIMARY KEY CHECK (key IN ('fill_my_game','open_seats_nearby','stream_the_room','alert_email_fallback')),
 enabled boolean NOT NULL DEFAULT true,
 reason text CHECK (reason IS NULL OR length(reason) <= 200),
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid
);
INSERT INTO public.hg_feature_switches (key) VALUES
 ('fill_my_game'),('open_seats_nearby'),('stream_the_room'),('alert_email_fallback');
ALTER TABLE public.hg_feature_switches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hg_feature_switches FROM PUBLIC, anon, authenticated, service_role;
-- A signed-in browser reads only whether each feature is on (every switched
-- surface is behind sign-in); who paused it and why stay with staff (service
-- role, through the operations page). Nothing is granted to anon.
GRANT SELECT (key, enabled) ON TABLE public.hg_feature_switches TO authenticated;
GRANT SELECT ON TABLE public.hg_feature_switches TO service_role;
CREATE POLICY hg_feature_switches_read ON public.hg_feature_switches FOR SELECT USING (true); -- public-ok: four on/off flags; authenticated holds column privileges on key and enabled only, anon holds none

ALTER TABLE public.hg_ops_watch_state ADD COLUMN last_expiry date;

COMMIT;
