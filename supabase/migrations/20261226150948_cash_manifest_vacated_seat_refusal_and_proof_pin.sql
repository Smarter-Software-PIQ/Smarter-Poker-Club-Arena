-- 20261226150948_cash_manifest_vacated_seat_refusal_and_proof_pin.sql
--
-- Version reserved by scripts/reserve-migration-version.sh against origin/main
-- and every local worktree, so it cannot collide with another task.
--
-- PRE-DEAL VACATED CASH SEAT REFUSAL & ORIGINAL INVENTORY PIN (2026-12-26):
--   Root-cause fix for ServerTableEngine.authoritative_hand_semantic_refusal
--   (seat_not_occupied_at_hand_commit, e.g. table 3517278a hand #63349800).
--   public.fn_cash_capture_hand_manifest(uuid, bigint, jsonb, text, uuid)
--   already queries public.table_seats WHERE left_at IS NULL before any card is
--   dealt, but previously lumped NOT FOUND (player already cashed out / vacated)
--   with an in-seat stack change under original_seat_or_starting_stack_unproven
--   and returned version = 1 without distinguishing vacated seats. It now sets
--   seat_vacated = true and returns vacated_occupancies on both fresh capture
--   and idempotent retry (using FOR KEY SHARE on tables and table_seats) so the
--   engine aborts dealHand before HandController creation and records every
--   vacated occupancy in endedOccupancies. Atomically moves the pinned MD5 in
--   smarter_private.original_inventory_proof_sources_match().
--
-- @live-proof: (SELECT smarter_private.original_inventory_proof_sources_match() IS TRUE AND bool_and((p.sig, md5(pg_get_functiondef(p.sig::regprocedure))) = (p.sig, p.expected)) FROM (VALUES ('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)', 'a05b2ba1c935d0c1b4addaadaaeaa6f3'), ('smarter_private.original_inventory_proof_sources_match()', '7f572f5b184fb9893307a83c3ef980e0')) AS p(sig, expected))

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
      ('smarter_private.original_inventory_proof_sources_match()', '42c261945f2b137a285ff3cfd57894ab')
    ) AS t(sig, expected)
  LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    IF v_actual IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'CASH_MANIFEST_VACATED_SEAT_20261226_PREIMAGE_DRIFT: % expected %, got %',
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
 SELECT * INTO STRICT t FROM public.tables WHERE id=p_table_id FOR KEY SHARE;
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
   AND occupancy_id=v_occupancy AND joined_at=v_join AND left_at IS NULL FOR KEY SHARE;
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
 FROM(VALUES ('smarter_private.original_lightning_funding_owner_evidence(uuid,bigint,jsonb,jsonb)','b171ac61a57a9ce56c46a6529676c604'),('public.fn_union_pnl_inventory_state(timestamptz,timestamptz)','d77f5ad055ee433875efed7fd53bd25a'),('public.fn_union_pnl_inventory_population(timestamptz,timestamptz)','8f1a9d4cf89a3d9e83b29ccf9678e206'),('public.fn_union_pnl_inventory_as_of(timestamptz)','85513ff85d2b37ad04b79f89e125f1aa'),('smarter_private.original_retirement_boundary_proof(jsonb,timestamptz,timestamptz)','56457798f46f7c06a32b0e52915740a0'),('smarter_private.original_paired_seat_restoration_proof(jsonb,jsonb,timestamptz,timestamptz)','ada80c7f667ca7dad36cf223c80c3a6a'),('smarter_private.original_closed_tournament_rails_proof(jsonb,timestamptz)','a9319182a566e9917353765c414a1aa1'),('smarter_private.original_closed_player_proof(jsonb,timestamptz,timestamptz)','a441c3abe887cc4528268e347916d236'),('smarter_private.original_continued_chair_proof(jsonb,timestamptz,timestamptz)','8876018a8370a99f4012696cb264c740'),('smarter_private.original_returned_cash_base_proof(jsonb,timestamptz,timestamptz)','7ed06b6ccded0d6eb2bc3357742e360d'),('smarter_private.original_erased_cash_base_proof(jsonb,timestamptz)','a2d5ac28a5f07929ed99d6e871dddfa2'),('smarter_private.original_inventory_source_ref_md5(jsonb)','81fba77f13564999931e8a7a47cbd609'),('smarter_private.original_inventory_finite_witness(bigint)','0ef0a8a5b9e85633cf4bf8b0cd15c8d7'),('smarter_private.original_inventory_finite_family_proof(text,jsonb,timestamptz,timestamptz)','dd7861e20f4c90567a704cb2625962b8'),('smarter_private.original_erased_cash_base_request(bigint,text)','1467e44cc7f7871b34eff07f7038019d'),('public.fn_union_pnl_satellite_seat_owner(uuid,uuid)','be9c6099623bde0cb2da8dba771d5f6a'),('public.fn_platform_frozen()','71895ca9011ff479c983f880ddeb3a86'),('public.fn_active_maintenance_release_boundary()','cfbf54996273ce2c33e29ebb8023520f'),('smarter_private.original_inventory_case_insert_guard()','d9bcabf711efa4c81c0ae7567897b722'),('smarter_private.original_inventory_certificate_insert_guard()','d4956b2b4c0a58bb5dc57b35e3e884ce'),('smarter_private.original_inventory_restoration_immutable()','6c939d278f5fad857bd97437dfaa5f4d'),('smarter_private.certify_original_inventory_restoration(bigint,timestamptz)','f5db14badd4a6b07c0f4b82e2ec5cb1e'),('smarter_private.inventory_restoration_issue_accepted(jsonb,timestamptz)','fdba882b3557f6ffd1cc29129773ff04'),('public.fn_union_pnl_boundary(uuid,timestamptz)','62c86dc034062e55790618be187d3eb4'),('public.fn_union_pnl_original_flow_evidence(uuid,timestamptz,timestamptz)','2076a899ef8457c82c315f170ad1af7c'),('public.fn_union_pnl_evidence_report(uuid,timestamptz,timestamptz)','da4afaa97b467e777507eb46f0e91819'),('smarter_private.inventory_basis_cache_read(text,boolean,text,uuid,timestamptz,timestamptz)','058d499ade9d0609f83cc07d551b7f35'),('smarter_private.inventory_basis_cache_write(text,text,uuid,timestamptz,timestamptz,jsonb)','2c3f0af276c29f33d09cdb7ecd86df6a'),('smarter_private.original_inventory_basis_generation()','58dc20e1ba380ccb9b9dee8809731d33'),('public.fn_accounting_close_certificate(text,uuid,timestamptz,timestamptz)','7b4a5f4572a45db069b6058899614021'),('public.fn_accounting_close_problem(text,uuid,timestamptz,timestamptz)','9667c8b8c5aa74bf2ad2c57fbfa3991d'),('public.fn_accounting_close_certify(text,uuid,timestamptz,timestamptz,jsonb)','58501728a93f9f4534dbf26d26aba63f'),('public.fn_union_pnl_inventory_as_of_admitted(timestamptz)','d65a33c20fb224c1dc2cc1ecb8168940'),('smarter_private.original_erased_cash_base_expected_hash(bigint)','afe5941dd7c4bbcccbfadc5d65a4f447'),('smarter_private.original_erased_cash_base_discharge_receipt(bigint,text)','f2c22efcfd9231094732ca82edff9101'),('smarter_private.original_erased_cash_base_discharge_evidence_valid(bigint,text,jsonb)','d4bc8b8d57c9037805a735bc1bb2be21'),('smarter_private.original_erased_cash_base_discharge(bigint,text)','f104a8a1b56061b7c638eeee04f253a2'),('smarter_private.original_erased_cash_receivables(uuid,timestamptz)','0c53bd1f7fd7d22117af340ee02769d6'),('smarter_private.original_erased_cash_discharge_returns(uuid,timestamptz,timestamptz)','2a41fe7ccedc2947cf3ab84cead2493c'),('smarter_private.original_restoration_cash_returns(uuid,timestamptz,timestamptz)','e7cecf308d34108e12c0006029c1a3fa'),('public.fn_union_week_start(timestamptz)','103f192a228084dad0e4268c36c82c4b'),('smarter_private.union_pnl_original_flow_evidence_window(uuid,timestamptz,timestamptz,timestamptz,timestamptz)','1d528589d67bd7d20885db648f5b929b'),('public.fn_union_pnl_week_bbj_stack_awards(uuid,timestamptz,timestamptz)','67a6f6b5eb143e96c43f8de870b374f6'),('public.fn_accounting_union_earned_plan_advance(uuid,timestamptz,timestamptz)','b621391c67b94655cb8d8bf22bec1def'),('smarter_private.original_treasury_witness_immutable()','f6326523741592230d149799b876e886'),('smarter_private.original_treasury_gift_evidence(uuid)','df84a641f40ee44d9db83e979398f9af'),('smarter_private.admit_original_treasury_gift(uuid)','07c857f67488e000ecbaf63e083c1c05'),('smarter_private.original_treasury_return_evidence(uuid)','3f2b8626b018cc5d22d9ebe9e6d3fb72'),('smarter_private.admit_original_treasury_return(uuid)','c51b45b085ac1a26f043711804ff8d00'),('smarter_private.cash_initial_funding_receipt(uuid)','e111dad7c0f5d5e3b74710053835caa4'),('smarter_private.original_treasury_participant_gift(jsonb,uuid,timestamptz)','2550e14ef15fd81cc1854b005a63c9a1'),('smarter_private.original_treasury_cash_outcome_evidence(jsonb)','12c94769bbcd6eb2c3349728cdc8512d'),('public.fn_horse_seat_from_treasury(uuid,uuid,integer,numeric,uuid)','4a7cee2cfecdf7a36446c169f754ccd0'),('public.fn_cash_record_original_funding(text,text,uuid,uuid,uuid,uuid,uuid,numeric,numeric,uuid)','6d6075585c4b97d42a33d2759a858c1d'),('public.fn_cash_original_funding_lineage(uuid,uuid,uuid,uuid,timestamptz,timestamptz,boolean)','8269577929892d8634e32dcfac08ff77'),('public.fn_pnl_cash_hand_evidence(uuid,bigint)','43820fe60b759bd93f6838f908122c96'),('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)','a05b2ba1c935d0c1b4addaadaaeaa6f3'),('public.fn_cash_earning_club(uuid,uuid,uuid,uuid,uuid)','ed4a2a6db8fe3a14dcd1ec96f23269e3'),('public.fn_ca_cash_seat_club(uuid,uuid)','148f2246fc0ee3ab11cd86456765e419'),('public.fn_union_pnl_week_hand_lines(uuid,timestamptz,timestamptz,boolean)','9dee2921c7b956281be61a3eb9d7df6e'),('smarter_private.weekly_hand_parts_read(uuid,timestamptz,timestamptz,text,boolean)','d427fd27d163ba72a7dc3cd50866163d'),('smarter_private.weekly_hand_parts_witness(uuid,timestamptz,timestamptz,boolean)','a101812df22c1dfb379ebc325bd7d6d0'),('public.fn_claim_entry_purchase_receipt(text,text,jsonb)','4a10a4e1cfd2794046a6cb8ad1463de6'),('public.fn_horse_seat_from_treasury_before_maintenance_gate(uuid,uuid,integer,numeric,uuid)','ad64ff6223a433108f4f3625de1be3be'),('smarter_private.original_treasury_seat_money_core(uuid,uuid,integer,numeric,uuid)','d768afe805ed480569b44ef107d15675'),('public.fn_union_pnl_cash_outcome_accepted(public.union_pnl_cash_outcomes)','a7c0b003d24f5ae64cf440ce94d52d93'),('public.fn_ca_assert_satellite_value_ticket(uuid )','c309132fdcfa88899920a2969a20cee9'),('public.fn_poker_diamond_tournament(uuid )','c91028508fecc2d02e9003f2bdc2e38d'),('public.fn_tournament_entry_split(numeric,numeric,numeric,boolean )','89cc73d13fe8fbe6905233c8f9f74848'))x(signature,body_md5) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(x.signature);
