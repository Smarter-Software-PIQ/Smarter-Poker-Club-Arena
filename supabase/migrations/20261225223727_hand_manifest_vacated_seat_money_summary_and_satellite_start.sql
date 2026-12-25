-- 20261225223727_hand_manifest_vacated_seat_money_summary_and_satellite_start.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- HARD-CODED ROOT-CAUSE FIXES (2026-12-25):
--   1. public.fn_cash_capture_hand_manifest(uuid, bigint, jsonb, text, uuid) &
--      smarter_private.original_inventory_proof_sources_match():
--      Distinguishes a vacated/replaced chair (NOT FOUND on table_seats WHERE
--      left_at IS NULL -> seat_vacated = true, occupancy_id recorded in both
--      issues and vacated_occupancies) from an in-seat stack change (FOUND with
--      s.stack IS DISTINCT FROM v_before -> seat_vacated = false, stack_changed = true).
--      Both fresh capture and idempotent retry return vacated_occupancies so the
--      engine aborts dealHand before HandController creation whenever a seat was
--      vacated before deal, eliminating cashout/move pre-deal races that caused
--      ServerTableEngine.authoritative_hand_semantic_refusal. Moves the matching
--      pin in smarter_private.original_inventory_proof_sources_match() atomically.
--   2. smarter_private.reliability_owner_money_summary(timestamptz):
--      Eliminates duplicate "(<alertname>)" printing when i.title already names
--      i.alertname, adds terminal sentence punctuation to every incident line so
--      Messenger newline collapse cannot fuse lines, and replaces the hardcoded
--      "Agents hold every handoff and are working them." footer with live claim
--      and recovery counts from reliability_incidents and reliability_incident_claims.
--   3. public.trg_capture_satellite_economics_on_start():
--      Aligns start-time seat-funding validation with fn_ca_fund_overlay_on_lock()
--      (20261114161610): satellites with a post-start entry period (late_reg_levels
--      or rebuy_levels > 0, late_reg_mins > 0, is_rebuy, is_reentry, or
--      add_on_available) start with funded_source_pool = NULL when prize_pool <
--      promised_seat_value and fund their guaranteed seats at entry close, unblocking
--      stuck live MTT 4522f699 ("Satellite Into Sunday 200 Deep Stack"). Immediate-close
--      satellites still enforce funded_source_pool >= promised_seat_value at start.
--   4. public.fn_apply_prize_guarantee(uuid, text),
--      public.fn_ca_fund_satellite_seats_at_close_locked(uuid),
--      public.fn_settle_satellite_tournament(uuid, uuid):
--      Admits 'engine.fn_settle_satellite_tournament' alongside the other two
--      terminal settlement authorities, honors ca.guarantee_entry_period_ended in
--      fn_ca_fund_satellite_seats_at_close_locked, and atomically locks and
--      finalizes/funds an unfinalized entry_open satellite when it finishes early
--      down to one lone survivor.
--   5. public.fn_overlay_at_risk(uuid):
--      Includes MTT ('mtt-v1', 'mtt-v2') guaranteed-seat satellites (satellite_seats > 0)
--      at GREATEST(guaranteed_prize, satellite_seats * (target.buy_in_amount + target.buy_in_fee)).
--   6. public.fn_ca_a_real_alert_reaches_the_owner():
--      Ensures terminal punctuation before "N more of this kind since the last alert."
--      on both the notification bell and Messenger, and attributes single-overdue-MTT
--      TournamentNeverStarted pages to the exact overdue tournament_id and URL.
--
-- @live-proof: (SELECT smarter_private.original_inventory_proof_sources_match() IS TRUE AND bool_and((p.sig, md5(pg_get_functiondef(p.sig::regprocedure))) = (p.sig, p.expected)) FROM (VALUES ('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)', 'e20fd0c2bab9d2867c4e9505089a8b56'), ('smarter_private.original_inventory_proof_sources_match()', '0d4e1c0c2fdbc107a35bff8dcdbe3879'), ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', 'd09515a765b54f2ddc3df51bdccfa34d'), ('public.trg_capture_satellite_economics_on_start()', '2f4ee3c11a63b27665c9fe4a0204bc29'), ('public.fn_apply_prize_guarantee(uuid,text)', '74a00d8543096a8237be11275148796c'), ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'f461522730a36affc6a6244c107336e9'), ('public.fn_settle_satellite_tournament(uuid,uuid)', 'a67799d9bfcb8ce412a4ac9c8e57278b'), ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df'), ('public.fn_ca_a_real_alert_reaches_the_owner()', '53a6373778312973a76c6f234f538c26')) AS p(sig, expected))

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
DECLARE
  r record;
  v_actual text;
