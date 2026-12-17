-- @live-proof: commander_merge_duplicate_members uses action_category = 'admin' (valid CHECK value) with metadata.category_detail = 'compliance'
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.commander_merge_duplicate_members(
  p_venue_id integer,
  p_source_id uuid,
  p_target_id uuid,
  p_actor_staff_id uuid,
  p_actor_name text,
  p_merge_reason text,
  p_target_patch jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_src public.commander_members%rowtype;
  v_tgt public.commander_members%rowtype;
  v_updated public.commander_members%rowtype;
  v_clean_reason text := nullif(trim(coalesce(p_merge_reason, '')), '');
  v_patch jsonb := coalesce(p_target_patch, '{}'::jsonb);
  v_src_active_sessions integer := 0;
  v_tgt_active_sessions integer := 0;
  v_merged_status text;
  v_merged_active boolean;
  v_merged_expires timestamptz;
  v_merged_expires_at timestamptz;
  v_merged_last_visit timestamptz;
  v_merged_user_id uuid;
  v_merged_prev_qrs text[];
  v_merged_notes text;
  v_row_count integer;
  v_moved jsonb := '{}'::jsonb;
  v_src_comp public.commander_comp_balances%rowtype;
  v_tgt_comp public.commander_comp_balances%rowtype;
BEGIN
  IF p_venue_id IS NULL OR p_source_id IS NULL OR p_target_id IS NULL OR p_actor_staff_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Venue, Source Member, Target Member, And Staff Actor Are Required';
  END IF;
  IF p_source_id = p_target_id THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Cannot Merge A Member Record Into Itself';
  END IF;
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A Merge Reason Of At Least 3 Characters Is Required';
  END IF;

  PERFORM 1
  FROM public.commander_members
  WHERE venue_id = p_venue_id AND id IN (p_source_id, p_target_id)
  ORDER BY id ASC
  FOR UPDATE;

  SELECT * INTO v_src FROM public.commander_members WHERE id = p_source_id AND venue_id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Source Member Record Not Found At This Venue';
  END IF;

  SELECT * INTO v_tgt FROM public.commander_members WHERE id = p_target_id AND venue_id = p_venue_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Target Member Record Not Found At This Venue';
  END IF;

  IF coalesce(v_src.notes, '') ILIKE '%[LAWFUL-ERASURE-TOMBSTONE:%'
     OR coalesce(v_tgt.notes, '') ILIKE '%[LAWFUL-ERASURE-TOMBSTONE:%' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Lawfully Erased Member Records Cannot Be Merged';
  END IF;

  IF v_src.user_id IS NOT NULL AND v_tgt.user_id IS NOT NULL AND v_src.user_id <> v_tgt.user_id THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Both Members Are Linked To Different Smarter.Poker Accounts. Unlink One Before Merging.';
  END IF;

  SELECT count(*) INTO v_src_active_sessions
  FROM public.commander_table_sessions
  WHERE venue_id = p_venue_id AND member_id = p_source_id AND status IN ('active', 'paused');

  SELECT count(*) INTO v_tgt_active_sessions
  FROM public.commander_table_sessions
  WHERE venue_id = p_venue_id AND member_id = p_target_id AND status IN ('active', 'paused');

  IF v_src_active_sessions > 0 AND v_tgt_active_sessions > 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Both Members Have Active Table Sessions. Close One Session Before Merging.';
  END IF;

  IF lower(coalesce(v_src.membership_status, '')) = 'banned' OR lower(coalesce(v_tgt.membership_status, '')) = 'banned' THEN
    v_merged_status := 'banned';
    v_merged_active := false;
  ELSIF lower(coalesce(v_src.membership_status, '')) = 'suspended' OR lower(coalesce(v_tgt.membership_status, '')) = 'suspended' THEN
    v_merged_status := 'suspended';
    v_merged_active := false;
  ELSIF lower(coalesce(v_tgt.membership_status, '')) = 'active' OR lower(coalesce(v_src.membership_status, '')) = 'active' THEN
    v_merged_status := 'active';
    v_merged_active := true;
  ELSE
    v_merged_status := coalesce(nullif(v_tgt.membership_status, ''), nullif(v_src.membership_status, ''), 'expired');
    v_merged_active := coalesce(v_tgt.membership_active, false) OR coalesce(v_src.membership_active, false);
  END IF;

  v_merged_expires := GREATEST(v_tgt.membership_expires, v_src.membership_expires);
  v_merged_expires_at := GREATEST(v_tgt.membership_expires_at, v_src.membership_expires_at, v_merged_expires);
  v_merged_last_visit := GREATEST(v_tgt.last_visit, v_src.last_visit);
  v_merged_user_id := coalesce(v_tgt.user_id, v_src.user_id);

  SELECT coalesce(array_agg(DISTINCT q) FILTER (WHERE q IS NOT NULL AND length(trim(q)) > 0), ARRAY[]::text[])
  INTO v_merged_prev_qrs
  FROM unnest(
    coalesce(v_tgt.previous_qr_codes, ARRAY[]::text[])
    || coalesce(v_src.previous_qr_codes, ARRAY[]::text[])
    || CASE WHEN v_src.qr_code IS NOT NULL AND v_src.qr_code <> coalesce(v_tgt.qr_code, '') THEN ARRAY[v_src.qr_code] ELSE ARRAY[]::text[] END
  ) AS q;

  v_merged_notes := trim(concat_ws(E'\n',
    nullif(trim(coalesce(v_tgt.notes, '')), ''),
    CASE WHEN nullif(trim(coalesce(v_src.notes, '')), '') IS NOT NULL
         THEN format('[MERGED_FROM:%s] %s', coalesce(v_src.member_number, v_src.id::text), trim(v_src.notes))
         ELSE NULL END
  ));

  UPDATE public.commander_member_comp_log SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('comp_log', v_row_count);

  UPDATE public.commander_member_invites SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('invites', v_row_count);

  UPDATE public.commander_player_reputation SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_player_reputation SET player_id = p_target_id WHERE venue_id = p_venue_id AND player_id = p_source_id;

  UPDATE public.commander_reward_point_adjustments SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_reward_tier_events SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;

  UPDATE public.commander_self_exclusions SET member_id = p_target_id WHERE member_id = p_source_id;
  UPDATE public.commander_self_exclusions SET player_id = p_target_id WHERE player_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('self_exclusions', v_row_count);

  UPDATE public.commander_spending_limits SET member_id = p_target_id WHERE member_id = p_source_id;
  UPDATE public.commander_spending_limits SET player_id = p_target_id WHERE player_id = p_source_id;

  UPDATE public.commander_cashier_memberships SET member_id = p_target_id WHERE member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('cashier_memberships', v_row_count);

  UPDATE public.commander_card_time_receipts SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('card_time_receipts', v_row_count);

  UPDATE public.commander_table_sessions SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('table_sessions', v_row_count);

  UPDATE public.commander_table_seats SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;

  UPDATE public.commander_checkins SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('checkins', v_row_count);

  UPDATE public.commander_time_purchases SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_player_boxes SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_satellite_tickets SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_reward_seat_intervals SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_activity_log SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;
  UPDATE public.commander_staff SET member_id = p_target_id WHERE venue_id = p_venue_id AND member_id = p_source_id;

  UPDATE public.commander_cash_transactions
  SET notes = replace(notes, '[MEMBER:' || p_source_id::text || ']', '[MEMBER:' || p_target_id::text || ']')
  WHERE venue_id = p_venue_id AND notes LIKE '%[MEMBER:' || p_source_id::text || ']%';
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_moved := v_moved || jsonb_build_object('cash_transactions_retagged', v_row_count);

  UPDATE public.commander_club_announcements
  SET target_member_ids = (
    SELECT array_agg(DISTINCT elem) FROM unnest(array_replace(target_member_ids, p_source_id, p_target_id)) AS elem
  )
  WHERE venue_id = p_venue_id AND target_member_ids @> ARRAY[p_source_id];

  SELECT * INTO v_src_comp FROM public.commander_comp_balances WHERE venue_id = p_venue_id AND player_id = p_source_id FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO v_tgt_comp FROM public.commander_comp_balances WHERE venue_id = p_venue_id AND player_id = p_target_id FOR UPDATE;
    IF FOUND THEN
      UPDATE public.commander_comp_balances
      SET current_balance = coalesce(v_tgt_comp.current_balance, 0) + coalesce(v_src_comp.current_balance, 0),
          lifetime_earned = coalesce(v_tgt_comp.lifetime_earned, 0) + coalesce(v_src_comp.lifetime_earned, 0),
          lifetime_redeemed = coalesce(v_tgt_comp.lifetime_redeemed, 0) + coalesce(v_src_comp.lifetime_redeemed, 0),
          lifetime_expired = coalesce(v_tgt_comp.lifetime_expired, 0) + coalesce(v_src_comp.lifetime_expired, 0),
          lifetime_adjusted = coalesce(v_tgt_comp.lifetime_adjusted, 0) + coalesce(v_src_comp.lifetime_adjusted, 0),
          last_earned_at = GREATEST(v_tgt_comp.last_earned_at, v_src_comp.last_earned_at),
          last_redeemed_at = GREATEST(v_tgt_comp.last_redeemed_at, v_src_comp.last_redeemed_at),
          is_frozen = coalesce(v_tgt_comp.is_frozen, false) OR coalesce(v_src_comp.is_frozen, false),
          updated_at = now()
      WHERE id = v_tgt_comp.id;
      DELETE FROM public.commander_comp_balances WHERE id = v_src_comp.id;
    ELSE
      UPDATE public.commander_comp_balances SET player_id = p_target_id, updated_at = now() WHERE id = v_src_comp.id;
    END IF;
  END IF;

  IF to_regclass('public.commander_leaderboard_entries') IS NOT NULL THEN
    DELETE FROM public.commander_leaderboard_entries s
    WHERE s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_leaderboard_entries t WHERE t.leaderboard_id = s.leaderboard_id AND t.player_id = p_target_id);
    UPDATE public.commander_leaderboard_entries SET player_id = p_target_id WHERE player_id = p_source_id;
    UPDATE public.commander_leaderboard_entries SET member_id = p_target_id WHERE member_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_league_standings') IS NOT NULL THEN
    UPDATE public.commander_league_standings SET member_id = p_target_id WHERE member_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_league_event_results') IS NOT NULL THEN
    UPDATE public.commander_league_event_results SET member_id = p_target_id WHERE member_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_freeroll_qualifications') IS NOT NULL THEN
    DELETE FROM public.commander_freeroll_qualifications s
    WHERE s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_freeroll_qualifications t WHERE t.freeroll_id = s.freeroll_id AND t.player_id = p_target_id);
    UPDATE public.commander_freeroll_qualifications SET player_id = p_target_id WHERE player_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_player_stats') IS NOT NULL THEN
    DELETE FROM public.commander_player_stats s
    WHERE s.venue_id = p_venue_id AND s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_player_stats t WHERE t.venue_id = p_venue_id AND t.player_id = p_target_id);
    UPDATE public.commander_player_stats SET player_id = p_target_id WHERE venue_id = p_venue_id AND player_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_player_preferences') IS NOT NULL THEN
    DELETE FROM public.commander_player_preferences s
    WHERE s.venue_id = p_venue_id AND s.player_id = p_source_id
      AND EXISTS (SELECT 1 FROM public.commander_player_preferences t WHERE t.venue_id = p_venue_id AND t.player_id = p_target_id);
    UPDATE public.commander_player_preferences SET player_id = p_target_id WHERE venue_id = p_venue_id AND player_id = p_source_id;
  END IF;

  IF to_regclass('public.commander_sister_exclusion_hashes') IS NOT NULL THEN
    UPDATE public.commander_sister_exclusion_hashes SET member_id = p_target_id WHERE source_venue_id = p_venue_id AND member_id = p_source_id;
  END IF;

  DELETE FROM public.commander_members WHERE id = p_source_id AND venue_id = p_venue_id;

  UPDATE public.commander_members
  SET
    email = coalesce(nullif(trim(v_tgt.email), ''), nullif(trim(v_src.email), '')),
    phone = coalesce(nullif(trim(v_tgt.phone), ''), nullif(trim(v_src.phone), '')),
    date_of_birth = coalesce(v_tgt.date_of_birth, v_src.date_of_birth),
    id_type = coalesce(nullif(trim(v_tgt.id_type), ''), nullif(trim(v_src.id_type), '')),
    id_number = coalesce(nullif(trim(v_tgt.id_number), ''), nullif(trim(v_src.id_number), '')),
    id_state = coalesce(nullif(trim(v_tgt.id_state), ''), nullif(trim(v_src.id_state), '')),
    id_expiry = GREATEST(v_tgt.id_expiry, v_src.id_expiry),
    photo_url = coalesce(nullif(trim(v_tgt.photo_url), ''), nullif(trim(v_src.photo_url), '')),
    address = coalesce(v_tgt.address, v_src.address),
    user_id = v_merged_user_id,
    membership_status = v_merged_status,
    membership_active = v_merged_active,
    membership_tier = CASE
      WHEN lower(coalesce(v_tgt.membership_tier, '')) IN ('', 'standard') AND lower(coalesce(v_src.membership_tier, '')) NOT IN ('', 'standard')
      THEN v_src.membership_tier
      ELSE v_tgt.membership_tier
    END,
    membership_expires = v_merged_expires,
    membership_expires_at = v_merged_expires_at,
    time_balance_minutes = coalesce(v_tgt.time_balance_minutes, 0) + coalesce(v_src.time_balance_minutes, 0),
    comp_balance = coalesce(v_tgt.comp_balance, 0) + coalesce(v_src.comp_balance, 0),
    comp_lifetime_earned = coalesce(v_tgt.comp_lifetime_earned, 0) + coalesce(v_src.comp_lifetime_earned, 0),
    comp_lifetime_redeemed = coalesce(v_tgt.comp_lifetime_redeemed, 0) + coalesce(v_src.comp_lifetime_redeemed, 0),
    total_visits = coalesce(v_tgt.total_visits, 0) + coalesce(v_src.total_visits, 0),
    total_hours_played = coalesce(v_tgt.total_hours_played, 0) + coalesce(v_src.total_hours_played, 0),
    last_visit = v_merged_last_visit,
    previous_qr_codes = v_merged_prev_qrs,
    notes = nullif(v_merged_notes, ''),
    waiver_signed_at = coalesce(v_tgt.waiver_signed_at, v_src.waiver_signed_at),
    waiver_version = coalesce(nullif(trim(v_tgt.waiver_version), ''), nullif(trim(v_src.waiver_version), '')),
    waiver_signer_name = coalesce(nullif(trim(v_tgt.waiver_signer_name), ''), nullif(trim(v_src.waiver_signer_name), '')),
    id_front_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_front_storage_path', '')), ''), v_tgt.id_front_storage_path),
    id_back_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'id_back_storage_path', '')), ''), v_tgt.id_back_storage_path),
    waiver_signature_storage_path = coalesce(nullif(trim(coalesce(v_patch->>'waiver_signature_storage_path', '')), ''), v_tgt.waiver_signature_storage_path),
    id_images_captured_at = GREATEST(v_tgt.id_images_captured_at, v_src.id_images_captured_at),
    last_edited_by = nullif(trim(coalesce(p_actor_name, '')), ''),
    last_edited_by_staff_id = p_actor_staff_id,
    last_edited_at = now(),
    updated_at = now()
  WHERE id = p_target_id AND venue_id = p_venue_id
  RETURNING * INTO v_updated;

  -- Record immutable compliance audit trail entry using valid CHECK action_category ('admin') + metadata.category_detail.
  INSERT INTO public.commander_audit_logs (
    venue_id,
    staff_id,
    actor_type,
    actor_name,
    action,
    action_category,
    target_type,
    target_id,
    target_name,
    changes,
    metadata,
    status
  ) VALUES (
    p_venue_id,
    p_actor_staff_id,
    'staff',
    coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
    'member_merged',
    'admin',
    'member',
    p_target_id::text,
    trim(concat_ws(' ', v_updated.first_name, v_updated.last_name)),
    jsonb_build_object(
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'target_member_id', p_target_id,
      'target_member_number', v_updated.member_number,
      'reason', v_clean_reason,
      'added_time_minutes', coalesce(v_src.time_balance_minutes, 0),
      'added_comp_balance', coalesce(v_src.comp_balance, 0),
      'added_visits', coalesce(v_src.total_visits, 0),
      'merged_status', v_merged_status,
      'moved', v_moved
    ),
    jsonb_build_object(
      'actor_name', coalesce(nullif(trim(coalesce(p_actor_name, '')), ''), 'Supervisor'),
      'category_detail', 'compliance',
      'source_member_id', p_source_id,
      'source_member_number', v_src.member_number,
      'reason', v_clean_reason
    ),
    'success'
  );

  RETURN jsonb_build_object(
    'merged', true,
    'target_member', to_jsonb(v_updated),
    'deleted_source_id', p_source_id,
    'source_member_number', v_src.member_number,
    'moved', v_moved
  );
END $$;

REVOKE ALL ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_merge_duplicate_members(integer, uuid, uuid, uuid, text, text, jsonb) TO service_role;