$function$;

ALTER FUNCTION smarter_private.original_inventory_proof_sources_match() OWNER TO postgres;
REVOKE ALL ON FUNCTION smarter_private.original_inventory_proof_sources_match()
  FROM PUBLIC, anon, authenticated, service_role;

DO $postimage$
DECLARE
  r record;
  v_actual text;
  v_secdef boolean;
BEGIN
  FOR r IN
    SELECT *
    FROM (VALUES
      ('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)', 'a05b2ba1c935d0c1b4addaadaaeaa6f3', true),
      ('smarter_private.original_inventory_proof_sources_match()', '7f572f5b184fb9893307a83c3ef980e0', false)
    ) AS t(sig, expected, secdef)
  LOOP
    v_actual := md5(pg_get_functiondef(r.sig::regprocedure));
    SELECT prosecdef INTO v_secdef FROM pg_proc WHERE oid = r.sig::regprocedure;
    IF v_actual IS DISTINCT FROM r.expected OR v_secdef IS DISTINCT FROM r.secdef THEN
      RAISE EXCEPTION 'CASH_MANIFEST_VACATED_SEAT_20261226_POSTIMAGE_DRIFT: % expected % (secdef=%), got % (secdef=%)',
        r.sig, r.expected, r.secdef, v_actual, v_secdef
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF smarter_private.original_inventory_proof_sources_match() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'CASH_MANIFEST_VACATED_SEAT_20261226_ORIGINAL_INVENTORY_PIN_DRIFT'
      USING ERRCODE = '55000';
  END IF;
END $postimage$;

COMMIT;
