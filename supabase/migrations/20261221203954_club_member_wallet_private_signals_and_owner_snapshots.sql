-- 20261221203954_club_member_wallet_private_signals_and_owner_snapshots.sql
--
-- Version reserved by scripts/reserve-migration-version.sh against origin/main
-- and every local worktree.
--
-- @replaces-md5: public.fn_publish_club_roster(uuid)=65c52e3958752e29ae2bfe51337a6274
-- @replaces-md5: public.fn_publish_member_record_user(uuid)=f5e3ce4a575d1270cef849679ec7e309
-- @replaces-md5: public.fn_publish_agent_wallet_change()=6f1c28ffce6de828bec8c4984a425883
-- @live-proof: COALESCE((to_regprocedure('public.fn_publish_club_roster_wallet(uuid)') IS NOT NULL AND to_regprocedure('public.fn_publish_owner_wallet_snapshot(uuid,uuid)') IS NOT NULL AND position('fn_publish_club_roster_wallet' IN pg_get_functiondef(to_regprocedure('public.fn_publish_club_roster(uuid)'))) > 0 AND position('fn_publish_owner_wallet_snapshot' IN pg_get_functiondef(to_regprocedure('public.fn_publish_member_record_user(uuid)'))) > 0 AND position('fn_publish_owner_wallet_snapshot' IN pg_get_functiondef(to_regprocedure('public.fn_publish_agent_wallet_change()'))) > 0 AND (NOT EXISTS (SELECT 1 FROM public.ca_private_record_transport_state WHERE singleton) OR public.fn_private_record_transport_ready())), false)
--
-- LIVE WALLET PRIVATE BROADCAST & ZERO-ROUNDTRIP OWNER SNAPSHOTS (2026-12-21)
--
-- Zero-lock ordinary migration (no ALTER TABLE and no CREATE TRIGGER on hot tables):
--   1. Reuses the already-installed declared triggers member_record_membership
--      on public.club_members (via fn_publish_club_roster and
--      fn_publish_member_record_user, keeping fn_publish_member_record_row()
--      byte-identical) and agent_wallet_changed on public.agents.
--   2. Adds public.fn_publish_club_roster_wallet(uuid): emits per-transaction
--      deduplicated identity-only private 'wallet_changed' invalidations on
--      'club-roster-wallet:<club_id>' whenever club_members or agents rows
--      change, disclosing zero balances to roster viewers.
--   3. Adds public.fn_publish_owner_wallet_snapshot(uuid, uuid): emits
--      strictly monotonic (xid8 * 10000 + intra_tx_subseq) zero-roundtrip
--      'wallet_snapshot' payloads on the owner-only 'profile-account:<user_id>'
--      carrier whenever a player's or agent's own balances change, deduplicating
--      identical snapshots within the same transaction while delivering multi-leg
--      agent<->player self-transfers in strict monotonic order.
--   4. Every transport call runs inside an exception-swallowing block so a
--      Realtime failure can never roll back an authoritative financial write.
--   5. Refreshes public.ca_private_record_transport_state.source_fingerprints
--      in the same transaction so public.fn_private_record_transport_ready()
--      remains true.
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  r record;
  v_actual text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_publish_club_roster(uuid)', '65c52e3958752e29ae2bfe51337a6274'),
    ('public.fn_publish_member_record_user(uuid)', 'f5e3ce4a575d1270cef849679ec7e309'),
    ('public.fn_publish_agent_wallet_change()', '6f1c28ffce6de828bec8c4984a425883')
  ) AS t(sig, expected) LOOP
    SELECT md5(pg_get_functiondef(r.sig::regprocedure)) INTO v_actual;
    IF v_actual IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'live-wallet-private-signals: pre-image drift on % (got %, expected %)',
        r.sig, v_actual, r.expected
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- ---------------------------------------------------------------------------
-- 1. Per-transaction deduplicated club-roster-wallet:<club_id> publisher
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_publish_club_roster_wallet(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  sent jsonb := coalesce(nullif(current_setting('ca.roster_wallet_signaled_clubs', true), ''), '[]')::jsonb;
  club_key text;
BEGIN
  IF p_club IS NULL THEN RETURN; END IF;
  club_key := lower(p_club::text);
  IF sent ? club_key THEN RETURN; END IF;

  PERFORM realtime.send(
    jsonb_build_object('club_id', p_club),
    'wallet_changed',
    'club-roster-wallet:' || club_key,
    true
  );
  PERFORM set_config('ca.roster_wallet_signaled_clubs', (sent || to_jsonb(club_key))::text, true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Club roster wallet signal failed: %', SQLERRM;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_club_roster_wallet(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Owner-only zero-roundtrip profile-account:<user_id> wallet_snapshot publisher
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_publish_owner_wallet_snapshot(p_user uuid, p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_has_member boolean := false;
  v_chip numeric;
  v_promo numeric;
  v_locked numeric;
  v_has_agent boolean := false;
  v_agent_bal numeric;
  v_agent_promo numeric;
  v_wallet jsonb := '{}'::jsonb;
  v_scope_key text;
  v_last_map jsonb;
  v_subseq integer;
  v_tx_seq text;
BEGIN
  IF p_user IS NULL OR p_club IS NULL THEN RETURN; END IF;

  SELECT true,
         coalesce(m.chip_balance, 0),
         coalesce(m.promo_balance, 0),
         coalesce(m.locked_chips, 0)
    INTO v_has_member, v_chip, v_promo, v_locked
    FROM public.club_members m
   WHERE m.club_id = p_club
     AND m.user_id = p_user
   LIMIT 1;

  SELECT true,
         coalesce(a.agent_wallet_balance, 0),
         coalesce(a.promo_wallet_balance, 0)
    INTO v_has_agent, v_agent_bal, v_agent_promo
    FROM public.agents a
   WHERE a.club_id = p_club
     AND a.user_id = p_user
     AND coalesce(a.status, 'active') NOT IN ('removed', 'inactive')
   LIMIT 1;

  IF NOT coalesce(v_has_member, false) AND NOT coalesce(v_has_agent, false) THEN
    RETURN;
  END IF;

  IF coalesce(v_has_member, false) THEN
    v_wallet := v_wallet || jsonb_build_object(
      'chip_balance', v_chip,
      'promo_balance', v_promo,
      'locked_chips', v_locked
    );
  END IF;

  IF coalesce(v_has_agent, false) THEN
    v_wallet := v_wallet || jsonb_build_object(
      'agent_wallet_balance', v_agent_bal,
      'promo_wallet_balance', v_agent_promo
    );
  END IF;

  v_scope_key := lower(p_user::text) || ':' || lower(p_club::text);
  v_last_map := coalesce(nullif(current_setting('ca.wallet_snapshot_last', true), ''), '{}')::jsonb;
  IF (v_last_map -> v_scope_key) IS NOT DISTINCT FROM v_wallet THEN
    RETURN;
  END IF;

  v_subseq := coalesce(nullif(current_setting('ca.wallet_snapshot_subseq', true), ''), '0')::integer + 1;
  IF v_subseq > 9999 THEN
    v_subseq := 9999;
  END IF;
  v_tx_seq := (pg_current_xact_id()::text::bigint * 10000 + v_subseq)::text;

  PERFORM realtime.send(
    jsonb_build_object(
      'user_id', p_user,
      'club_id', lower(p_club::text),
      'domains', '[]'::jsonb,
      'reason', 'wallet_snapshot',
      'tx_seq', v_tx_seq,
      'wallet', v_wallet
    ),
    'account_changed',
    'profile-account:' || lower(p_user::text),
    true
  );

  PERFORM set_config('ca.wallet_snapshot_subseq', v_subseq::text, true);
  PERFORM set_config(
    'ca.wallet_snapshot_last',
    jsonb_set(v_last_map, ARRAY[v_scope_key], v_wallet, true)::text,
    true
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Owner wallet snapshot signal failed: %', SQLERRM;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_owner_wallet_snapshot(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Extend fn_publish_club_roster & fn_publish_member_record_user
--    (preserving Wave 2 intra-transaction deduplication guards)
-- ---------------------------------------------------------------------------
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
      PERFORM public.fn_publish_club_roster_wallet(target);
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
  IF sent_users ? p_user::text THEN
    -- Even when member-record upline tree was already walked in this transaction,
    -- refresh the owner's own wallet snapshot if their balances moved again.
    FOR target IN
      SELECT DISTINCT m.club_id
        FROM public.club_members m
       WHERE m.user_id = p_user
    LOOP
      PERFORM public.fn_publish_club_roster_wallet(target.club_id);
      PERFORM public.fn_publish_owner_wallet_snapshot(p_user, target.club_id);
    END LOOP;
    RETURN;
  END IF;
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
    PERFORM public.fn_publish_club_roster_wallet(target.club_id);
    IF target.user_id = p_user THEN
      PERFORM public.fn_publish_owner_wallet_snapshot(p_user, target.club_id);
    END IF;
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

-- ---------------------------------------------------------------------------
-- 4. Extend fn_publish_agent_wallet_change with deduplicated roster signal
--    and zero-roundtrip owner wallet_snapshot
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_publish_agent_wallet_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND
    ROW(OLD.club_id, OLD.user_id, OLD.status, OLD.agent_wallet_balance, OLD.promo_wallet_balance)
    IS NOT DISTINCT FROM
    ROW(NEW.club_id, NEW.user_id, NEW.status, NEW.agent_wallet_balance, NEW.promo_wallet_balance)
  THEN
    RETURN NEW;
  END IF;

  -- Transport failure cannot roll back an authoritative financial transaction.
  BEGIN
    IF TG_OP <> 'INSERT' THEN
      PERFORM public.fn_publish_club_roster_wallet(OLD.club_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
      PERFORM public.fn_publish_club_roster_wallet(NEW.club_id);
      PERFORM public.fn_publish_owner_wallet_snapshot(NEW.user_id, NEW.club_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Agent wallet signal delivery failed: %', SQLERRM;
  END;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_publish_agent_wallet_change()
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Declare post-images and keep ca_private_record_transport_state synchronized
-- ---------------------------------------------------------------------------
DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_publish_club_roster(uuid)'::regprocedure)) IS DISTINCT FROM 'b1430884f7546087ccb573778c77a096' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_club_roster(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_publish_member_record_user(uuid)'::regprocedure)) IS DISTINCT FROM 'a3d4041f2c9aa8c288a531e296b0bd04' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_member_record_user(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_publish_agent_wallet_change()'::regprocedure)) IS DISTINCT FROM 'fa2e4fa31384f1b94e33742ea39dcf81' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_publish_agent_wallet_change()';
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
    RAISE EXCEPTION 'live-wallet-private-signals: fn_private_record_transport_ready() returned false'
      USING ERRCODE = '55000';
  END IF;
END $verify_transport_ready$;

-- ---------------------------------------------------------------------------
-- 6. Mandatory unwound runtime function probes
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_publish_club_roster_wallet
DO $probe_publish_club_roster_wallet$
BEGIN
  PERFORM public.fn_publish_club_roster_wallet(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_publish_club_roster_wallet$;

-- @probe-for: public.fn_publish_owner_wallet_snapshot
DO $probe_publish_owner_wallet_snapshot$
BEGIN
  PERFORM public.fn_publish_owner_wallet_snapshot(NULL::uuid, NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_publish_owner_wallet_snapshot$;

-- @probe-for: public.fn_publish_club_roster
DO $probe_publish_club_roster$
BEGIN
  PERFORM public.fn_publish_club_roster(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_publish_club_roster$;

-- @probe-for: public.fn_publish_member_record_user
DO $probe_publish_member_record_user$
BEGIN
  PERFORM public.fn_publish_member_record_user(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_publish_member_record_user$;

COMMIT;
