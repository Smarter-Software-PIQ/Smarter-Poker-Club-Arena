-- 20261224145115_a_vip_only_event_asks_the_one_entitlement_answer.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The owner-approved plan (2026-12-22) gives a VIP member a seat in a weekly
-- freeroll, on the existing VIP-only switch (tournaments.is_vip_only). The
-- switch was there and asked the wrong question, in three copies:
--
--   * it read profiles.is_vip itself. public.fn_vip_entitlement is the one
--     answer to who is VIP; the copies refused a Lifetime member whose old end
--     date had passed.
--   * it let any owner, co-owner, admin or agent of the club in without VIP.
--     A seat with cash value is a member's, so nobody is let in by a role.
--   * the horse door did not ask at all. A Horse is a player: the same rule.
--
-- public.fn_vip_only_event_admits(uuid) is the one question now, asked by all
-- four doors that take an entry. It is the entitlement's 'membership_value':
-- paid VIP and Lifetime. The free first week and a pass open features and are
-- not membership (the plan names the freeroll seat among what they leave out).
--
-- No VIP-only event is open or scheduled (one was ever made, 2026-08-23), so
-- nobody loses an entry they have.
--
-- THE SCHEDULE ROW IS SWITCHED OFF. 'Weekly VIP Freeroll', Midway Union,
-- Sundays 18:00 Chicago, free entry, VIP only, no guarantee. The plan names no
-- prize pool and no wallet to pay it from, so there is no prize and it does not
-- run. Before anybody turns it on, note that a free event in the Midway Union
-- becomes a Midway Free Buy (fn_freerolls_are_free_buy): one Midway promo chip an
-- entry and 1-chip rebuys and add-ons. That is part of what must be decided.
--
-- LOCKS: one row insert into tournament_schedules. Three functions edited in
-- place, the rematch copies re-derived from the first, one function created.
-- MONEY: none. No price, prize, pool or wallet line is touched.
-- ROLLBACK: a new migration that puts the old gate back and deletes the row.
--
-- @replaces-md5: public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)=0e3b465c8c25425c56f30a30f9a06920
-- @replaces-md5: public.fn_ca_rematch_register_core_for_payer(uuid,boolean,uuid)=8985e2e892600d58f899c11d77372448
-- @replaces-md5: public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)=6be8239dc7008f99a73df1aace1beeb4
-- @replaces-md5: public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)=054f7a8808f795ec15a8d84abe7e3e1c
-- @live-proof: (SELECT count(*) = 1 FROM public.tournament_schedules WHERE id = '6d0c1b52-4c1e-4b0f-9a57-2f7c3f0f7e24' AND (config->>'isVipOnly')::boolean)
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN ('public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)'::regprocedure, 'public.fn_ca_rematch_register_core_for_payer(uuid,boolean,uuid)'::regprocedure, 'public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)'::regprocedure, 'public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)'::regprocedure) AND p.prosrc NOT LIKE '%fn_vip_only_event_admits(%')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)', '0e3b465c8c25425c56f30a30f9a06920'),
    ('public.fn_ca_rematch_register_core_for_payer(uuid,boolean,uuid)', '8985e2e892600d58f899c11d77372448'),
    ('public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)', '6be8239dc7008f99a73df1aace1beeb4'),
    ('public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)', '054f7a8808f795ec15a8d84abe7e3e1c')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'Review the installed % before changing its VIP-only gate', r.signature;
    END IF;
  END LOOP;
END $pin$;

CREATE FUNCTION public.fn_vip_only_event_admits(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT (e.features->>'membership_value')::boolean
                     FROM public.fn_vip_entitlement(p_user_id) e), false)
$function$;
COMMENT ON FUNCTION public.fn_vip_only_event_admits(uuid) IS
  'May this player enter a VIP-only tournament: a paid VIP or Lifetime member. Not the free week, not a pass, not a club role. Asked by every door that takes a tournament entry.';