BEGIN
  FOR r IN
    SELECT *
    FROM (VALUES
      ('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)', '762527d29ffb4de1b4f6b375c61018f5'),
      ('smarter_private.original_inventory_proof_sources_match()', '42c261945f2b137a285ff3cfd57894ab'),
      ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', 'f82fda71dcc81d5a28e697a4059ab897'),
      ('public.trg_capture_satellite_economics_on_start()', '9a39bb425387ade0232c76f78267d598'),
      ('public.fn_apply_prize_guarantee(uuid,text)', 'e4af2ae76eff01e45cb80729e2e3ac46'),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', '88abb3b6e51ef1b753e295dd07b24caa'),
      ('public.fn_settle_satellite_tournament(uuid,uuid)', '5537ad0729a9a2cd9d14c961de5fcee2'),
      ('public.fn_overlay_at_risk(uuid)', 'c67cf06323b076c2daa51c8aec66c7b2'),
      ('public.fn_ca_a_real_alert_reaches_the_owner()', '81ff25ad9fdfe8ea86e5374859fe50c9')
    ) AS t(sig, expected)
  LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    IF v_actual IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'ROOT_HARDENING_20261225_PREIMAGE_DRIFT: % expected %, got %',
        r.sig, r.expected, v_actual
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- 1. Cash hand manifest pre-deal seat-presence gate + original inventory pin
CREATE OR REPLACE FUNCTION public.fn_cash_capture_hand_manifest(p_table_id uuid, p_hand_number bigint, p_participants jsonb, p_instance_id text, p_lease_generation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t public.tables%ROWTYPE; h public.clubs%ROWTYPE; s public.table_seats%ROWTYPE;
 prior public.cash_hand_participant_manifests%ROWTYPE;
 x jsonb; v_users uuid[]:=ARRAY[]::uuid[]; v_occupancies uuid[]:=ARRAY[]::uuid[];
 v_vacated_occupancies uuid[]:=ARRAY[]::uuid[]; v_seat_found boolean;
 v_roster jsonb:='[]'; v_request jsonb; v_scope jsonb; v_issues jsonb:='[]';
 v_lineage jsonb; v_funding jsonb; v_initial integer; v_accounts integer; v_id uuid; v_user uuid;
 v_seat uuid; v_occupancy uuid; v_join timestamptz; v_before numeric; v_complete boolean:=true; v_chairs jsonb:='[]';
 v_state text; v_msg text;
BEGIN
 BEGIN
 IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'Engine authority required' USING ERRCODE='42501'; END IF;
 IF p_table_id IS NULL OR p_hand_number IS NULL OR p_hand_number<1000000
 OR jsonb_typeof(p_participants) IS DISTINCT FROM 'array' OR jsonb_array_length(p_participants)<2
 OR jsonb_array_length(p_participants)>10 OR p_instance_id IS NULL OR p_lease_generation IS NULL THEN
  RAISE EXCEPTION 'Invalid original cash manifest' USING ERRCODE='22023'; END IF;
 PERFORM 1 FROM public.engine_table_leases l WHERE l.table_id=p_table_id
  AND l.instance_id=p_instance_id AND l.lease_generation=p_lease_generation AND l.protocol_version=2
  AND l.heartbeat_at>=clock_timestamp()-make_interval(secs=>public.fn_engine_lease_stale_seconds()) FOR KEY SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Original cash manifest lease stale' USING ERRCODE='55000'; END IF;
 SELECT jsonb_agg(value ORDER BY value->>'user_id') INTO v_request FROM jsonb_array_elements(p_participants);
 SELECT * INTO prior FROM public.cash_hand_participant_manifests WHERE table_id=p_table_id AND hand_number=p_hand_number;
 IF FOUND THEN
  IF prior.request IS DISTINCT FROM v_request OR prior.lease_instance_id IS DISTINCT FROM p_instance_id
   OR prior.lease_generation IS DISTINCT FROM p_lease_generation THEN
   RAISE EXCEPTION 'Original cash manifest identity reused' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object(
   'version',1,
   'manifest_id',prior.id,
   'funding_provenance_complete',prior.funding_provenance_complete,
   'issues',prior.issues,
   'vacated_occupancies',COALESCE(
    (SELECT jsonb_agg((iss->>'occupancy_id')::uuid)
       FROM jsonb_array_elements(COALESCE(prior.issues,'[]'::jsonb)) AS prior_issues(iss)
      WHERE jsonb_typeof(iss)='object'
        AND (iss->>'seat_vacated')='true'
        AND (iss->>'occupancy_id') IS NOT NULL),
    '[]'::jsonb)
  );
 END IF;
 SELECT * INTO STRICT t FROM public.tables WHERE id=p_table_id FOR SHARE;
 IF t.tournament_id IS NOT NULL THEN RAISE EXCEPTION 'Tournament chips are not cash provenance' USING ERRCODE='22023'; END IF;
 SELECT * INTO h FROM public.clubs WHERE id=t.club_id;
 v_scope:=jsonb_build_object('host_club_id',t.club_id,'game_union_id',CASE WHEN t.is_private THEN NULL ELSE t.union_id END,
  'is_private',t.is_private,'tournament_id',t.tournament_id,'asset',h.asset,'unit_scale',2);
 IF h.id IS NULL OR h.asset IS DISTINCT FROM 'chips' OR t.is_private IS NULL
  OR (NOT t.is_private AND t.union_id IS NULL) THEN
  v_issues:=v_issues||'"game_asset_or_union_scope_unproven"'::jsonb; v_complete:=false; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(v_request) LOOP
  v_user:=(x->>'user_id')::uuid; v_seat:=(x->>'seat_id')::uuid;
  v_occupancy:=(x->>'occupancy_id')::uuid; v_join:=(x->>'seat_joined_at')::timestamptz;
  v_before:=(x->>'stack_before')::numeric;
  IF v_user IS NULL OR v_seat IS NULL OR v_occupancy IS NULL OR v_join IS NULL
   OR NOT isfinite(v_join) OR v_user=ANY(v_users) OR v_occupancy=ANY(v_occupancies)
   OR jsonb_typeof(x->'is_horse') IS DISTINCT FROM 'boolean' OR jsonb_typeof(x->'stack_before') IS DISTINCT FROM 'number'
   OR v_before IS NULL OR v_before<0 OR v_before<>round(v_before,2)
   OR v_before::text IN ('NaN','Infinity','-Infinity') THEN
   RAISE EXCEPTION 'Invalid or duplicate cash participant' USING ERRCODE='22023'; END IF;
  v_users:=array_append(v_users,v_user); v_occupancies:=array_append(v_occupancies,v_occupancy);
  SELECT * INTO s FROM public.table_seats WHERE id=v_seat AND table_id=p_table_id AND user_id=v_user
   AND occupancy_id=v_occupancy AND joined_at=v_join AND left_at IS NULL FOR SHARE;
  v_seat_found:=FOUND;
  IF NOT v_seat_found THEN
   v_vacated_occupancies:=array_append(v_vacated_occupancies,v_occupancy);
   v_issues:=v_issues||jsonb_build_array(jsonb_build_object('reason','original_seat_or_starting_stack_unproven','user_id',v_user,'occupancy_id',v_occupancy,'seat_vacated',true));
   v_complete:=false;
  ELSIF s.stack IS DISTINCT FROM v_before THEN
   v_issues:=v_issues||jsonb_build_array(jsonb_build_object('reason','original_seat_or_starting_stack_unproven','user_id',v_user,'occupancy_id',v_occupancy,'seat_vacated',false,'stack_changed',true));
   v_complete:=false;
  END IF;
  -- The chair this player is dealt in, frozen with the hand (20261118).
  IF v_seat_found AND s.id=v_seat AND s.user_id=v_user AND s.occupancy_id=v_occupancy AND s.joined_at=v_join THEN
   v_chairs:=v_chairs||jsonb_build_array(jsonb_build_object('u',v_user,'s',v_seat,'o',v_occupancy,'j',v_join,'c',s.club_id));
  END IF;
  v_lineage:=public.fn_cash_original_funding_lineage(v_user,p_table_id,v_seat,v_occupancy,v_join,clock_timestamp(),false);
  v_funding:=v_lineage->'funding_receipts';
  SELECT count(*) FILTER(WHERE smarter_private.cash_initial_funding_receipt(f.id) IS TRUE),count(DISTINCT (f.funding_club_id,f.funding_union_id,f.asset))
   INTO v_initial,v_accounts FROM jsonb_array_elements(v_funding) ref
   JOIN public.cash_participant_funding_receipts f ON f.id=(ref->>'id')::uuid;
  IF v_lineage->'issues'<>'[]'::jsonb THEN
   v_issues:=v_issues||jsonb_build_array(jsonb_build_object('reason','original_cash_move_lineage_unproven','user_id',v_user,'details',v_lineage->'issues'));
   v_complete:=false;
  END IF;
  IF v_initial<>1 OR v_accounts<>1 THEN
   v_issues:=v_issues||jsonb_build_array(jsonb_build_object('reason',CASE WHEN v_initial<>1 THEN 'original_admission_funding_missing' ELSE 'mixed_funding_account_ownership_unproven' END,'user_id',v_user));
   v_complete:=false;
  END IF;
  IF EXISTS(SELECT 1 FROM public.cash_participant_funding_receipts f
    LEFT JOIN public.cash_funding_application_receipts a ON a.funding_receipt_id=f.id
    WHERE f.id IN(SELECT (ref->>'id')::uuid FROM jsonb_array_elements(v_funding) ref) AND f.pending_addon_id IS NOT NULL
     AND (a.pending_addon_id IS NULL OR (a.applied>0 AND a.applied_occupancy_id IS DISTINCT FROM f.occupancy_id))) THEN
   v_issues:=v_issues||jsonb_build_array(jsonb_build_object('reason','pending_funding_application_unproven','user_id',v_user));
   v_complete:=false;
  END IF;
  v_roster:=v_roster||jsonb_build_array(jsonb_build_object('user_id',v_user,'seat_id',v_seat,
   'seat_joined_at',x->>'seat_joined_at','occupancy_id',v_occupancy,'stack_before',v_before,
   'is_horse',(x->>'is_horse')::boolean,'funding_receipts',v_funding,'funding_lineage',v_lineage));
 END LOOP;
 INSERT INTO public.cash_hand_participant_manifests(table_id,hand_number,lease_instance_id,lease_generation,
  request,game_scope,participants,issues,funding_provenance_complete)
 VALUES(p_table_id,p_hand_number,p_instance_id,p_lease_generation,v_request,v_scope,v_roster,v_issues,v_complete)
 RETURNING id INTO v_id;
 INSERT INTO smarter_private.cash_hand_chair_clubs(table_id,hand_number,user_id,seat_id,occupancy_id,seat_joined_at,club_id)
 SELECT p_table_id,p_hand_number,(chair->>'u')::uuid,(chair->>'s')::uuid,(chair->>'o')::uuid,(chair->>'j')::timestamptz,(chair->>'c')::uuid
   FROM jsonb_array_elements(v_chairs) AS chairs(chair)
 ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('version',1,'manifest_id',v_id,'funding_provenance_complete',v_complete,'issues',v_issues,'vacated_occupancies',to_jsonb(v_vacated_occupancies));
 EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_state=RETURNED_SQLSTATE, v_msg=MESSAGE_TEXT;
  -- This function's own refusals of a request, and transient states the
  -- engine retries (serialization, lock, timeout, resources, connection),
  -- raise exactly as before.
  IF v_msg IN ('Engine authority required','Invalid original cash manifest',
               'Original cash manifest lease stale','Original cash manifest identity reused',
               'Invalid or duplicate cash participant','Tournament chips are not cash provenance')
     OR left(v_state,2) IN ('40','53','57','08') OR v_state IN ('40P01','40001','55P03','55006','57014','53300') THEN
   RAISE;
  END IF;
  -- Anything else is a defect in this function: name it at its source, once
  -- per distinct error while unresolved. The inner block has already rolled
  -- back this call's partial writes; the alert commits with the call.
  PERFORM pg_advisory_xact_lock(hashtext('fn_cash_capture_hand_manifest:refused'));
  IF NOT EXISTS(SELECT 1 FROM public.financial_alerts fa
                 WHERE fa.source='fn_cash_capture_hand_manifest' AND NOT fa.resolved
                   AND fa.context->>'sqlstate'=v_state AND fa.context->>'error'=v_msg) THEN
   INSERT INTO public.financial_alerts(severity,source,message,context)
   VALUES('critical','fn_cash_capture_hand_manifest',
     'The dealt manifest capture refused a cash hand ('||v_state||': '||left(v_msg,300)||'). Cash hands are dealt without their original manifest, so their union P&L provenance is uncertified until the function is fixed in code.',
     jsonb_build_object('sqlstate',v_state,'error',v_msg,'table_id',p_table_id,'hand_number',p_hand_number,'first_seen',clock_timestamp()));
  END IF;
  RETURN jsonb_build_object('version',0,'refused',true,'sqlstate',v_state,'error',v_msg);
 END;
END $function$;

ALTER FUNCTION public.fn_cash_capture_hand_manifest(uuid, bigint, jsonb, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_cash_capture_hand_manifest(uuid, bigint, jsonb, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_capture_hand_manifest(uuid, bigint, jsonb, text, uuid)
  TO service_role;

-- @probe-for: public.fn_cash_capture_hand_manifest
DO $probe_manifest$
DECLARE
  v_caught text := '';
BEGIN
  BEGIN
    PERFORM public.fn_cash_capture_hand_manifest(
      gen_random_uuid(),
      1000000,
      jsonb_build_array(
        jsonb_build_object('user_id', gen_random_uuid()),
        jsonb_build_object('user_id', gen_random_uuid())
      ),
      'probe-instance',
      gen_random_uuid()
    );
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_caught := SQLERRM;
  END;
  IF v_caught <> 'Original cash manifest lease stale' THEN
    RAISE EXCEPTION 'fn_cash_capture_hand_manifest probe expected lease refusal, got %', v_caught;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_manifest$;

CREATE OR REPLACE FUNCTION smarter_private.original_inventory_proof_sources_match()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT count(*)=69 AND bool_and(p.oid IS NOT NULL AND p.proowner='postgres'::regrole AND md5(pg_get_functiondef(p.oid)) IS NOT DISTINCT FROM x.body_md5)
 FROM(VALUES ('smarter_private.original_lightning_funding_owner_evidence(uuid,bigint,jsonb,jsonb)','b171ac61a57a9ce56c46a6529676c604'),('public.fn_union_pnl_inventory_state(timestamptz,timestamptz)','d77f5ad055ee433875efed7fd53bd25a'),('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)','8f1a9d4cf89a3d9e83b29ccf9678e206'),('public.fn_union_pnl_inventory_as_of(timestamptz)','85513ff85d2b37ad04b79f89e125f1aa'),('smarter_private.original_retirement_boundary_proof(jsonb,timestamptz,timestamptz)','56457798f46f7c06a32b0e52915740a0'),('smarter_private.original_paired_seat_restoration_proof(jsonb,jsonb,timestamptz,timestamptz)','ada80c7f667ca7dad36cf223c80c3a6a'),('smarter_private.original_closed_tournament_rails_proof(jsonb,timestamptz)','a9319182a566e9917353765c414a1aa1'),('smarter_private.original_closed_player_proof(jsonb,timestamptz,timestamptz)','a441c3abe887cc4528268e347916d236'),('smarter_private.original_continued_chair_proof(jsonb,timestamptz,timestamptz)','8876018a8370a99f4012696cb264c740'),('smarter_private.original_returned_cash_base_proof(jsonb,timestamptz,timestamptz)','7ed06b6ccded0d6eb2bc3357742e360d'),('smarter_private.original_erased_cash_base_proof(jsonb,timestamptz)','a2d5ac28a5f07929ed99d6e871dddfa2'),('smarter_private.original_inventory_source_ref_md5(jsonb)','81fba77f13564999931e8a7a47cbd609'),('smarter_private.original_inventory_finite_witness(bigint)','0ef0a8a5b9e85633cf4bf8b0cd15c8d7'),('smarter_private.original_inventory_finite_family_proof(text,jsonb,timestamptz,timestamptz)','dd7861e20f4c90567a704cb2625962b8'),('smarter_private.original_erased_cash_base_request(bigint,text)','1467e44cc7f7871b34eff07f7038019d'),('public.fn_union_pnl_satellite_seat_owner(uuid,uuid)','be9c6099623bde0cb2da8dba771d5f6a'),('public.fn_platform_frozen()','71895ca9011ff479c983f880ddeb3a86'),('public.fn_active_maintenance_release_boundary()','cfbf54996273ce2c33e29ebb8023520f'),('smarter_private.original_inventory_case_insert_guard()','d9bcabf711efa4c81c0ae7567897b722'),('smarter_private.original_inventory_certificate_insert_guard()','d4956b2b4c0a58bb5dc57b35e3e884ce'),('smarter_private.original_inventory_restoration_immutable()','6c939d278f5fad857bd97437dfaa5f4d'),('smarter_private.certify_original_inventory_restoration(bigint,timestamptz)','f5db14badd4a6b07c0f4b82e2ec5cb1e'),('smarter_private.inventory_restoration_issue_accepted(jsonb,timestamptz)','fdba882b3557f6ffd1cc29129773ff04'),('public.fn_union_pnl_boundary(uuid,timestamptz)','62c86dc034062e55790618be187d3eb4'),('public.fn_union_pnl_original_flow_evidence(uuid,timestamptz,timestamptz)','2076a899ef8457c82c315f170ad1af7c'),('public.fn_union_pnl_evidence_report(uuid,timestamptz,timestamptz)','da4afaa97b467e777507eb46f0e91819'),('smarter_private.inventory_basis_cache_read(text,boolean,text,uuid,timestamptz,timestamptz)','058d499ade9d0609f83cc07d551b7f35'),('smarter_private.inventory_basis_cache_write(text,text,uuid,timestamptz,timestamptz,jsonb)','2c3f0af276c29f33d09cdb7ecd86df6a'),('smarter_private.original_inventory_basis_generation()','58dc20e1ba380ccb9b9dee8809731d33'),('public.fn_accounting_close_certificate(text,uuid,timestamptz,timestamptz)','7b4a5f4572a45db069b6058899614021'),('public.fn_accounting_close_problem(text,uuid,timestamptz,timestamptz)','9667c8b8c5aa74bf2ad2c57fbfa3991d'),('public.fn_accounting_close_certify(text,uuid,timestamptz,timestamptz,jsonb)','58501728a93f9f4534dbf26d26aba63f'),('public.fn_union_pnl_inventory_as_of_admitted(timestamptz)','d65a33c20fb224c1dc2cc1ecb8168940'),('smarter_private.original_erased_cash_base_expected_hash(bigint)','afe5941dd7c4bbcccbfadc5d65a4f447'),('smarter_private.original_erased_cash_base_discharge_receipt(bigint,text)','f2c22efcfd9231094732ca82edff9101'),('smarter_private.original_erased_cash_base_discharge_evidence_valid(bigint,text,jsonb)','d4bc8b8d57c9037805a735bc1bb2be21'),('smarter_private.original_erased_cash_base_discharge(bigint,text)','f104a8a1b56061b7c638eeee04f253a2'),('smarter_private.original_erased_cash_receivables(uuid,timestamptz)','0c53bd1f7fd7d22117af340ee02769d6'),('smarter_private.original_erased_cash_discharge_returns(uuid,timestamptz,timestamptz)','2a41fe7ccedc2947cf3ab84cead2493c'),('smarter_private.original_restoration_cash_returns(uuid,timestamptz,timestamptz)','e7cecf308d34108e12c0006029c1a3fa'),('public.fn_union_week_start(timestamptz)','103f192a228084dad0e4268c36c82c4b'),('smarter_private.union_pnl_original_flow_evidence_window(uuid,timestamptz,timestamptz,timestamptz,timestamptz)','1d528589d67bd7d20885db648f5b929b'),('public.fn_union_pnl_week_bbj_stack_awards(uuid,timestamptz,timestamptz)','67a6f6b5eb143e96c43f8de870b374f6'),('public.fn_accounting_union_earned_plan_advance(uuid,timestamptz,timestamptz)','b621391c67b94655cb8d8bf22bec1def'),('smarter_private.original_treasury_witness_immutable()','f6326523741592230d149799b876e886'),('smarter_private.original_treasury_gift_evidence(uuid)','df84a641f40ee44d9db83e979398f9af'),('smarter_private.admit_original_treasury_gift(uuid)','07c857f67488e000ecbaf63e083c1c05'),('smarter_private.original_treasury_return_evidence(uuid)','3f2b8626b018cc5d22d9ebe9e6d3fb72'),('smarter_private.admit_original_treasury_return(uuid)','c51b45b085ac1a26f043711804ff8d00'),('smarter_private.cash_initial_funding_receipt(uuid)','e111dad7c0f5d5e3b74710053835caa4'),('smarter_private.original_treasury_participant_gift(jsonb,uuid,timestamptz)','2550e14ef15fd81cc1854b005a63c9a1'),('smarter_private.original_treasury_cash_outcome_evidence(jsonb)','12c94769bbcd6eb2c3349728cdc8512d'),('public.fn_horse_seat_from_treasury(uuid,uuid,integer,numeric,uuid)','4a7cee2cfecdf7a36446c169f754ccd0'),('public.fn_cash_record_original_funding(text,text,uuid,uuid,uuid,uuid,uuid,numeric,numeric,uuid)','6d6075585c4b97d42a33d2759a858c1d'),('public.fn_cash_original_funding_lineage(uuid,uuid,uuid,uuid,timestamptz,timestamptz,boolean)','8269577929892d8634e32dcfac08ff77'),('public.fn_pnl_cash_hand_evidence(uuid,bigint)','43820fe60b759bd93f6838f908122c96'),('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)','e20fd0c2bab9d2867c4e9505089a8b56'),('public.fn_cash_earning_club(uuid,uuid,uuid,uuid,uuid)','ed4a2a6db8fe3a14dcd1ec96f23269e3'),('public.fn_ca_cash_seat_club(uuid,uuid)','148f2246fc0ee3ab11cd86456765e419'),('public.fn_union_pnl_week_hand_lines(uuid,timestamptz,timestamptz,boolean)','9dee2921c7b956281be61a3eb9d7df6e'),('smarter_private.weekly_hand_parts_read(uuid,timestamptz,timestamptz,text,boolean)','d427fd27d163ba72a7dc3cd50866163d'),('smarter_private.weekly_hand_parts_witness(uuid,timestamptz,timestamptz,boolean)','a101812df22c1dfb379ebc325bd7d6d0'),('public.fn_claim_entry_purchase_receipt(text,text,jsonb)','4a10a4e1cfd2794046a6cb8ad1463de6'),('public.fn_horse_seat_from_treasury_before_maintenance_gate(uuid,uuid,integer,numeric,uuid)','ad64ff6223a433108f4f3625de1be3be'),('smarter_private.original_treasury_seat_money_core(uuid,uuid,integer,numeric,uuid)','d768afe805ed480569b44ef107d15675'),('public.fn_union_pnl_cash_outcome_accepted(public.union_pnl_cash_outcomes)','a7c0b003d24f5ae64cf440ce94d52d93'),('public.fn_ca_assert_satellite_value_ticket(uuid )','c309132fdcfa88899920a2969a20cee9'),('public.fn_poker_diamond_tournament(uuid )','c91028508fecc2d02e9003f2bdc2e38d'),('public.fn_tournament_entry_split(numeric,numeric,numeric,boolean )','89cc73d13fe8fbe6905233c8f9f74848'))x(signature,body_md5) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(x.signature);
$function$;

ALTER FUNCTION smarter_private.original_inventory_proof_sources_match() OWNER TO postgres;
REVOKE ALL ON FUNCTION smarter_private.original_inventory_proof_sources_match()
  FROM PUBLIC, anon, authenticated, service_role;

-- 2. Owner money summary: no duplicate alertname, clean sentence periods, truthful live claim counts
CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_zone CONSTANT text := 'America/Chicago';
  c_send_from CONSTANT time := time '08:00';
  c_listed CONSTANT integer := 12;
  v_ref_now timestamptz := coalesce(p_now, clock_timestamp());
  v_local timestamp := coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago';
  v_day date := (coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago')::date;
  s smarter_private.reliability_settings;
  v_ids bigint[];
  v_incidents uuid[];
  v_count integer;
  v_active_total integer := 0;
  v_active_claimed integer := 0;
  v_claimed_any integer := 0;
  v_handoff_line text;
  v_lines text;
  v_body text;
  v_conv uuid;
  v_answer jsonb;
  v_msg uuid;
  v_push uuid;
  v_push_status text;
  v_push_reason text;
  v_push_state text := 'not_requested';
BEGIN
  IF v_local::time < c_send_from THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'before 08:00 America/Chicago', 'summary_date', v_day);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_owner_money_summaries m WHERE m.summary_date = v_day) THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'already summarised today', 'summary_date', v_day);
  END IF;
  WITH waiting AS (
    SELECT n.id FROM smarter_private.reliability_notifications n
     WHERE n.state = 'queued' AND n.kind = 'escalation'
     ORDER BY n.id
     FOR UPDATE OF n SKIP LOCKED
  )
  SELECT array_agg(w.id ORDER BY w.id) INTO v_ids FROM waiting w;
  IF v_ids IS NULL THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing new', 'summary_date', v_day);
  END IF;
  SELECT array_agg(x.incident_id ORDER BY x.opened_at, x.incident_id) INTO v_incidents
    FROM (SELECT DISTINCT ni.incident_id, i.opened_at
            FROM smarter_private.reliability_notification_incidents ni
            JOIN smarter_private.reliability_incidents i ON i.id = ni.incident_id
           WHERE ni.notification_id = ANY (v_ids)
             AND smarter_private.reliability_owner_hears(ni.incident_id)) x;
  IF v_incidents IS NULL THEN
    UPDATE smarter_private.reliability_notifications
       SET state = 'suppressed_observe',
           last_error = 'owner_hears_only_money: no longer a critical money-integrity incident (20261210073140)'
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing still critical', 'suppressed', cardinality(v_ids), 'summary_date', v_day);
  END IF;
  v_count := cardinality(v_incidents);
  SELECT
    count(*) FILTER (WHERE i.status NOT IN ('recovered', 'closed'))::integer,
    count(*) FILTER (
      WHERE i.status NOT IN ('recovered', 'closed')
        AND EXISTS (
          SELECT 1 FROM smarter_private.reliability_incident_claims c
           WHERE c.incident_id = i.id AND c.expires_at > v_ref_now
        )
    )::integer,
    count(*) FILTER (
      WHERE EXISTS (
        SELECT 1 FROM smarter_private.reliability_incident_claims c
         WHERE c.incident_id = i.id AND c.expires_at > v_ref_now
      )
    )::integer
    INTO v_active_total, v_active_claimed, v_claimed_any
    FROM unnest(v_incidents) AS u(id)
    JOIN smarter_private.reliability_incidents i ON i.id = u.id;

  v_handoff_line := CASE
    WHEN v_active_total = 0 AND v_claimed_any = v_count THEN
      'Every listed incident has recovered; agents hold every root-cause claim.'
    WHEN v_active_total = 0 AND v_claimed_any > 0 THEN
      format('Every listed incident has recovered (%s of %s claimed for root-cause audit).', v_claimed_any, v_count)
    WHEN v_active_total = 0 THEN
      'Every listed incident has already recovered; root-cause handoffs await an agent claim.'
    WHEN v_active_claimed = v_active_total THEN
      'Agents hold every active handoff and are working them.'
    WHEN v_active_claimed = 0 THEN
      format('%s active handoff(s) are unclaimed and awaiting an agent.', v_active_total)
    ELSE
      format('Agents hold %s of %s active handoffs; %s awaiting an agent.', v_active_claimed, v_active_total, v_active_total - v_active_claimed)
  END;

  SELECT string_agg(
           format(
             '- %s%s, first seen %s, %s.',
             smarter_private.reliability_one_line(i.title, 110),
             CASE
               WHEN btrim(coalesce(i.alertname, '')) = ''
                 OR position(lower(btrim(coalesce(i.alertname, ''))) in lower(coalesce(i.title, ''))) > 0
               THEN ''
               ELSE format(' (%s)', smarter_private.reliability_one_line(i.alertname, 70))
             END,
             to_char(i.opened_at AT TIME ZONE c_zone, 'FMMon FMDD FMHH12:MI AM'),
             i.status
           ),
           E'\n' ORDER BY k.ord)
    INTO v_lines
    FROM unnest(v_incidents) WITH ORDINALITY AS k(id, ord)
    JOIN smarter_private.reliability_incidents i ON i.id = k.id
   WHERE k.ord <= c_listed;

  v_body := left(
    'MONEY INTEGRITY DAILY SUMMARY, ' || to_char(v_day, 'FMMon FMDD, YYYY') || ' (Chicago)' || E'\n'
    || v_count::text || CASE WHEN v_count = 1 THEN ' new critical money-integrity incident' ELSE ' new critical money-integrity incidents' END
    || ' since the last summary:' || E'\n'
    || coalesce(v_lines, '')
    || CASE WHEN v_count > c_listed THEN E'\n' || 'And ' || (v_count - c_listed)::text || ' more.' ELSE '' END
    || E'\n' || v_handoff_line, 2000);

  BEGIN
    INSERT INTO smarter_private.reliability_owner_money_summaries (summary_date, notification_ids, incident_ids, body)
    VALUES (v_day, v_ids, v_incidents, v_body)
    ON CONFLICT (summary_date) DO NOTHING;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('sent', 0, 'reason', 'already summarised today', 'summary_date', v_day);
    END IF;
    SELECT * INTO STRICT s FROM smarter_private.reliability_settings WHERE id;
    v_conv := smarter_private.reliability_owner_conversation();
    v_answer := public.fn_send_message_once(
      v_conv, s.system_sender_id, md5('reliability-money-summary:' || v_day::text)::uuid, v_body, 'text',
      jsonb_build_object('kind', 'reliability_money_summary', 'summary_date', v_day,
                         'incident_ids', to_jsonb(v_incidents), 'handoff_version', 1));
    v_msg := (v_answer->>'message_id')::uuid;
    IF v_msg IS NULL THEN
      RAISE EXCEPTION 'messenger returned no message id';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The summary row is undone with the message; the rows stay queued and
    -- the next tick tries again (ReliabilityDeliveryFailing watches attempts).
    UPDATE smarter_private.reliability_notifications
       SET attempts = attempts + 1, last_error = left(SQLSTATE || ': ' || SQLERRM, 500),
           state = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'queued' END
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'failed', 1, 'reason', left(SQLERRM, 300), 'summary_date', v_day);
  END;

  -- One phone push for the summary. Its guards decide; what they decide is
  -- mirrored and never undoes the message above.
  BEGIN
    INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, tag, status, related_entity_id)
    VALUES (s.owner_user_id,
            'Money Integrity Daily Summary',
            left(v_count::text || CASE WHEN v_count = 1 THEN ' critical money-integrity incident' ELSE ' critical money-integrity incidents' END
                 || ' since the last summary. Open Messenger for the list.', 500),
            '/hub/messenger?conversation=' || v_conv::text,
            'reliability_escalation',
            'reliability:money-summary:' || v_day::text,
            'pending',
            v_incidents[1])
    RETURNING id, status, failure_reason INTO v_push, v_push_status, v_push_reason;
    v_push_state := CASE
      WHEN v_push IS NULL THEN 'refused'
      WHEN v_push_status = 'pending' THEN 'pending'
      WHEN v_push_reason = 'routed_to_production_alerts' THEN 'diverted_by_guard'
      ELSE 'refused' END;
    v_push_reason := CASE WHEN v_push IS NULL THEN 'a push_outbox trigger returned no row'
                          ELSE v_push_status || coalesce(': ' || v_push_reason, '') END;
  EXCEPTION WHEN OTHERS THEN
    v_push := NULL;
    v_push_state := 'refused';
    v_push_reason := left(SQLSTATE || ': ' || SQLERRM, 300);
  END;

  UPDATE smarter_private.reliability_notifications
     SET state = 'persisted_in_messenger', message_id = v_msg, sent_at = clock_timestamp(),
         attempts = attempts + 1, last_error = NULL,
         push_outbox_id = v_push, push_state = v_push_state, push_detail = v_push_reason
   WHERE id = ANY (v_ids);
  UPDATE smarter_private.reliability_owner_money_summaries
     SET message_id = v_msg, push_outbox_id = v_push
   WHERE summary_date = v_day;
  INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
  SELECT k.id, 'owner_money_summary', jsonb_build_object('summary_date', v_day, 'message_id', v_msg)
    FROM unnest(v_incidents) AS k(id);
  RETURN jsonb_build_object('sent', 1, 'summary_date', v_day, 'message_id', v_msg, 'incidents', v_count,
                            'notifications', cardinality(v_ids), 'push_state', v_push_state);
