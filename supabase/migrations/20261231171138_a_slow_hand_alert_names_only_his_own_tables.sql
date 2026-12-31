-- 20261231171138_a_slow_hand_alert_names_only_his_own_tables.sql
--
-- A SLOW HAND ALERT NAMES ONLY HIS OWN TABLES (owner order, Dan, 2026-12-30:
-- "do not give me random notification's from random clubs I am not a part of").
--
-- 20261231073213 stopped game alerts about other people's clubs. It left one
-- path open: the slow hand alert is about the whole floor, so it is still sent,
-- but it names and links the slowest table without asking whose club that is.
--
-- WHAT CHANGES: when that table or tournament is in a club the owner neither
-- owns nor belongs to, the message leaves out its name and links to the lobby.
-- The delay, its size and its slowest phase are still said. The alert row keeps
-- the table for the agents. A table of his is named exactly as before.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=9f909827636a633d4e7e53f9e44eb0b3
-- @live-proof: position('A_SLOW_HAND_NAMES_ONLY_HIS_TABLES_20261231' in pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  v_proc constant regprocedure := 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure;
  v_def text := pg_get_functiondef(v_proc);
  v_at constant text := $o$
  IF v_subject ? 'headline' THEN
$o$;
  v_new constant text := $n$
  -- A_SLOW_HAND_NAMES_ONLY_HIS_TABLES_20261231: the delay is about the whole
  -- floor and is still sent. The slowest table is named only when it is his.
  IF v_kind = 'hand_delay' AND v_subject ? 'outside_owners_clubs' THEN
    v_summary := regexp_replace(v_summary, ' +?Top (table|tournament): .*?(?= Slowest phase:|$)', '');
    v_table_id := NULL;
    v_tournament_id := NULL;
    v_subject := NULL;
  END IF;
$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '9f909827636a633d4e7e53f9e44eb0b3' THEN
    RAISE EXCEPTION 'SLOW_HAND_OWNER_ALERT_PREIMAGE_MISMATCH';
  END IF;
  IF length(v_def) - length(replace(v_def, v_at, '')) <> length(v_at) THEN
    RAISE EXCEPTION 'SLOW_HAND_OWNER_ALERT_ANCHOR_NOT_FOUND_ONCE';
  END IF;
  EXECUTE replace(v_def, v_at, v_new || v_at);
END $patch$;

COMMIT;
