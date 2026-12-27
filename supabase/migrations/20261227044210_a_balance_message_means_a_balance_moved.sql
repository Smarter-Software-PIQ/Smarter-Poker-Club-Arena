-- 20261227044210_a_balance_message_means_a_balance_moved.sql
--
-- @replaces-md5: public.fn_publish_club_roster_wallet(uuid)=daad31b502939d6637080ddcc56b52cd
-- @replaces-md5: public.fn_publish_club_roster(uuid)=b1430884f7546087ccb573778c77a096
-- @replaces-md5: public.fn_publish_member_record_user(uuid)=a3d4041f2c9aa8c288a531e296b0bd04
-- @replaces-md5: public.fn_publish_member_record_row()=ba43ce21b9e59680c981674fd0b2cc89
-- @live-proof: COALESCE(position('fn_publish_owner_wallet_snapshot' IN pg_get_functiondef(to_regprocedure('public.fn_publish_member_record_user(uuid)'))) = 0 AND position('fn_publish_owner_wallet_snapshot' IN pg_get_functiondef(to_regprocedure('public.fn_publish_member_record_row()'))) > 0 AND (NOT EXISTS (SELECT 1 FROM public.ca_private_record_transport_state WHERE singleton) OR public.fn_private_record_transport_ready()), false)
--
-- A BALANCE MESSAGE MEANS A BALANCE MOVED (2026-12-26).
--
-- 20261221203954 sends a player's balances to the player's own open screens. It
-- hung that message on fn_publish_member_record_user, which runs for everything
-- a member record shows: every hand, every fee, every seat. Measured in the hour
-- before this file was written: 118,138 balance messages, 117,168 of them (99%)
-- with the same figures as the message before, one per club of every player in
-- every hand, each written inside the hand save or purchase that caused it. The
-- browsers believed them: one owner's open tabs answered with about 25 requests
-- a second, and when several did it at once (8:43 to 8:48 PM Chicago) every hand
-- save on the platform slowed with them.
--
-- Now the row that holds the balance sends the message, and only when chips,
-- promo chips or locked chips differ (or the membership is new or gone). The
-- agents table already did it this way (fn_publish_agent_wallet_change).
--   1. fn_publish_club_roster_wallet tells the club and its union itself, so the
--      union no longer depends on the roster message to hear of a wallet.
--   2. fn_publish_club_roster and fn_publish_member_record_user stop sending
--      balance messages. Their own messages are unchanged.
--   3. fn_publish_member_record_row sends them for club_members.
-- No trigger, table or grant changes, and no money is read differently.
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
-- Deliberate: without its balance message this is what ran before 20261221203954, word for word.
-- fn_publish_member_record_row below sends that message now, so nothing is lost.
SET LOCAL ca.allow_function_rollback = 'public.fn_publish_club_roster,public.fn_publish_member_record_user';