END
$function$;

ALTER FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.reliability_owner_money_summary
DO $probe_money_summary$
DECLARE
  v_early timestamptz := ((date '2099-07-10' + time '07:59') AT TIME ZONE 'America/Chicago');
  v_day1 timestamptz := ((date '2099-07-11' + time '09:30') AT TIME ZONE 'America/Chicago');
  v_day2 timestamptz := ((date '2099-07-12' + time '09:30') AT TIME ZONE 'America/Chicago');
  v_out jsonb;
  v_inc1 uuid;
  v_inc2 uuid;
  v_notif1 bigint;
  v_notif2 bigint;
  v_body1 text;
  v_body2 text;
BEGIN
  v_out := smarter_private.reliability_owner_money_summary(v_early);
  IF coalesce((v_out->>'sent')::integer, -1) <> 0 OR v_out->>'reason' <> 'before 08:00 America/Chicago' THEN
    RAISE EXCEPTION 'money summary probe: unexpected pre-08:00 result %', v_out;
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_settings WHERE id) THEN
    INSERT INTO smarter_private.reliability_incidents (
      fingerprint, incident_class, title, severity, status, source, alertname,
      group_key, first_observed_at, last_observed_at, opened_at
    ) VALUES (
      'probe-money-summary-20990711',
      'money_integrity',
      'ServerTableEngine.authoritative_hand_semantic_refusal (money integrity)',
      'critical',
      'recovered',
      'financial-alerts',
      'ServerTableEngine.authoritative_hand_semantic_refusal',
      'money_integrity|ServerTableEngine.authoritative_hand_semantic_refusal',
      v_day1 - interval '2 hours',
      v_day1 - interval '1 hour',
      v_day1 - interval '2 hours'
    ) RETURNING id INTO v_inc1;
    INSERT INTO smarter_private.reliability_notifications (
      kind, state, dedupe_key, body, channel
    ) VALUES (
      'escalation', 'queued', 'probe-money-summary-n1-20990711', 'probe', 'messenger'
    ) RETURNING id INTO v_notif1;
    INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id)
    VALUES (v_notif1, v_inc1);
    v_out := smarter_private.reliability_owner_money_summary(v_day1);
    IF coalesce((v_out->>'sent')::integer, 0) <> 1 THEN
      RAISE EXCEPTION 'money summary probe day1 did not send: %', v_out;
    END IF;
    SELECT m.body INTO v_body1
      FROM smarter_private.reliability_owner_money_summaries m
     WHERE m.summary_date = date '2099-07-11';
    IF position('(ServerTableEngine.authoritative_hand_semantic_refusal)' in v_body1) > 0 THEN
      RAISE EXCEPTION 'money summary probe day1 duplicated alertname in body: %', v_body1;
    END IF;
    IF position('Agents hold every handoff' in v_body1) > 0
       OR position('Every listed incident has already recovered; root-cause handoffs await an agent claim.' in v_body1) = 0 THEN
      RAISE EXCEPTION 'money summary probe day1 lied about unclaimed recovered incident: %', v_body1;
    END IF;

    INSERT INTO smarter_private.reliability_incidents (
      fingerprint, incident_class, title, severity, status, source, alertname,
      group_key, first_observed_at, last_observed_at, opened_at
    ) VALUES (
      'probe-money-summary-20990712',
      'money_integrity',
      'Ledger replay drift detected',
      'critical',
      'escalated',
      'financial-alerts',
      'fn_ca_ledger_replay',
      'money_integrity|fn_ca_ledger_replay',
      v_day2 - interval '30 minutes',
      v_day2 - interval '10 minutes',
      v_day2 - interval '30 minutes'
    ) RETURNING id INTO v_inc2;
    INSERT INTO smarter_private.reliability_incident_claims (
      incident_id, agent_session, branch, claimed_at, expires_at, progress_at
    ) VALUES (
      v_inc2, 'probe-session', 'agent/probe', v_day2 - interval '5 minutes', v_day2 + interval '2 hours', v_day2 - interval '5 minutes'
    );
    INSERT INTO smarter_private.reliability_notifications (
      kind, state, dedupe_key, body, channel
    ) VALUES (
      'escalation', 'queued', 'probe-money-summary-n2-20990712', 'probe', 'messenger'
    ) RETURNING id INTO v_notif2;
    INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id)
    VALUES (v_notif2, v_inc2);
    v_out := smarter_private.reliability_owner_money_summary(v_day2);
    SELECT m.body INTO v_body2
      FROM smarter_private.reliability_owner_money_summaries m
     WHERE m.summary_date = date '2099-07-12';
    IF position('(fn_ca_ledger_replay)' in v_body2) = 0
       OR position('Agents hold every active handoff and are working them.' in v_body2) = 0 THEN
      RAISE EXCEPTION 'money summary probe day2 missing distinct alertname or active claim footer: %', v_body2;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_money_summary$;

