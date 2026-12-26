-- 20261225234150_chip_dump_associations_and_hand_replay
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-25 23:41:50 UTC.
--
-- Dan, 2026-12-25:
--   1. "YOU NEED TO ALSO INCLUDE IN THIS MESSAGE IF THE TWO PLAYERS ARE
--       ASSOCIATED TO EACH OTHER WITH FRINEDS, OR REFERRALS."
--   2. "AND THE LINK / REPORT SHOULD ALSO INCLUDE THE 'HAND REPLAYER' WHERE THE
--       HAND IS PLAYED BACK USING THE HAND SHARE / REPLAYER TO SHOW ME THE
--       ACTION AND THE TWO HAND THAT WERE INVOLVED FOR REVIEW AND INSPECTION"
--
-- WHY THIS CHANGED
-- 1. The critical chip dump Messenger alert and review page named the two
--    players and the amount lost, but omitted whether the two players were
--    connected through friendships or referrals (for example, Shawn954 and
--    hbre3zy were both referred by Megannicole under club invite SP5JPBK).
-- 2. The review page (/hub/club-arena/chip-review/:caseId) had no Hand Replayer
--    and no cards, while direct hand_history RLS restricts SELECT to the hand's
--    participants so a non-participant reviewer could not open /share/hand/:id.
--
-- WHAT IT DOES
-- 1. Adds public.fn_ca_chip_dump_player_association(club_id, from_user_id,
--    to_user_id) to inspect direct friendships, friend requests, non-staff
--    mutual friends, direct referrals in either direction across all referral
--    and invite tables, shared non-staff referrers (and shared club invite
--    codes), and shared non-staff club agents, excluding Horses and default
--    house staff accounts (such as kingfish).
-- 2. Adds public.fn_ca_chip_dump_alert_message(case_id) and updates
--    public.fn_ca_chip_dump_alert_send(case_id) so every critical chip dump
--    Messenger alert includes Player Association, Friends, and Referrals, and
--    backfills any open undecided alert message already delivered.
-- 3. Updates public.fn_ca_chip_dump_review(case_id) to return association and
--    hand_replay (the recorded hand_history row with engine internal node blobs
--    trimmed, plus both players' dealt hole cards from ca_hand_facts even when
--    a player folded before showdown, and hand_discards) exclusively to
--    reviewers authorized by public.fn_ca_may_review_chip_dump.
--
-- @replaces-md5: public.fn_ca_chip_dump_alert_send(uuid)=052d07c93621ccb11d3d02f26f2a1749
-- @replaces-md5: public.fn_ca_chip_dump_review(uuid)=4d5c3fa43f2fcb4feaec706547b7ec43
-- @live-proof: to_regprocedure('public.fn_ca_chip_dump_player_association(uuid,uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_chip_dump_alert_message(uuid)') IS NOT NULL AND position('fn_ca_chip_dump_alert_message' in pg_get_functiondef('public.fn_ca_chip_dump_alert_send(uuid)'::regprocedure)) > 0 AND position('hand_replay' in pg_get_functiondef('public.fn_ca_chip_dump_review(uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_chip_dump_alert_send(uuid)'::regprocedure)
     <> '052d07c93621ccb11d3d02f26f2a1749' THEN
    RAISE EXCEPTION 'chip_dump_assoc_preimage_refused: public.fn_ca_chip_dump_alert_send(uuid)';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_chip_dump_review(uuid)'::regprocedure)
     <> '4d5c3fa43f2fcb4feaec706547b7ec43' THEN
    RAISE EXCEPTION 'chip_dump_assoc_preimage_refused: public.fn_ca_chip_dump_review(uuid)';
  END IF;
END
$precheck$;

CREATE OR REPLACE FUNCTION public.fn_ca_chip_dump_player_association(
  p_club uuid,
  p_from uuid,
  p_to uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_from_name text := 'Unknown Player';
  v_to_name text := 'Unknown Player';
  v_friend_items text[] := ARRAY[]::text[];
  v_ref_items text[] := ARRAY[]::text[];
  v_friends_assoc boolean := false;
  v_refs_assoc boolean := false;
  v_friend_status text;
  v_req_sender uuid;
  v_req_status text;
  v_mutual_count integer := 0;
  v_mutual_names text;
  v_from_referred_to boolean := false;
  v_to_referred_from boolean := false;
  v_tmp boolean;
  v_from_refs uuid[] := ARRAY[]::uuid[];
  v_to_refs uuid[] := ARRAY[]::uuid[];
  v_more uuid[];
  v_shared_refs uuid[] := ARRAY[]::uuid[];
  v_ref_id uuid;
  v_ref_name text;
  v_shared_code text;
  v_from_agent uuid;
  v_to_agent uuid;
  v_agent_uid uuid;
  v_agent_name text;
  v_has_prof_ref boolean;
  v_has_cm_inv boolean;
  v_has_cm_agt boolean;
  v_friends_text text;
  v_refs_text text;
  v_associated boolean;
  v_status_line text;
  v_summary text;
BEGIN
  IF p_from IS NULL OR p_to IS NULL THEN
    RETURN jsonb_build_object(
      'associated', false,
      'status_line', 'None Found',
      'friends_associated', false,
      'referrals_associated', false,
      'friends', 'No',
      'referrals', 'No',
      'summary', 'No Friend Or Referral Association Found',
      'items', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Unknown Player')
    INTO v_from_name FROM public.profiles p WHERE p.id = p_from;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Unknown Player')
    INTO v_to_name FROM public.profiles p WHERE p.id = p_to;
  v_from_name := COALESCE(v_from_name, 'Unknown Player');
  v_to_name := COALESCE(v_to_name, 'Unknown Player');

  -- 1. FRIENDS: direct friendships, pending/past friend requests, and mutual non-staff human friends.
  IF to_regclass('public.friendships') IS NOT NULL THEN
    EXECUTE $q$
      SELECT f.status
        FROM public.friendships f
       WHERE (f.user_id = $1 AND f.friend_id = $2)
          OR (f.user_id = $2 AND f.friend_id = $1)
       ORDER BY (f.status = 'accepted') DESC, f.created_at DESC NULLS LAST
       LIMIT 1
    $q$ INTO v_friend_status USING p_from, p_to;

    IF v_friend_status IS NOT NULL THEN
      v_friends_assoc := true;
      IF v_friend_status = 'accepted' THEN
        v_friend_items := array_append(v_friend_items, 'Yes, Friends On Smarter.Poker');
      ELSE
        v_friend_items := array_append(
          v_friend_items,
          'Yes, Friendship Record (' || initcap(v_friend_status) || ')'
        );
      END IF;
    END IF;
  END IF;

  IF to_regclass('public.friend_requests') IS NOT NULL AND COALESCE(v_friend_status, '') <> 'accepted' THEN
    EXECUTE $q$
      SELECT fr.sender_id, fr.status
        FROM public.friend_requests fr
       WHERE (fr.sender_id = $1 AND fr.recipient_id = $2)
          OR (fr.sender_id = $2 AND fr.recipient_id = $1)
       ORDER BY fr.created_at DESC NULLS LAST
       LIMIT 1
    $q$ INTO v_req_sender, v_req_status USING p_from, p_to;

    IF v_req_sender IS NOT NULL THEN
      v_friends_assoc := true;
      v_friend_items := array_append(
        v_friend_items,
        'Yes, Friend Request ('
        || CASE WHEN v_req_sender = p_from THEN v_from_name || ' To ' || v_to_name
                ELSE v_to_name || ' To ' || v_from_name END
        || ', ' || initcap(COALESCE(NULLIF(btrim(v_req_status), ''), 'pending')) || ')'
      );
    END IF;
  END IF;

  IF to_regclass('public.friendships') IS NOT NULL THEN
    EXECUTE $q$
      WITH mf AS (
        SELECT fid FROM (
          SELECT CASE WHEN f1.user_id = $1 THEN f1.friend_id ELSE f1.user_id END AS fid
            FROM public.friendships f1
           WHERE (f1.user_id = $1 OR f1.friend_id = $1) AND f1.status = 'accepted'
          INTERSECT
          SELECT CASE WHEN f2.user_id = $2 THEN f2.friend_id ELSE f2.user_id END AS fid
            FROM public.friendships f2
           WHERE (f2.user_id = $2 OR f2.friend_id = $2) AND f2.status = 'accepted'
        ) shared
        JOIN public.profiles p ON p.id = shared.fid
       WHERE p.id NOT IN ($1, $2)
         AND NOT COALESCE(p.is_horse, false)
         AND NOT COALESCE(public.fn_anti_cheat_is_staff(p.id), false)
      )
      SELECT count(*)::integer,
             (SELECT string_agg(sub.nm, ', ')
                FROM (SELECT COALESCE(NULLIF(btrim(p2.username), ''), 'Player') AS nm
                        FROM mf JOIN public.profiles p2 ON p2.id = mf.fid
                       ORDER BY nm LIMIT 3) sub)
        FROM mf
    $q$ INTO v_mutual_count, v_mutual_names USING p_from, p_to;

    IF COALESCE(v_mutual_count, 0) > 0 THEN
      v_friends_assoc := true;
      v_friend_items := array_append(
        v_friend_items,
        'Mutual Friends (' || v_mutual_count::text || '): ' || COALESCE(v_mutual_names, 'Yes')
      );
    END IF;
  END IF;

  -- 2. REFERRALS: direct referral either way, shared non-staff referrer / invite code, or shared non-staff club agent.
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'referred_by'
  ) INTO v_has_prof_ref;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'club_members' AND column_name = 'invited_by'
  ) INTO v_has_cm_inv;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'club_members' AND column_name = 'agent_id'
  ) INTO v_has_cm_agt;

  IF v_has_prof_ref THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = $2 AND referred_by = $1)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = $1 AND referred_by = $2)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(referred_by), ARRAY[]::uuid[]) FROM public.profiles WHERE id = $1 AND referred_by IS NOT NULL'
      INTO v_more USING p_from;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(referred_by), ARRAY[]::uuid[]) FROM public.profiles WHERE id = $1 AND referred_by IS NOT NULL'
      INTO v_more USING p_to;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF to_regclass('public.referrals') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.referrals WHERE referrer_id = $1 AND referee_id = $2)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.referrals WHERE referrer_id = $2 AND referee_id = $1)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.referrals WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_from;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.referrals WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_to;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF to_regclass('public.referral_redemptions') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.referral_redemptions WHERE referrer_id = $1 AND referee_id = $2)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.referral_redemptions WHERE referrer_id = $2 AND referee_id = $1)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.referral_redemptions WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_from;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.referral_redemptions WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_to;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF to_regclass('public.arena_invites') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.arena_invites WHERE referrer_id = $1 AND referee_id = $2)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.arena_invites WHERE referrer_id = $2 AND referee_id = $1)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.arena_invites WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_from;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.arena_invites WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_to;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF v_has_cm_inv THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.club_members WHERE user_id = $2 AND invited_by = $1)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.club_members WHERE user_id = $1 AND invited_by = $2)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(invited_by), ARRAY[]::uuid[]) FROM public.club_members WHERE user_id = $1 AND ($2::uuid IS NULL OR club_id = $2) AND invited_by IS NOT NULL'
      INTO v_more USING p_from, p_club;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(invited_by), ARRAY[]::uuid[]) FROM public.club_members WHERE user_id = $1 AND ($2::uuid IS NULL OR club_id = $2) AND invited_by IS NOT NULL'
      INTO v_more USING p_to, p_club;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF to_regclass('public.club_invite_attributions') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.club_invite_attributions WHERE inviter_id = $1 AND user_id = $2)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.club_invite_attributions WHERE inviter_id = $2 AND user_id = $1)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(inviter_id), ARRAY[]::uuid[]) FROM public.club_invite_attributions WHERE user_id = $1 AND ($2::uuid IS NULL OR club_id = $2) AND inviter_id IS NOT NULL'
      INTO v_more USING p_from, p_club;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(inviter_id), ARRAY[]::uuid[]) FROM public.club_invite_attributions WHERE user_id = $1 AND ($2::uuid IS NULL OR club_id = $2) AND inviter_id IS NOT NULL'
      INTO v_more USING p_to, p_club;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF to_regclass('public.player_survey_referral_chip_awards') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.player_survey_referral_chip_awards WHERE referrer_id = $1 AND referee_id = $2)'
      INTO v_tmp USING p_from, p_to;
    v_from_referred_to := v_from_referred_to OR COALESCE(v_tmp, false);
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.player_survey_referral_chip_awards WHERE referrer_id = $2 AND referee_id = $1)'
      INTO v_tmp USING p_from, p_to;
    v_to_referred_from := v_to_referred_from OR COALESCE(v_tmp, false);

    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.player_survey_referral_chip_awards WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_from;
    v_from_refs := v_from_refs || COALESCE(v_more, ARRAY[]::uuid[]);
    EXECUTE 'SELECT COALESCE(array_agg(referrer_id), ARRAY[]::uuid[]) FROM public.player_survey_referral_chip_awards WHERE referee_id = $1 AND referrer_id IS NOT NULL'
      INTO v_more USING p_to;
    v_to_refs := v_to_refs || COALESCE(v_more, ARRAY[]::uuid[]);
  END IF;

  IF v_from_referred_to THEN
    v_refs_assoc := true;
    v_ref_items := array_append(v_ref_items, 'Yes, ' || v_from_name || ' Referred ' || v_to_name);
  END IF;

  IF v_to_referred_from THEN
    v_refs_assoc := true;
    v_ref_items := array_append(v_ref_items, 'Yes, ' || v_to_name || ' Referred ' || v_from_name);
  END IF;

  FOR v_ref_id, v_ref_name IN
    SELECT DISTINCT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player')
      FROM unnest(v_from_refs) f(id)
      JOIN unnest(v_to_refs) t(id) ON t.id = f.id
      JOIN public.profiles p ON p.id = f.id
     WHERE p.id NOT IN (p_from, p_to)
       AND NOT COALESCE(p.is_horse, false)
       AND NOT COALESCE(public.fn_anti_cheat_is_staff(p.id), false)
     ORDER BY 2
  LOOP
    v_shared_refs := array_append(v_shared_refs, v_ref_id);
    v_shared_code := NULL;
    IF to_regclass('public.club_invite_attributions') IS NOT NULL THEN
      EXECUTE $q$
        SELECT a1.code
          FROM public.club_invite_attributions a1
          JOIN public.club_invite_attributions a2
            ON a2.code = a1.code AND a2.inviter_id = a1.inviter_id
         WHERE a1.inviter_id = $1
           AND a1.user_id = $2
           AND a2.user_id = $3
           AND ($4::uuid IS NULL OR (a1.club_id = $4 AND a2.club_id = $4))
         ORDER BY a1.code
         LIMIT 1
      $q$ INTO v_shared_code USING v_ref_id, p_from, p_to, p_club;
    END IF;
    v_refs_assoc := true;
    v_ref_items := array_append(
      v_ref_items,
      'Yes, Both Referred By ' || v_ref_name
      || CASE WHEN v_shared_code IS NOT NULL AND btrim(v_shared_code) <> ''
              THEN ' (Invite ' || btrim(v_shared_code) || ')'
              ELSE '' END
    );
  END LOOP;

  IF v_has_cm_agt AND p_club IS NOT NULL THEN
    EXECUTE 'SELECT agent_id FROM public.club_members WHERE club_id = $1 AND user_id = $2 LIMIT 1'
      INTO v_from_agent USING p_club, p_from;
    EXECUTE 'SELECT agent_id FROM public.club_members WHERE club_id = $1 AND user_id = $2 LIMIT 1'
      INTO v_to_agent USING p_club, p_to;

    IF v_from_agent IS NOT NULL AND v_to_agent IS NOT NULL THEN
      IF v_from_agent = p_to THEN
        IF NOT v_to_referred_from THEN
          v_refs_assoc := true;
          v_ref_items := array_append(v_ref_items, 'Yes, ' || v_to_name || ' Is Club Agent For ' || v_from_name);
        END IF;
      ELSIF v_to_agent = p_from THEN
        IF NOT v_from_referred_to THEN
          v_refs_assoc := true;
          v_ref_items := array_append(v_ref_items, 'Yes, ' || v_from_name || ' Is Club Agent For ' || v_to_name);
        END IF;
      ELSIF v_from_agent = v_to_agent THEN
        v_agent_uid := v_from_agent;
        IF to_regclass('public.agents') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_agent_uid) THEN
          EXECUTE 'SELECT user_id FROM public.agents WHERE id = $1 LIMIT 1' INTO v_agent_uid USING v_from_agent;
        END IF;
        IF v_agent_uid IS NOT NULL
           AND v_agent_uid NOT IN (p_from, p_to)
           AND NOT (v_agent_uid = ANY(v_shared_refs))
           AND NOT COALESCE(public.fn_anti_cheat_is_staff(v_agent_uid), false)
           AND NOT EXISTS (SELECT 1 FROM public.profiles hp WHERE hp.id = v_agent_uid AND COALESCE(hp.is_horse, false)) THEN
          SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Agent') INTO v_agent_name
            FROM public.profiles p WHERE p.id = v_agent_uid;
          v_refs_assoc := true;
          v_ref_items := array_append(
            v_ref_items,
            'Yes, Same Club Agent (' || COALESCE(v_agent_name, 'Agent') || ')'
          );
        END IF;
      END IF;
    END IF;
  END IF;

  v_friends_text := CASE WHEN cardinality(v_friend_items) > 0
                         THEN array_to_string(v_friend_items, '; ')
                         ELSE 'No' END;
  v_refs_text := CASE WHEN cardinality(v_ref_items) > 0
                      THEN array_to_string(v_ref_items, '; ')
                      ELSE 'No' END;
  v_associated := v_friends_assoc OR v_refs_assoc;
  v_status_line := CASE
    WHEN v_friends_assoc AND v_refs_assoc THEN 'YES (Friends & Referrals)'
    WHEN v_friends_assoc THEN 'YES (Friends)'
    WHEN v_refs_assoc THEN 'YES (Referrals)'
    ELSE 'None Found'
  END;
  v_summary := CASE
    WHEN v_friends_assoc AND v_refs_assoc THEN
      'ASSOCIATED BY FRIENDS & REFERRAL: ' || replace(array_to_string(v_friend_items || v_ref_items, '; '), 'Yes, ', '')
    WHEN v_friends_assoc THEN
      'ASSOCIATED BY FRIENDS: ' || replace(v_friends_text, 'Yes, ', '')
    WHEN v_refs_assoc THEN
      'ASSOCIATED BY REFERRAL: ' || replace(v_refs_text, 'Yes, ', '')
    ELSE
      'No Friend Or Referral Association Found'
  END;

  RETURN jsonb_build_object(
    'associated', v_associated,
    'status_line', v_status_line,
    'friends_associated', v_friends_assoc,
    'referrals_associated', v_refs_assoc,
    'friends', v_friends_text,
    'referrals', v_refs_text,
    'summary', v_summary,
    'items', to_jsonb(v_friend_items || v_ref_items)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_player_association(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_player_association(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_chip_dump_alert_message(p_case uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  k public.ca_promo_integrity_cases%ROWTYPE;
  v_from text;
  v_to text;
  v_amount text;
  v_club text;
  v_table text;
  v_held numeric;
  v_assoc jsonb;
  v_page text := '/hub/club-arena/chip-review/' || p_case::text;
BEGIN
  SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id = p_case;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Unknown Player')
    INTO v_from FROM public.profiles p WHERE p.id = k.source_user_id;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), 'Unknown Player')
    INTO v_to FROM public.profiles p WHERE p.id = k.recipient_id;
  SELECT c.name INTO v_club FROM public.clubs c WHERE c.id = k.club_id;
  SELECT t.name INTO v_table FROM public.tables t
   WHERE t.id = NULLIF(k.evidence->'accepted_request'->>'table', '')::uuid;
  v_from := COALESCE(v_from, 'Unknown Player');
  v_to := COALESCE(v_to, 'Unknown Player');
  v_amount := regexp_replace(to_char(k.amount, 'FM999999999990.00'), '\.00$', '');
  v_held := public.fn_ca_chip_dump_held_by(p_case, NULL);
  v_assoc := public.fn_ca_chip_dump_player_association(k.club_id, k.source_user_id, k.recipient_id);

  RETURN jsonb_build_object(
    'page', v_page,
    'from', v_from,
    'to', v_to,
    'amount_text', v_amount,
    'content',
      'CRITICAL: Possible Chip Dump, Needs Your Review' || E'\n\n'
      || v_from || ' Lost ' || v_amount || ' Promo Chips To ' || v_to || E' In One Heads-Up Hand.\n'
      || 'Club: ' || COALESCE(v_club, 'Unknown') || E'\n'
      || 'Table: ' || COALESCE(v_table, 'Unknown') || E'\n'
      || 'When: ' || to_char(k.created_at AT TIME ZONE 'America/Chicago', 'Mon FMDD, FMHH12:MI AM') || E' Chicago\n'
      || 'Still On Hold: ' || regexp_replace(to_char(v_held, 'FM999999999990.00'), '\.00$', '') || E' Chips\n'
      || 'Player Association: ' || COALESCE(v_assoc->>'status_line', 'None Found') || E'\n'
      || 'Friends: ' || COALESCE(v_assoc->>'friends', 'No') || E'\n'
      || 'Referrals: ' || COALESCE(v_assoc->>'referrals', 'No') || E'\n\n'
      || 'Replay Hand, Release The Chips Or Confirm The Dump: https://smarter.poker' || v_page,
    'metadata', jsonb_build_object(
      'kind', 'chip_dump_review',
      'priority', 'critical',
      'case_id', k.id,
      'club_id', k.club_id,
      'hand_id', k.hand_id,
      'source_user_id', k.source_user_id,
      'recipient_id', k.recipient_id,
      'amount', k.amount,
      'association', v_assoc
    )
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_alert_message(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_alert_message(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_chip_dump_alert_send(p_case uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '250ms'
AS $function$
DECLARE
  k public.ca_promo_integrity_cases%ROWTYPE;
  cfg public.bug_report_routing%ROWTYPE;
  v_status text;
  v_msg jsonb;
  v_held numeric;
  v_message uuid;
  v_push uuid;
  v_push_status text;
  v_push_reason text;
BEGIN
  SELECT a.status INTO v_status FROM public.ca_chip_dump_alerts a WHERE a.case_id = p_case FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'chip_dump_alert_missing'; END IF;
  IF v_status = 'delivered' THEN RETURN true; END IF;
  SELECT * INTO STRICT k FROM public.ca_promo_integrity_cases WHERE id = p_case;
  SELECT * INTO cfg FROM public.bug_report_routing WHERE id;
  IF NOT FOUND OR cfg.conversation_id IS NULL THEN RAISE EXCEPTION 'chip_dump_alert_has_no_owner_conversation'; END IF;

  v_msg := public.fn_ca_chip_dump_alert_message(p_case);

  INSERT INTO public.social_messages (conversation_id, sender_id, content, message_type, media_metadata)
  VALUES (
    cfg.conversation_id,
    cfg.sender_user_id,
    v_msg->>'content',
    'text',
    v_msg->'metadata'
  )
  RETURNING id INTO v_message;

  INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, tag, status, related_entity_id)
  VALUES (
    cfg.recipient_user_id,
    'CRITICAL: Possible Chip Dump',
    (v_msg->>'from') || ' Lost ' || (v_msg->>'amount_text') || ' Promo Chips To ' || (v_msg->>'to') || '. Review It Now.',
    v_msg->>'page',
    'chip_dump_review',
    'chip_dump:' || k.id::text,
    'pending',
    k.id
  )
  RETURNING id, status, failure_reason INTO v_push, v_push_status, v_push_reason;
  IF v_push_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'chip_dump_push_refused_by_guard: % (%)', v_push_status, COALESCE(v_push_reason, 'no reason');
  END IF;

  -- The player hears it from us, not from a cashout that will not go through.
  v_held := public.fn_ca_chip_dump_held_by(p_case, k.recipient_id);
  IF v_held > 0 THEN
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (
      k.recipient_id,
      'promo_play_through',
      'Some Of Your Chips Are Being Reviewed',
      regexp_replace(to_char(v_held, 'FM999999999990.00'), '\.00$', '')
        || ' Chips You Won In A Hand Are On Hold While We Review It. You Can Still Play With Them, But You Cannot Cash Them Out Until The Review Is Finished. We Will Tell You When It Is.',
      '/hub/club-arena/wallet?club=' || k.club_id::text,
      '/hub/club-arena/wallet?club=' || k.club_id::text,
      jsonb_build_object('event', 'source_review_opened', 'review_case_id', k.id, 'club_id', k.club_id, 'held_amount', v_held)
    );
  END IF;

  UPDATE public.ca_chip_dump_alerts
     SET status = 'delivered',
         attempts = attempts + 1,
         last_error = NULL,
         conversation_id = cfg.conversation_id,
         message_id = v_message,
         push_outbox_id = v_push,
         delivered_at = clock_timestamp()
   WHERE case_id = p_case;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_alert_send(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_alert_send(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_chip_dump_review(p_case uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  me uuid := auth.uid();
  k public.ca_promo_integrity_cases%ROWTYPE;
  r public.ca_promo_integrity_releases%ROWTYPE;
  c public.ca_chip_dump_confirmations%ROWTYPE;
  v_hand_row jsonb;
  v_private_holes jsonb := '{}'::jsonb;
  v_discards jsonb := '{}'::jsonb;
  v_hand_replay jsonb;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated'); END IF;
  SELECT * INTO k FROM public.ca_promo_integrity_cases WHERE id = p_case;
  -- A stranger learns nothing, not even whether the case exists.
  IF NOT FOUND OR NOT public.fn_ca_may_review_chip_dump(k.club_id, me) THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Review Is Not Available To You');
  END IF;
  SELECT * INTO r FROM public.ca_promo_integrity_releases WHERE case_id = p_case;
  SELECT * INTO c FROM public.ca_chip_dump_confirmations WHERE case_id = p_case;

  IF k.hand_id IS NOT NULL AND to_regclass('public.hand_history') IS NOT NULL THEN
    EXECUTE $q$
      SELECT jsonb_build_object(
        'id', h.id,
        'table_id', h.table_id,
        'tournament_id', h.tournament_id,
        'hand_number', h.hand_number,
        'game_variant', h.game_variant,
        'small_blind', h.small_blind,
        'big_blind', h.big_blind,
        'pot_size', h.pot_size,
        'rake_amount', h.rake_amount,
        'bbj_amount', h.bbj_amount,
        'button_seat', h.button_seat,
        'started_at', h.started_at,
        'created_at', h.created_at,
        'ended_at', h.ended_at,
        'community_cards', h.community_cards,
        'community_cards2', h.community_cards2,
        'community_cards3', h.community_cards3,
        'rit_boards', h.rit_boards,
        'players', h.players,
        'actions', COALESCE(
          (SELECT jsonb_agg(
             CASE WHEN jsonb_typeof(a) = 'object'
                  THEN a - 'publicNode' - 'observationIdentity'
                  ELSE a END
           )
           FROM jsonb_array_elements(COALESCE(h.actions, '[]'::jsonb)) a),
          '[]'::jsonb
        ),
        'winners', h.winners,
        'winners_by_board', h.winners_by_board,
        'hole_cards', h.hole_cards,
        'showdown', h.showdown,
        'pots', h.pots,
        'bomb_pot', h.bomb_pot,
        'kill_pot', h.kill_pot
      )
      FROM public.hand_history h
      WHERE h.id = $1
    $q$ INTO v_hand_row USING k.hand_id;

    IF v_hand_row IS NOT NULL THEN
      IF to_regclass('public.ca_hand_facts') IS NOT NULL THEN
        EXECUTE $q$
          SELECT COALESCE(jsonb_object_agg(f.user_id::text, f.hole_cards), '{}'::jsonb)
            FROM public.ca_hand_facts f
           WHERE f.hand_id = $1
             AND f.hole_cards IS NOT NULL
             AND jsonb_typeof(f.hole_cards) = 'array'
             AND jsonb_array_length(f.hole_cards) > 0
        $q$ INTO v_private_holes USING k.hand_id;
      END IF;

      IF to_regclass('public.hand_discards') IS NOT NULL
         AND NULLIF(v_hand_row->>'table_id', '') IS NOT NULL
         AND NULLIF(v_hand_row->>'hand_number', '') IS NOT NULL THEN
        EXECUTE $q$
          SELECT COALESCE(jsonb_object_agg(d.user_id::text, d.discarded_card), '{}'::jsonb)
            FROM public.hand_discards d
           WHERE d.table_id = $1
             AND d.hand_number = $2
             AND d.discarded_card IS NOT NULL
        $q$ INTO v_discards
        USING (v_hand_row->>'table_id')::uuid, (v_hand_row->>'hand_number')::bigint;
      END IF;

      v_hand_replay := jsonb_build_object(
        'row', v_hand_row,
        'private_hole_cards', COALESCE(v_private_holes, '{}'::jsonb),
        'discarded_cards', COALESCE(v_discards, '{}'::jsonb)
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'case_id', k.id,
    'hand_id', k.hand_id,
    'club_id', k.club_id,
    'club_name', (SELECT name FROM public.clubs WHERE id = k.club_id),
    'table_name', (SELECT t.name FROM public.tables t WHERE t.id = NULLIF(k.evidence->'accepted_request'->>'table', '')::uuid),
    'loser_id', k.source_user_id,
    'loser', (SELECT username FROM public.profiles WHERE id = k.source_user_id),
    'winner_id', k.recipient_id,
    'winner', (SELECT username FROM public.profiles WHERE id = k.recipient_id),
    'amount', k.amount,
    'promo_before', (k.evidence->>'source_principal_before')::numeric,
    'promo_lost', (k.evidence->>'source_principal_lost')::numeric,
    'held', public.fn_ca_chip_dump_held_by(k.id, NULL),
    'created_at', k.created_at,
    'status', CASE WHEN r.case_id IS NOT NULL THEN 'released' WHEN c.case_id IS NOT NULL THEN 'confirmed' ELSE 'pending' END,
    'decided_at', COALESCE(r.reviewed_at, c.confirmed_at),
    'association', public.fn_ca_chip_dump_player_association(k.club_id, k.source_user_id, k.recipient_id),
    'hand_replay', v_hand_replay,
    -- Hands these two played against each other that also moved promo chips.
    'between_them', (
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'case_id', o.id,
            'created_at', o.created_at,
            'loser_id', o.source_user_id,
            'amount', o.amount
          ) ORDER BY o.created_at DESC
        ),
        '[]'::jsonb
      )
      FROM (
        SELECT * FROM public.ca_promo_integrity_cases o1
         WHERE o1.id <> k.id
           AND o1.amount > 0
           AND o1.created_at > k.created_at - interval '30 days'
           AND ((o1.source_user_id = k.source_user_id AND o1.recipient_id = k.recipient_id)
             OR (o1.source_user_id = k.recipient_id AND o1.recipient_id = k.source_user_id))
         ORDER BY o1.created_at DESC
         LIMIT 10
      ) o
    )
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_chip_dump_review(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_chip_dump_review(uuid) TO authenticated, service_role;

-- Enrich already-delivered open undecided chip dump alerts so the owner's
-- active Messenger thread immediately shows the Friends and Referrals check.
WITH open_delivered AS MATERIALIZED (
  SELECT a.case_id, a.message_id, public.fn_ca_chip_dump_alert_message(a.case_id) AS msg
    FROM public.ca_chip_dump_alerts a
   WHERE a.status = 'delivered'
     AND a.message_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id = a.case_id)
     AND NOT EXISTS (SELECT 1 FROM public.ca_chip_dump_confirmations c WHERE c.case_id = a.case_id)
)
UPDATE public.social_messages m
   SET content = od.msg->>'content',
       media_metadata = od.msg->'metadata'
  FROM open_delivered od
 WHERE m.id = od.message_id
   AND od.msg IS NOT NULL;

-- @probe-for: public.fn_ca_chip_dump_player_association
-- @probe-for: public.fn_ca_chip_dump_alert_message
-- @probe-for: public.fn_ca_chip_dump_alert_send
-- @probe-for: public.fn_ca_chip_dump_review
DO $probe$
DECLARE
  v_assoc jsonb;
BEGIN
  v_assoc := public.fn_ca_chip_dump_player_association(gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
  IF (v_assoc->>'associated')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe_random_players_must_not_associate';
  END IF;
  IF public.fn_ca_chip_dump_alert_message(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'probe_missing_case_message_must_be_null';
  END IF;
  PERFORM public.fn_ca_chip_dump_alert_message(a.case_id)
    FROM public.ca_chip_dump_alerts a LIMIT 1;
  PERFORM public.fn_ca_chip_dump_review(gen_random_uuid());
  BEGIN
    PERFORM public.fn_ca_chip_dump_alert_send(gen_random_uuid());
    RAISE EXCEPTION 'probe_send_accepted_missing_case';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'chip_dump_alert_missing' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