REVOKE ALL ON FUNCTION public.fn_vip_only_event_admits(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_only_event_admits(uuid) TO service_role;

DO $in_place$
DECLARE
  target    regprocedure;
  edited    text;
  prior_acl aclitem[];
  f record;
  e record;
BEGIN
  FOR f IN SELECT DISTINCT signature FROM (VALUES
    ('public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)'),
    ('public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)'),
    ('public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)')
  ) AS doors(signature) LOOP
    target := f.signature::regprocedure;
    edited := pg_get_functiondef(target);
    prior_acl := (SELECT p.proacl FROM pg_proc p WHERE p.oid = target);
    FOR e IN SELECT * FROM (VALUES
      ('self', 1, $before$    IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                    WHERE pr.id = v_uid AND COALESCE(pr.is_vip, false)
                      AND (pr.vip_expires_at IS NULL OR pr.vip_expires_at > now()))
       AND NOT EXISTS (SELECT 1 FROM public.club_members m
                        WHERE m.club_id = v_t.club_id AND m.user_id = v_uid
                          AND m.role IN ('owner', 'co_owner', 'admin', 'agent')) THEN
$before$, $after$    IF NOT public.fn_vip_only_event_admits(v_uid) THEN
$after$),
      ('ticket', 1, $before$  IF COALESCE(v_t.is_vip_only,false)
     AND NOT EXISTS(
       SELECT 1 FROM public.profiles pr
        WHERE pr.id=v_uid AND COALESCE(pr.is_vip,false)
          AND (pr.vip_expires_at IS NULL OR pr.vip_expires_at>now()))
     AND NOT EXISTS(
       SELECT 1 FROM public.club_members m
        WHERE m.club_id=v_ticket.club_id AND m.user_id=v_uid
          AND m.role IN ('owner','co_owner','admin','agent')) THEN
$before$, $after$  IF COALESCE(v_t.is_vip_only,false)
     AND NOT public.fn_vip_only_event_admits(v_uid) THEN
$after$),
      ('horse', 1, $before$         prize_pool_finalized
    INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR NO KEY UPDATE;
$before$, $after$         prize_pool_finalized, is_vip_only
    INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR NO KEY UPDATE;
$after$),
      ('horse', 2, $before$    RETURN jsonb_build_object('ok', false, 'reason', 'already_registered');
  END IF;

  IF COALESCE(v_t.early_bird_enabled, false)
$before$, $after$    RETURN jsonb_build_object('ok', false, 'reason', 'already_registered');
  END IF;

  -- THE HUMAN DOOR'S VIP-ONLY GATE. A Horse is a player: the same question.
  IF COALESCE(v_t.is_vip_only, false) AND NOT public.fn_vip_only_event_admits(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'vip_only');
  END IF;

  IF COALESCE(v_t.early_bird_enabled, false)
$after$)
    ) AS edits(door, step, before_text, after_text)
     WHERE edits.door = CASE WHEN f.signature LIKE '%with_ticket_for%' THEN 'ticket'
                             WHEN f.signature LIKE '%horse%' THEN 'horse' ELSE 'self' END
     ORDER BY step LOOP
      IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
        RAISE EXCEPTION 'The VIP-only gate (%, %) was not found exactly once in %', e.door, e.step, target;
      END IF;
      edited := replace(edited, e.before_text, e.after_text);
    END LOOP;
    EXECUTE edited;
    IF pg_get_functiondef(target) IS DISTINCT FROM edited
       OR (SELECT p.proacl FROM pg_proc p WHERE p.oid = target) IS DISTINCT FROM prior_acl THEN
      RAISE EXCEPTION 'Unrelated source or grants changed on %', target;
    END IF;
  END LOOP;
END $in_place$;

-- The rematch door is a derived copy of the self door. It is re-derived, never
-- edited, so its source pin moves with it
-- (tests/heads-up-rematch-copies-follow-their-sources.law.test.ts).
DO $rederive$
BEGIN
  PERFORM smarter_private.heads_up_rematch_rederive();
END $rederive$;

-- A re-derived copy can gain or lose a lane call with its source, so the
-- settlement lane doctrine must still hold before this commits.
DO $doctrine$
DECLARE v_doc jsonb := public.fn_ca_settlement_lane_doctrine();
BEGIN
  IF COALESCE((v_doc->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'the settlement lane doctrine reports %', v_doc->'violations' USING ERRCODE = '55000';
  END IF;
END $doctrine$;

INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, time_zone, config)
VALUES (
  '6d0c1b52-4c1e-4b0f-9a57-2f7c3f0f7e24',
  'fade0000-0000-0000-0000-000000000001', 'fade0000-0000-0000-0000-000000000001',
  'Weekly VIP Freeroll', 'Switched Off Until Its Prize Pool Is Funded.', false,
  ARRAY[0], ARRAY['18:00'], 'America/Chicago',
  '{"name": "Weekly VIP Freeroll", "type": "mtt", "buyIn": 0, "buyInFee": 0, "guaranteedPrize": 0,
    "isVipOnly": true, "banChat": true, "isRebuy": false, "isReentry": false, "maxRebuys": 0,
    "maxReentries": 0, "addOnAvailable": false, "gameVariant": "nlh", "tableSize": 9, "minPlayers": 3,
    "startingStack": 10000, "blindPreset": "STANDARD", "payoutPercent": 12.5, "actionTimeSeconds": 15,
    "lateRegistrationLevels": 0, "synchronizedBreaks": true, "recurrenceCadence": "weekly"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- @probe-for: public.fn_vip_only_event_admits
DO $probe$
DECLARE v_member uuid; v_other uuid;
BEGIN
  IF public.fn_vip_only_event_admits(gen_random_uuid()) IS DISTINCT FROM false
     OR public.fn_vip_only_event_admits(NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'a VIP-only event admits somebody nobody knows';
  END IF;
  SELECT p.id INTO v_member FROM public.profiles p WHERE p.is_vip IS TRUE AND p.vip_expires_at > now() LIMIT 1;
  SELECT p.id INTO v_other FROM public.profiles p WHERE p.is_vip IS NOT TRUE LIMIT 1;
  IF (v_member IS NOT NULL AND NOT public.fn_vip_only_event_admits(v_member))
     OR (v_other IS NOT NULL AND public.fn_vip_only_event_admits(v_other)) THEN
    RAISE EXCEPTION 'the VIP-only gate does not agree with who is VIP';
  END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)', '0c2652f7825d563c86e5c7f3915afbad'),
    ('public.fn_ca_rematch_register_core_for_payer(uuid,boolean,uuid)', 'c02daadf4480bb6570e3b01a06966b20'),
    ('public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)', '5c68c7cc86adf4e834e8ae9c438c3485'),
    ('public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)', 'bf72483da50bdf1f8dbf44939a8ae408')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.tournament_schedules
              WHERE id = '6d0c1b52-4c1e-4b0f-9a57-2f7c3f0f7e24'
                AND (active OR COALESCE((config->>'guaranteedPrize')::numeric, 0) <> 0)) THEN
    RAISE EXCEPTION 'the weekly VIP freeroll must install switched off and with no prize';
  END IF;
END $post$;

COMMIT;