-- 3. Satellite start economics snapshot: honor deferred seat funding when a post-start entry period exists
CREATE OR REPLACE FUNCTION public.trg_capture_satellite_economics_on_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_start boolean;
  v_is_satellite boolean;
  v_defers_seat_funding boolean;
  v_target public.tournaments%ROWTYPE;
  v_target_id uuid;
  v_seats integer;
  v_ticket numeric;
  v_required numeric;
  v_funded_source_pool numeric;
  v_source_hash text;
  v_target_hash text;
  v_existing public.tournament_satellite_economic_snapshots%ROWTYPE;
BEGIN
  v_is_start := CASE
    WHEN TG_OP='INSERT' THEN upper(COALESCE(NEW.status,'')) IN
      ('RUNNING','COMPLETING','COMPLETED')
    ELSE upper(COALESCE(NEW.status,'')) IN ('RUNNING','COMPLETING','COMPLETED')
      AND upper(COALESCE(OLD.status,'')) NOT IN ('RUNNING','COMPLETING','COMPLETED')
  END;
  IF NOT v_is_start THEN RETURN NEW; END IF;
  v_is_satellite := lower(COALESCE(NEW.variant,''))='satellite'
    OR upper(COALESCE(NEW.tournament_type,''))='SATELLITE'
    OR NEW.satellite_target_id IS NOT NULL;
  IF NOT v_is_satellite THEN RETURN NEW; END IF;

  v_target_id:=NEW.satellite_target_id;
  v_seats:=GREATEST(COALESCE(NEW.satellite_seats,0),0);
  IF v_target_id=NEW.id THEN
    RAISE EXCEPTION 'a satellite cannot target itself' USING ERRCODE='check_violation';
  END IF;
  IF v_target_id IS NULL THEN
    IF v_seats>0 THEN
      RAISE EXCEPTION 'a satellite cannot guarantee seats without a target'
        USING ERRCODE='check_violation';
    END IF;
    v_ticket:=0;
    v_target_hash:=NULL;
  ELSE
    -- Deliberately no target row lock. Every BEFORE trigger in this source
    -- start statement sees the same command snapshot, including the guarantee
    -- overlay that priced/funded the seat. Avoiding a target lock also prevents
    -- a source->target lock inversion with finish's target->source order.
    SELECT * INTO v_target FROM public.tournaments WHERE id=v_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'satellite target is missing' USING ERRCODE='foreign_key_violation';
    END IF;
    v_ticket:=round(GREATEST(COALESCE(v_target.buy_in_amount,0),0)
                    +GREATEST(COALESCE(v_target.buy_in_fee,0),0),2);
    IF v_ticket<=0 THEN
      RAISE EXCEPTION 'satellite target ticket value must be positive'
        USING ERRCODE='check_violation';
    END IF;
    v_target_hash:=public.fn_managed_game_contract_hash(
      public.fn_managed_game_contract_document('tournament',to_jsonb(v_target)));
  END IF;

  -- Exact same post-start entry period deferral rule as fn_ca_fund_overlay_on_lock (20261114161610):
  -- when registration, rebuys, re-entries, or an add-on follow the start, guaranteed seats
  -- are funded at entry close (fn_ca_fund_satellite_seats_at_close_locked), never at start.
  v_defers_seat_funding := COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0
    OR COALESCE(NEW.late_reg_mins, 0) > 0
    OR COALESCE(NEW.is_rebuy, false)
    OR COALESCE(NEW.is_reentry, false)
    OR COALESCE(NEW.add_on_available, false);

  v_required:=round(v_seats*v_ticket,2);
  IF round(COALESCE(NEW.prize_pool,0),2)<v_required AND NOT v_defers_seat_funding THEN
    RAISE EXCEPTION
      'satellite cannot start: funded pool % is below advertised seat promise %',
      round(COALESCE(NEW.prize_pool,0),2),v_required
      USING ERRCODE='check_violation';
  END IF;
  v_funded_source_pool := CASE
    WHEN round(COALESCE(NEW.prize_pool,0),2)>=v_required THEN round(COALESCE(NEW.prize_pool,0),2)
    ELSE NULL
  END;
  v_source_hash:=public.fn_managed_game_contract_hash(
    public.fn_managed_game_contract_document('tournament',to_jsonb(NEW)));

  INSERT INTO public.tournament_satellite_economic_snapshots(
    tournament_id,target_tournament_id,configured_seats,ticket_value,
    promised_seat_value,funded_source_pool,source_contract_hash,
    target_contract_hash,source_started_at,capture_source)
  VALUES (
    NEW.id,v_target_id,v_seats,v_ticket,v_required,
    v_funded_source_pool,v_source_hash,v_target_hash,
    NEW.started_at,'start_trigger')
  ON CONFLICT (tournament_id) DO NOTHING;
  SELECT * INTO v_existing
    FROM public.tournament_satellite_economic_snapshots
   WHERE tournament_id=NEW.id;
  IF ROW(v_existing.target_tournament_id,v_existing.configured_seats,
         v_existing.ticket_value,v_existing.promised_seat_value,
         v_existing.source_contract_hash,v_existing.target_contract_hash)
     IS DISTINCT FROM
     ROW(v_target_id,v_seats,v_ticket,v_required,v_source_hash,v_target_hash) THEN
    RAISE EXCEPTION 'satellite start conflicts with its frozen economic promise'
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.trg_capture_satellite_economics_on_start() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.trg_capture_satellite_economics_on_start()
  FROM PUBLIC, anon, authenticated, service_role;