DO $preimage$
DECLARE r record; v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_publish_club_roster_wallet(uuid)', 'daad31b502939d6637080ddcc56b52cd'),
    ('public.fn_publish_club_roster(uuid)', 'b1430884f7546087ccb573778c77a096'),
    ('public.fn_publish_member_record_user(uuid)', 'a3d4041f2c9aa8c288a531e296b0bd04'),
    ('public.fn_publish_member_record_row()', 'ba43ce21b9e59680c981674fd0b2cc89')
  ) AS t(sig, expected) LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    IF v_actual IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'balance-message: % is not the version this file replaces (got %, expected %)',
        r.sig, v_actual, r.expected USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_publish_club_roster_wallet(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  target uuid;
  sent jsonb := coalesce(nullif(current_setting('ca.roster_wallet_signaled_clubs', true), ''), '[]')::jsonb;
BEGIN
  IF p_club IS NULL THEN RETURN; END IF;
  IF sent ? p_club::text THEN RETURN; END IF;
  FOR target IN
    SELECT p_club
    UNION SELECT c.union_id FROM public.clubs c JOIN public.clubs u ON u.id = c.union_id AND u.is_union WHERE c.id = p_club
    UNION SELECT uc.union_id FROM public.union_clubs uc JOIN public.clubs u ON u.id = uc.union_id AND u.is_union WHERE uc.club_id = p_club
  LOOP
    IF NOT sent ? target::text THEN
      PERFORM realtime.send(
        jsonb_build_object('club_id', target),
        'wallet_changed',
        'club-roster-wallet:' || target::text,
        true
      );
      sent := sent || to_jsonb(target::text);
      PERFORM set_config('ca.roster_wallet_signaled_clubs', sent::text, true);
    END IF;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Club roster wallet signal failed: %', SQLERRM;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_club_roster_wallet(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_publish_club_roster(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  target uuid;
  sent jsonb := coalesce(nullif(current_setting('ca.roster_signaled_clubs', true), ''), '[]')::jsonb;
BEGIN
  IF p_club IS NULL THEN RETURN; END IF;
  IF sent ? p_club::text THEN RETURN; END IF;
  FOR target IN
    SELECT p_club
    UNION SELECT c.union_id FROM public.clubs c JOIN public.clubs u ON u.id = c.union_id AND u.is_union WHERE c.id = p_club
    UNION SELECT uc.union_id FROM public.union_clubs uc JOIN public.clubs u ON u.id = uc.union_id AND u.is_union WHERE uc.club_id = p_club
  LOOP
    IF NOT sent ? target::text THEN
      PERFORM public.fn_dispatch_private_record_signal('club-roster:' || target::text, '{}'::jsonb);
      sent := sent || to_jsonb(target::text);
      -- Local to the source transaction, including savepoint/rollback behavior.
      PERFORM set_config('ca.roster_signaled_clubs', sent::text, true);
    END IF;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Club roster signal failed: %', SQLERRM;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_club_roster(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_publish_member_record_user(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  target record;
  sent_users jsonb;
BEGIN
  IF p_user IS NULL THEN RETURN; END IF;
  sent_users := coalesce(nullif(current_setting('ca.member_record_signaled_users', true), ''), '[]')::jsonb;
  IF sent_users ? p_user::text THEN RETURN; END IF;
  PERFORM set_config('ca.member_record_signaled_users', (sent_users || to_jsonb(p_user::text))::text, true);

  FOR target IN
    WITH RECURSIVE owners AS (
      SELECT club_id, user_id, agent_id, ARRAY[user_id] AS path
        FROM public.club_members
       WHERE user_id = p_user
      UNION ALL
      SELECT m.club_id, m.user_id, m.agent_id, o.path || m.user_id
        FROM owners o
        JOIN public.club_members m ON m.club_id = o.club_id AND m.user_id = o.agent_id
       WHERE cardinality(o.path) < 20 AND NOT m.user_id = ANY(o.path)
    )
    SELECT DISTINCT club_id, user_id FROM owners
  LOOP
    PERFORM public.fn_publish_club_roster(target.club_id);
    BEGIN
      PERFORM public.fn_publish_member_record_topic(
        'member-record:' || target.club_id::text || ':' || target.user_id::text,
        jsonb_build_object('user_id', p_user)
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Member record signal failed: %', SQLERRM;
    END;
  END LOOP;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_member_record_user(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_publish_member_record_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r jsonb; old_user uuid; new_user uuid; child uuid; balance_moved boolean;
BEGIN
  -- UPDATE OF names a source column; only an actual row change needs delivery.
  IF TG_OP='UPDATE' AND to_jsonb(OLD) IS NOT DISTINCT FROM to_jsonb(NEW) THEN
    RETURN NULL;
  END IF;
  IF TG_OP<>'INSERT' THEN
    r:=to_jsonb(OLD); old_user:=coalesce(r->>'user_id',r->>'player_id',r->>'id')::uuid;
    PERFORM public.fn_publish_member_record_user(old_user);
    PERFORM public.fn_publish_club_roster((r->>'club_id')::uuid);
    IF TG_TABLE_NAME='club_members' THEN
      BEGIN
        PERFORM public.fn_publish_member_record_topic('member-record:'||(r->>'club_id')||':'||old_user::text,'{}'::jsonb);
        PERFORM public.fn_publish_member_record_user((r->>'agent_id')::uuid);
      EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Member removal signal failed: %',SQLERRM; END;
    END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    r:=to_jsonb(NEW); new_user:=coalesce(r->>'user_id',r->>'player_id',r->>'id')::uuid;
    PERFORM public.fn_publish_club_roster((r->>'club_id')::uuid);
    IF new_user IS DISTINCT FROM old_user THEN PERFORM public.fn_publish_member_record_user(new_user); END IF;
  END IF;
  -- A balance message is sent by the row that holds the balance, when it moved.
  -- A failed message never undoes the money: both publishers warn and return.
  -- Read as jsonb: this trigger also serves tables that have no such column.
  IF TG_TABLE_NAME='club_members' THEN
    balance_moved := TG_OP<>'UPDATE' OR EXISTS (
      SELECT 1 FROM unnest(ARRAY['club_id','user_id','chip_balance','promo_balance','locked_chips']) k
       WHERE to_jsonb(OLD)->k IS DISTINCT FROM to_jsonb(NEW)->k);
    IF balance_moved THEN
      IF TG_OP<>'INSERT' THEN PERFORM public.fn_publish_club_roster_wallet((to_jsonb(OLD)->>'club_id')::uuid); END IF;
      IF TG_OP<>'DELETE' THEN
        PERFORM public.fn_publish_club_roster_wallet((r->>'club_id')::uuid);
        PERFORM public.fn_publish_owner_wallet_snapshot(new_user, (r->>'club_id')::uuid);
      END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME='profiles' AND TG_OP='UPDATE' AND EXISTS (
    SELECT 1 FROM unnest(ARRAY['alias','username','display_name','status','first_name','last_name','full_name','player_number']) k
     WHERE to_jsonb(OLD)->k IS DISTINCT FROM to_jsonb(NEW)->k) THEN
    FOR child IN SELECT DISTINCT user_id FROM public.club_members WHERE agent_id=new_user LOOP
      PERFORM public.fn_publish_member_record_user(child);
    END LOOP;
  END IF;
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_member_record_row()
  FROM PUBLIC, anon, authenticated, service_role;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_publish_club_roster_wallet(uuid)'::regprocedure)) IS DISTINCT FROM '85bd49acb06f5b152b79582d00743d4a' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_club_roster_wallet(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_publish_club_roster(uuid)'::regprocedure)) IS DISTINCT FROM '65c52e3958752e29ae2bfe51337a6274' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_club_roster(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_publish_member_record_user(uuid)'::regprocedure)) IS DISTINCT FROM 'f5e3ce4a575d1270cef849679ec7e309' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_member_record_user(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_publish_member_record_row()'::regprocedure)) IS DISTINCT FROM 'b1c334ed9ada46f9abe65b11374479c5' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_member_record_row()';
  END IF;