-- 4. Prize guarantee authority: admit all three terminal settlement authorities on early finish
CREATE OR REPLACE FUNCTION public.fn_apply_prize_guarantee(p_tournament_id uuid, p_source text DEFAULT 'engine'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_overlay numeric;
  v_ledger_count integer;
  v_escrow public.tournament_escrow%ROWTYPE;
  v_return jsonb := NULL;
  v_refusal jsonb;
BEGIN
  /* THE LANE BEFORE THE ROW (2026-10-25). G shared, then T(id) exclusive,
     then the tournaments row: the order of every other writer of this
     event. Finalizing the pool here fires the deferred payer, which asks
     for T(id) exclusive at COMMIT; holding the row without the lane made
     that a deadlock with any rebuy, add-on or hand that holds T(id) and
     waits for the row. Re-entrant for callers that already hold it. */
  IF p_tournament_id IS NOT NULL THEN
    PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
  END IF;
  /* NO GUARANTEE CHIPS BEFORE THE ENTRY PERIOD ENDS (Dan, 2026-11-14: "NO
     CHIPS ARE EVER EVER EVER SUPPOSED TO GO TO ANY TOURNAMENT 'FOR OVERLAYS'
     UNTIL THE REGISTRATION / REBUY / ADD ON PERIOD HAS OFFICALLY ENDED").
     Every overlay, guarantee promo and Free Buy cutoff funding below moves
     only after registration, rebuys and the add-on have all ended
     (fn_ca_guarantee_entry_period_ended). The three terminal settlement
     authorities close a finished event: once its winner is known no entry
     can follow. */
  IF p_tournament_id IS NOT NULL
     AND COALESCE(p_source,'') NOT IN ('engine.fn_settle_tournament_places',
                                       'engine.fn_settle_tournament_final_table_deal',
                                       'engine.fn_settle_satellite_tournament')
     AND NOT public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN
    RETURN jsonb_build_object('ok',false,'reason','entry_period_open','retryable',true,
      'detail','No guarantee chips move until registration, rebuys and the add-on have all ended');
  END IF;
  IF p_tournament_id IS NOT NULL THEN
    PERFORM set_config('ca.guarantee_entry_period_ended',p_tournament_id::text,true);
  END IF;
  /* A GUARANTEE IS A FLOOR (2026-10-01). The start-time overlay part that
     money collected since has made unnecessary goes back to its bank before
     the pool is finalized, so the final pool is max(guarantee, collected).
     One subtransaction with the finalization: a refused finalization rolls
     the return back too, and the caller sees the refusal unchanged. */
  BEGIN
    v_return := public.fn_ca_return_excess_start_overlay_locked(p_tournament_id);
    /* A SATELLITE'S GUARANTEED SEATS ARE FUNDED HERE, AT THE CLOSE (2026-11-14),
       not at its start, whenever it has an entry period after the start. */
    PERFORM public.fn_ca_fund_satellite_seats_at_close_locked(p_tournament_id);
    /* TICKET FUNDING IS PART OF H (2026-11-05): promo above max(0, G - C)
       goes back to the promo wallet before the pool finalizes. */
    /* FREE BUY PROMO MOVES AT THE CUTOFF (2026-11-06): the prize-pool
       promo part is funded once here, after every entry window closed. */
    PERFORM public.fn_ca_fund_free_buy_at_cutoff_locked(p_tournament_id);
    PERFORM public.fn_ca_return_excess_guarantee_promo_locked(p_tournament_id);
    PERFORM public.fn_ca_fund_union_guarantee_promo_locked(p_tournament_id);
    v_result:=public.fn_ca_apply_prize_guarantee_core(
      p_tournament_id,p_source);
    IF COALESCE((v_result->>'ok')::boolean,false) IS NOT TRUE THEN
      v_refusal := v_result;
      RAISE EXCEPTION USING ERRCODE='P0405',
        MESSAGE='guarantee finalization refused; the excess return is rolled back with it';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0405' THEN
    RETURN v_refusal;
  END;
  v_overlay:=COALESCE((v_result->>'overlay')::numeric,0);
  IF v_overlay::text IN ('NaN','Infinity','-Infinity')
     OR v_overlay<0 OR v_overlay IS DISTINCT FROM round(v_overlay,2) THEN
    RAISE EXCEPTION 'guarantee core returned invalid overlay %',v_overlay
      USING ERRCODE='P0404';
  END IF;
  IF v_overlay>0 THEN
    SELECT count(*) INTO v_ledger_count
      FROM public.chip_ledger l
     WHERE l.idempotency_key=
             'tourney:'||p_tournament_id::text||':guarantee_overlay'
       AND l.tournament_id=p_tournament_id
       AND l.to_type='prize_liability'
       AND l.to_entity_id=p_tournament_id
       AND l.category='overlay'
       AND l.amount=v_overlay
       AND l.from_entity_id=(v_result->>'bank_entity_id')::uuid
       AND l.from_type=CASE WHEN v_result->>'bank_type'='union'
                            THEN 'union_bank' ELSE 'club_treasury' END;
    SELECT * INTO v_escrow
      FROM public.tournament_escrow e
     WHERE e.tournament_id=p_tournament_id
     FOR UPDATE;
    IF v_ledger_count<>1 OR NOT FOUND
       OR COALESCE(v_escrow.enforced,false) IS NOT TRUE
       OR v_result->>'escrow_after' IS NULL
       OR v_escrow.prize_balance IS DISTINCT FROM
            (v_result->>'escrow_after')::numeric THEN
      RAISE EXCEPTION
        'guarantee overlay is not one exact journaled escrow credit'
        USING ERRCODE='P0404';
    END IF;
  END IF;
  RETURN v_result||jsonb_build_object('overlay_journaled',true)
    ||CASE WHEN v_return IS NOT NULL
           THEN jsonb_build_object('excess_overlay_returned',v_return)
           ELSE '{}'::jsonb END;
END;
$function$;

ALTER FUNCTION public.fn_apply_prize_guarantee(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_apply_prize_guarantee(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_apply_prize_guarantee(uuid, text) TO service_role;

-- 5. Satellite close seat funder: honor the transaction-scoped settlement close marker
CREATE OR REPLACE FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(p_tournament_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t public.tournaments%ROWTYPE;
  v_target uuid; v_seat numeric; v_pool numeric; v_short numeric;
  v_union uuid; v_bank numeric; v_fallback numeric; v_from text;
  k text;
BEGIN
  SELECT * INTO t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(t.prize_pool_finalized, false) THEN RETURN 0; END IF;
  IF COALESCE(t.satellite_seats, 0) <= 0
     OR NOT (t.variant = 'satellite' OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
             OR t.satellite_target_id IS NOT NULL) THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = t.club_id AND c.asset = 'diamonds') THEN
    RETURN 0;
  END IF;
  IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN
    IF NOT public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN
      RAISE EXCEPTION 'GUARANTEE_CHIPS_BEFORE_ENTRY_CLOSE: satellite % seats cannot be funded before its entry period ends',
        p_tournament_id USING ERRCODE = '55000';
    END IF;
  END IF;
  k := 'tourney:' || p_tournament_id::text || ':satellite_seat_overlay';
  IF EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key = k) THEN RETURN 0; END IF;
  v_target := COALESCE(t.satellite_target_id, t.satellite_target);
  IF v_target IS NULL THEN RETURN 0; END IF;
  SELECT round((COALESCE(t2.buy_in_amount, 0) + COALESCE(t2.buy_in_fee, 0)) * t.satellite_seats, 2)
    INTO v_seat FROM public.tournaments t2 WHERE t2.id = v_target;
  v_pool := round(COALESCE(t.prize_pool, 0), 2);
  v_short := round(GREATEST(0, COALESCE(v_seat, 0) - v_pool), 2);
  IF v_short <= 0 THEN RETURN 0; END IF;

  -- The same banks, order and alerts as the start funding it replaces.
  v_union := CASE WHEN COALESCE(t.is_private, false) THEN NULL ELSE t.union_id END;
  IF v_union IS NOT NULL THEN
    SELECT chip_balance INTO v_bank FROM public.union_wallets WHERE union_id = v_union FOR NO KEY UPDATE;
    v_from := 'union_bank';
    IF COALESCE(v_bank, 0) < v_short THEN
      SELECT chip_treasury INTO v_fallback FROM public.clubs WHERE id = t.club_id FOR NO KEY UPDATE;
      IF COALESCE(v_fallback, 0) >= v_short THEN
        v_from := 'club_treasury';
        PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
        UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_short, updated_at = now()
         WHERE id = t.club_id;
        PERFORM set_config('app.ledger_autoskip_clubs', '0', true);
        PERFORM public.fn_raise_server_financial_alert(
          'warning', 'fn_ca_fund_satellite_seats_at_close_locked',
          format('%s took its %s chip seat overlay from the club treasury: the union bank held only %s. The seats WERE funded. Refill the union bank.',
                 COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)),
          jsonb_build_object('kind', 'overlay_funded_from_fallback', 'tournament_id', t.id,
            'shortfall', v_short, 'union_bank', COALESCE(v_bank, 0), 'club_treasury', COALESCE(v_fallback, 0)),
          t.id::text);
        v_union := NULL;
      ELSE
        PERFORM public.fn_raise_server_financial_alert(
          'critical', 'fn_ca_fund_satellite_seats_at_close_locked',
          format('%s needs %s chips to fund its guaranteed seats. The union bank holds %s and the club treasury holds %s. BOTH are short and the pool was NOT topped up.',
                 COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0), COALESCE(v_fallback, 0)),
          jsonb_build_object('kind', 'overlay_unfunded', 'tournament_id', t.id, 'shortfall', v_short,
            'bank', COALESCE(v_bank, 0), 'club_treasury', COALESCE(v_fallback, 0)),
          t.id::text);
        RETURN 0;
      END IF;
    ELSE
      PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
      UPDATE public.union_wallets SET chip_balance = chip_balance - v_short, updated_at = now()
       WHERE union_id = v_union;
      PERFORM set_config('app.ledger_autoskip_union_wallets', '0', true);
    END IF;
  ELSE
    SELECT chip_treasury INTO v_bank FROM public.clubs WHERE id = t.club_id FOR NO KEY UPDATE;
    v_from := 'club_treasury';
    IF COALESCE(v_bank, 0) < v_short THEN
      PERFORM public.fn_raise_server_financial_alert(
        'critical', 'fn_ca_fund_satellite_seats_at_close_locked',
        format('%s needs %s chips to fund its guaranteed seats and the club treasury holds %s. The pool was NOT topped up.',
               COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)),
        jsonb_build_object('kind', 'overlay_unfunded', 'tournament_id', t.id, 'shortfall', v_short,
          'bank', COALESCE(v_bank, 0)),
        t.id::text);
      RETURN 0;
    END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_short, updated_at = now()
     WHERE id = t.club_id;
    PERFORM set_config('app.ledger_autoskip_clubs', '0', true);
  END IF;

  -- The explicit leg; zz_ca_escrow_overlay_leg credits the event's escrow.
  INSERT INTO public.chip_ledger (
    performed_by, from_type, from_entity_id, to_type, to_entity_id,
    amount, category, club_id, tournament_id, idempotency_key, description)
  VALUES (
    COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
    v_from, COALESCE(v_union, t.club_id), 'prize_liability', t.id,
    v_short, 'overlay', t.club_id, t.id, k,
    format('Satellite Seat Guarantee Funded At Entry Close: %s (%s) was %s short of %s seats worth %s',
           COALESCE(t.name, 'tournament'), t.id::text, v_short, t.satellite_seats, v_seat));
  UPDATE public.tournaments SET prize_pool = round(COALESCE(prize_pool, 0) + v_short, 2)
   WHERE id = t.id;
  RETURN v_short;
END;
$function$;

ALTER FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_fund_satellite_seats_at_close_locked
DO $probe_sat_fund_close$
BEGIN
  IF public.fn_ca_fund_satellite_seats_at_close_locked(gen_random_uuid()) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_fund_satellite_seats_at_close_locked returned non-zero for missing tournament';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_sat_fund_close$;

-- @probe-for: public.fn_apply_prize_guarantee
DO $probe_apply_guarantee$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_apply_prize_guarantee(gen_random_uuid(), 'engine.fn_settle_satellite_tournament');
  IF coalesce((v_res->>'ok')::boolean, true) IS NOT FALSE
     OR coalesce(v_res->>'reason', '') = 'entry_period_open' THEN
    RAISE EXCEPTION 'fn_apply_prize_guarantee rejected satellite settlement source unexpectedly: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_apply_guarantee$;

-- 6. Satellite terminal settlement authority: finalize and fund pool atomically when decided early
CREATE OR REPLACE FUNCTION public.fn_settle_satellite_tournament(p_tournament_id uuid, p_observed_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_prior_path text := COALESCE(
    current_setting('app.money_path',true),'');
  v_t public.tournaments%ROWTYPE;
  v_finalize jsonb;
  v_result jsonb;
BEGIN
  PERFORM set_config(
    'app.money_path','fn_settle_satellite_tournament',true);
  BEGIN
    -- When a satellite finishes down to its lone survivor before its scheduled
    -- entry/rebuy/add-on clock expires, acquire the canonical satellite finish
    -- lane first (G shared, F exclusive, T(min) & T(max) exclusive, target then
    -- source row lock) and atomically close/fund the entry pool inside this same
    -- settlement transaction so guarantee seats are funded and settled together.
    IF p_tournament_id IS NOT NULL AND p_observed_winner_id IS NOT NULL THEN
      SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
      IF FOUND
         AND v_t.status = 'RUNNING'
         AND NOT COALESCE(v_t.prize_pool_finalized, false)
         AND NOT EXISTS (
           SELECT 1 FROM public.tournament_satellite_settlements s
            WHERE s.tournament_id = p_tournament_id
         ) THEN
        PERFORM public.fn_ca_lock_settlement_lane_for_satellite_finish(p_tournament_id);
        SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
        IF FOUND
           AND v_t.status = 'RUNNING'
           AND NOT COALESCE(v_t.prize_pool_finalized, false)
           AND NOT EXISTS (
             SELECT 1 FROM public.tournament_satellite_settlements s
              WHERE s.tournament_id = p_tournament_id
           )
           AND (
             SELECT count(*) FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND tp.status::text IN ('playing', 'winner')
           ) = 1
           AND EXISTS (
             SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND tp.user_id = p_observed_winner_id
                AND tp.status::text IN ('playing', 'winner')
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND (tp.status IS NULL OR tp.status::text NOT IN ('playing', 'winner', 'eliminated'))
           ) THEN
          v_finalize := public.fn_finalize_tournament_entry_pool_locked(
            p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate');
          IF COALESCE((v_finalize->>'ok')::boolean, false) IS NOT TRUE THEN
            RAISE EXCEPTION 'satellite % guarantee/pool finalization refused: %',
              p_tournament_id, COALESCE(v_finalize->>'reason', 'unreadable result')
              USING ERRCODE = '55000';
          END IF;
        END IF;
      END IF;
    END IF;

    v_result :=
      public.fn_settle_satellite_tournament_pre_money_path_gate(
        p_tournament_id,p_observed_winner_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.money_path',v_prior_path,true);
    RAISE;
  END;
  PERFORM set_config('app.money_path',v_prior_path,true);
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.fn_settle_satellite_tournament(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_settle_satellite_tournament(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_settle_satellite_tournament(uuid, uuid) TO service_role;

-- @probe-for: public.fn_settle_satellite_tournament
DO $probe_settle_satellite$
DECLARE
  v_prior text := coalesce(current_setting('app.money_path', true), '');
  v_caught boolean := false;
BEGIN
  BEGIN
    PERFORM public.fn_settle_satellite_tournament(gen_random_uuid(), gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught OR coalesce(current_setting('app.money_path', true), '') IS DISTINCT FROM v_prior THEN
    RAISE EXCEPTION 'fn_settle_satellite_tournament probe failed to refuse missing tournament or restore money_path';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_settle_satellite$;

-- 7. Pre-start overlay risk reader: include MTT guaranteed-seat satellites at buy_in_amount coverage
CREATE OR REPLACE FUNCTION public.fn_overlay_at_risk(p_union uuid DEFAULT NULL::uuid)
 RETURNS TABLE(tournament_id uuid, name text, club_id uuid, status text, start_time timestamp with time zone, buy_in numeric, guaranteed_prize numeric, entries_needed integer, current_players integer, shortfall integer, max_players integer, minutes_to_start numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH admission AS MATERIALIZED (SELECT public.fn_ca_read_mtt_admission_contract() AS abi)
  select t.id, t.name, t.club_id, t.status, t.start_time,
         t.buy_in_amount,
         GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) AS guaranteed_prize,
         coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int),
         coalesce(t.current_players, 0),
         greatest(
           least(
             coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int)
               - coalesce(t.current_players, 0),
             CASE WHEN a.abi='unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1','mtt-v2') THEN NULL
               ELSE coalesce(t.max_players, 0) - coalesce(t.current_players, 0) END
           ), 0)::int,
         CASE WHEN a.abi='unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1','mtt-v2') THEN NULL ELSE coalesce(t.max_players, 0) END,
         round(extract(epoch from (t.start_time - now())) / 60.0, 1)
  from tournaments t CROSS JOIN admission a
  CROSS JOIN LATERAL public.fn_tournament_entry_split(
    t.buy_in_amount, t.buy_in_fee, t.bounty_amount,
    COALESCE(t.is_bounty,false) OR COALESCE(t.is_pko,false)
      OR COALESCE(t.is_mystery_bounty,false)) funding
  LEFT JOIN LATERAL (
    SELECT round((GREATEST(COALESCE(t2.buy_in_amount, 0), 0) + GREATEST(COALESCE(t2.buy_in_fee, 0), 0)) * t.satellite_seats, 2) AS seat_promise
      FROM public.tournaments t2
     WHERE t2.id = COALESCE(t.satellite_target_id, t.satellite_target)
       AND COALESCE(t.satellite_seats, 0) > 0
       AND t.format_contract IN ('mtt-v1', 'mtt-v2')
       AND (lower(COALESCE(t.variant, '')) = 'satellite'
            OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
            OR t.satellite_target_id IS NOT NULL
            OR t.satellite_target IS NOT NULL)
  ) sat ON true
  LEFT JOIN smarter_private.nov3_tournament_attendance att ON att.tournament_id=t.id
    AND (t.start_time AT TIME ZONE 'America/Chicago')::date=DATE '2026-11-03'
  left join clubs c on c.id = t.club_id
  where (t.guaranteed_prize > 0 OR COALESCE(sat.seat_promise, 0) > 0 OR att.attendance_floor > 0)
    and t.buy_in_amount > 0
    and upper(t.status) in ('SCHEDULED', 'REGISTERING', 'ANNOUNCED', 'RUNNING')
    and t.start_time > now() - interval '30 minutes'
    and t.start_time < now() + interval '3 hours'
    and (p_union is null or c.union_id = p_union or c.id = p_union)
    and coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int) > coalesce(t.current_players, 0)
  order by t.start_time asc;
$function$;

ALTER FUNCTION public.fn_overlay_at_risk(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_overlay_at_risk(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_overlay_at_risk(uuid) TO service_role;

-- 8. Owner alert pager: separate summary sentence cleanly before held-repeat count and attribute single overdue MTT
CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
  v_action_url text;
  v_raw_delay_kind text;
  v_raw_delay_shape text;
  v_delay_kind_label text;
  v_delay_shape_label text;
  v_next_window_start timestamptz;
  v_next_pages_in_window integer;
  v_kind text;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_page boolean;
  v_title text;
  v_summary text;
  v_held_suffix text;
  v_rec uuid;
BEGIN
  v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  IF v_kind IS NULL THEN RETURN NULL; END IF;

  IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
     AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
     AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_page := v_state.last_firing_at IS NULL
         OR v_now - v_state.last_firing_at >= c_new_episode
         OR v_state.last_paged_at IS NULL
         OR v_now - v_state.last_paged_at >= c_reminder;

  -- Anti-flap dampening (2026-11-21): after 3 pages in 24h, enforce a 6h
  -- minimum cooldown from last_paged_at even if quiet gaps exceed 3h.
  IF v_page
     AND v_state.last_paged_at IS NOT NULL
     AND v_state.window_started_at IS NOT NULL
     AND v_now - v_state.window_started_at < c_flap_window
     AND v_state.pages_in_window >= c_flap_threshold
     AND v_now - v_state.last_paged_at < c_flap_cooldown THEN
    v_page := false;
  END IF;

  IF NOT v_page THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = v_now, held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

  v_title := CASE v_kind
               WHEN 'dealing' THEN 'Tables Have Stopped Dealing'
               WHEN 'restarts' THEN 'Engine Restart Storm'
               WHEN 'releases' THEN 'Engine Update Missed At 4 AM'
               WHEN 'daily_window' THEN '3 AM Lobby Close Keeps Failing'
               WHEN 'migrations' THEN 'Merged Migration Not Installed'
               WHEN 'cutover_readiness' THEN '4 AM Engine Update At Risk'
               WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'
               WHEN 'domain_renewal' THEN 'Domain Renewal Due'
               WHEN 'certificate_expiry' THEN 'Certificate Renewal Failed'
               WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'
               WHEN 'engine_unreachable' THEN 'Engine Unreachable From Outside'
               WHEN 'stage_held' THEN 'Tournament Day Is Held'
               ELSE 'Money Check Failed'
             END;

  IF v_kind = 'hand_delay' THEN
    v_raw_delay_kind := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'kind', ''));
    v_raw_delay_shape := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'shape', ''));
    v_delay_kind_label := CASE lower(v_raw_delay_kind)
      WHEN 'tournament' THEN 'Tournament'
      WHEN 'cash' THEN 'Cash'
      ELSE initcap(replace(v_raw_delay_kind, '_', ' '))
    END;
    v_delay_shape_label := CASE lower(v_raw_delay_shape)
      WHEN 'all_in_showdown' THEN 'All-In Showdown'
      WHEN 'showdown_river_chips' THEN 'Showdown River Chips'
      WHEN 'showdown_checked_river' THEN 'Showdown Checked River'
      WHEN 'cash_bust' THEN 'Cash Bust'
      WHEN 'rit' THEN 'Run-It-Twice'
      WHEN 'fold' THEN 'Fold'
      ELSE regexp_replace(initcap(replace(v_raw_delay_shape, '_', ' ')), '^All In(\M|\s)', 'All-In\1')
    END;
  END IF;

  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        v_delay_kind_label, v_delay_shape_label,
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(NEW.payload->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;

  IF v_state.window_started_at IS NULL OR v_now - v_state.window_started_at >= c_flap_window THEN
    v_next_window_start := v_now;
    v_next_pages_in_window := 1;
  ELSE
    v_next_window_start := v_state.window_started_at;
    v_next_pages_in_window := COALESCE(v_state.pages_in_window, 0) + 1;
  END IF;

  v_table_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'table_id'), ''));
  v_tournament_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'tournament_id'), ''));

  -- Single overdue MTT attribution for Prometheus TournamentNeverStarted aggregate alerts:
  -- when exactly one overdue MTT matches fn_tournament_metrics's overdue_start predicate,
  -- attach its tournament_id so the owner page names [tournament <id8>] and links directly to it.
  IF v_tournament_id IS NULL AND NEW.alertname = 'TournamentNeverStarted' THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(t.id))[1]::text ELSE NULL END
      INTO v_tournament_id
      FROM public.tournaments t
     WHERE t.status IN ('REGISTERING', 'ANNOUNCED')
       AND t.tournament_type = 'MTT'
       AND t.start_time < v_now - interval '10 minutes'
       AND public.fn_ca_tournament_demand_start(t.id, t.start_time) < v_now - interval '10 minutes'
       AND NOT public.fn_ca_operator_floor_park_holds(t.club_id, t.union_id)
       AND NOT public.fn_ca_new_tournament_starts_blocked()
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_diamond_arena_owner_closure c
          WHERE c.closed AND c.club_id = t.club_id
       )
       AND (
         EXISTS (
           SELECT 1 FROM public.tournament_players tp
            WHERE tp.tournament_id = t.id
              AND tp.status IN ('registered', 'playing')
         )
         OR COALESCE(t.current_players, 0) <> 0
         OR t.start_time < v_now - interval '40 minutes'
       );
  END IF;

  v_entity_tag := concat_ws(' ',
    CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
         THEN format('[table %s]', left(v_table_id, 8)) END,
    CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
         THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 540);
  END IF;

  v_held_suffix := CASE
    WHEN v_state.held_since_page > 0 THEN
      (CASE WHEN v_summary <> '' AND right(v_summary, 1) NOT IN ('.', '!', '?') THEN '.' ELSE '' END)
      || format(' %s more of this kind since the last alert.', v_state.held_since_page)
    ELSE ''
  END;

  v_action_url := CASE
    WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents'
    WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id
    WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id
    ELSE '/hub/club-arena'
  END;

  FOR v_rec IN
    SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
  LOOP
    PERFORM public.fn_raise_notification(
      v_rec, 'system', v_title,
      v_summary || v_held_suffix,
      v_action_url,
      jsonb_build_object(
        'source', 'owner-real-alert',
        'alert_source', NEW.source,
        'kind', v_kind,
        'alert', NEW.alertname,
        'inbox_id', NEW.id,
        'held_since_last_page', v_state.held_since_page,
        'pages_in_24h', v_next_pages_in_window,
        'table_id', v_table_id,
        'tournament_id', v_tournament_id,
        'action_url', v_action_url
      ));
  END LOOP;

  -- OWNER_PAGE_REACHES_MESSENGER_20261225 (owner order 2026-12-25: "IF ITS A
  -- CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER").
  -- The page just sent to the bell also goes to the owner's Messenger, once per
  -- alert row, from the SmarterPokerOfficial sender. A failure here is a
  -- warning and never takes back the bell.
  BEGIN
    PERFORM public.fn_send_message_once(
      smarter_private.reliability_owner_conversation(),
      (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
      md5('owner-real-alert:' || NEW.id::text)::uuid,
      left(upper(v_title) || E'\n' || v_summary
           || v_held_suffix
           || E'\nOpen: https://smarter.poker' || v_action_url, 2000),
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'action_url', v_action_url));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0,
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$function$;

ALTER FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() TO service_role;

DO $postimage$
DECLARE
  r record;
  v_actual text;
  v_secdef boolean;
BEGIN
  FOR r IN
    SELECT *
    FROM (VALUES
      ('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)', 'e20fd0c2bab9d2867c4e9505089a8b56', true),
      ('smarter_private.original_inventory_proof_sources_match()', '0d4e1c0c2fdbc107a35bff8dcdbe3879', false),
      ('smarter_private.reliability_owner_money_summary(timestamp with time zone)', 'd09515a765b54f2ddc3df51bdccfa34d', false),
      ('public.trg_capture_satellite_economics_on_start()', '2f4ee3c11a63b27665c9fe4a0204bc29', true),
      ('public.fn_apply_prize_guarantee(uuid,text)', '74a00d8543096a8237be11275148796c', true),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'f461522730a36affc6a6244c107336e9', true),
      ('public.fn_settle_satellite_tournament(uuid,uuid)', 'a67799d9bfcb8ce412a4ac9c8e57278b', true),
      ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df', true),
      ('public.fn_ca_a_real_alert_reaches_the_owner()', '53a6373778312973a76c6f234f538c26', true)
    ) AS t(sig, expected, secdef)
  LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    SELECT prosecdef INTO v_secdef FROM pg_proc WHERE oid = r.sig::regprocedure;
    IF v_actual IS DISTINCT FROM r.expected OR v_secdef IS DISTINCT FROM r.secdef THEN
      RAISE EXCEPTION 'ROOT_HARDENING_20261225_POSTIMAGE_DRIFT: % expected % (secdef=%), got % (secdef=%)',
        r.sig, r.expected, r.secdef, v_actual, v_secdef
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF smarter_private.original_inventory_proof_sources_match() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ROOT_HARDENING_20261225_ORIGINAL_INVENTORY_PIN_DRIFT'
      USING ERRCODE = '55000';
  END IF;
END $postimage$;

COMMIT;