END $post_images$;

UPDATE public.ca_private_record_transport_state
   SET source_fingerprints = (
         SELECT jsonb_object_agg(signature, md5(pg_get_functiondef(signature::regprocedure)))
           FROM unnest(ARRAY[
             'public.fn_dispatch_private_record_signal(text,jsonb)',
             'public.fn_publish_member_record_topic(text,jsonb)',
             'public.fn_publish_member_record_user(uuid)',
             'public.fn_publish_member_record_row()',
             'public.fn_publish_club_roster(uuid)'
           ]) AS signature
       )
 WHERE singleton;

DO $verify_transport_ready$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ca_private_record_transport_state WHERE singleton)
     AND NOT public.fn_private_record_transport_ready() THEN
    RAISE EXCEPTION 'balance-message: fn_private_record_transport_ready() returned false'
      USING ERRCODE = '55000';
  END IF;
END $verify_transport_ready$;

-- @probe-for: public.fn_publish_club_roster_wallet
DO $probe_fn_publish_club_roster_wallet$
BEGIN
  PERFORM public.fn_publish_club_roster_wallet(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_fn_publish_club_roster_wallet$;

-- @probe-for: public.fn_publish_club_roster
DO $probe_fn_publish_club_roster$
BEGIN
  PERFORM public.fn_publish_club_roster(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_fn_publish_club_roster$;

-- @probe-for: public.fn_publish_member_record_user
DO $probe_fn_publish_member_record_user$
BEGIN
  PERFORM public.fn_publish_member_record_user(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_fn_publish_member_record_user$;

COMMIT;
