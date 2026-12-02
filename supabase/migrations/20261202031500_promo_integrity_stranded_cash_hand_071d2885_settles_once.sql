-- @live-proof: (SELECT count(*)=1 FROM smarter_private.hand_submission_source_corrections WHERE proof->>'proof_version'='20261202031500')
-- @rehearsal-schema-only-exempt: certifies pinned live cash submission 071d2885 after 20261202003458 installs; empty schema dump lacks live hand_submissions and table_seats rows
-- 20261202031500_promo_integrity_nonparticipant_stranded_cash_hand_settles_once.sql
--
-- WHAT WAS WRONG (incidents 7cba5bcb & 8d60fbac, 2026-12-01)
--
-- Cash table 37dc02e9-fc0d-4888-bee2-7e0bc372a10d hand #61654815 (submission
-- 071d2885-11aa-4cae-bd08-7b4c61e23357) was dealt to 8 players at 20:32:03 UTC
-- right after seat 2 cashed out. While the hand was in flight, player 9e5d90d4
-- (carrying 4.46 held chips under ca_promo_integrity_custody case b1778b11)
-- cluster-moved into open seat 2. On hand commit, fn_ca_promo_integrity_accept_hand
-- loaded all active table_stack custody rows at entity_id = 37dc02e9 and raised
-- P0001 held_original_hand_participant_missing because 9e5d90d4 was not in the
-- 8-player p_stacks array.
--
-- The original generation exhausted its replay, and the successor generation
-- spent the hand's ONE financial claim through fn_ca_resume_hand_submission
-- before the root fix (20261202003458) was installed, recording
-- successor_authority_refused / P0001 / held_original_hand_participant_missing
-- in smarter_private.hand_submission_handoff_results. Every table restart since
-- reads successor_financial_refused, stranding table 37dc02e9 (and triggering
-- ClusterMovesExpiring).
--
-- WHAT THIS CHANGES
--
-- Recovery through the existing certified source-correction door (same pattern
-- as 20261121142714, admitted by ANY_CERTIFIED_CASH_CORRECTION_V1 from
-- 20261121185031):
--   1. smarter_private.promo_integrity_nonparticipant_source_correction_proof
--      proves the cause from the hand's own rows against the exact pinned
--      submission digests (request_sha, request_md5, handoff_md5, result_md5):
--      the refusal is exactly P0001 held_original_hand_participant_missing,
--      the handoff is from the original generation, 1 open snapshot exists,
--      8 of 8 original seats are still seated at stack_before, nothing is
--      recorded for the hand, and root fix 20261202003458 is installed.
--   2. Hooks the proof into smarter_private.original_hand_source_correction_proof
--      with exact preimage md5 + single anchor check.
--   3. Certifies submission 071d2885-11aa-4cae-bd08-7b4c61e23357 through
--      smarter_private.certify_original_hand_source_correction. Credits nothing:
--      the engine's own resume settles the retained original hand once via
--      fn_ca_commit_hand_settlement with its original payload.
--
-- MEASURED (read-only, 2026-12-02 03:12 UTC): exactly 1 un-disposed refused
-- submission in production (071d2885); 8/8 original seats at stack_before;
-- 1 open snapshot; 0 failures/claims/disposals/commits/history/permits/outbox/
-- idempotency keys/settlements; 0 dealt players holding integrity custody.
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';
SET LOCAL search_path = public;

DO $guard$BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR NULLIF(current_setting('request.jwt.claims',true),'') IS NOT NULL THEN RAISE EXCEPTION 'promo_nonparticipant_operator_refused' USING ERRCODE='42501';END IF;
 IF public.fn_platform_frozen() IS DISTINCT FROM false OR public.fn_active_maintenance_release_boundary() IS NOT NULL THEN RAISE EXCEPTION 'promo_nonparticipant_freeze_refused';END IF;
 IF EXISTS(SELECT FROM supabase_migrations.schema_migrations WHERE version='20261202031500') THEN RAISE EXCEPTION 'promo_nonparticipant_history_replay';END IF;
 IF NOT EXISTS(SELECT FROM supabase_migrations.schema_migrations WHERE version='20261202003458') THEN RAISE EXCEPTION 'promo_nonparticipant_root_fix_missing';END IF;
 IF to_regprocedure('smarter_private.promo_integrity_nonparticipant_source_correction_proof(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'promo_nonparticipant_proof_exists';END IF;
END $guard$;

CREATE OR REPLACE FUNCTION smarter_private.promo_integrity_nonparticipant_source_correction_proof(e uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE x record;s smarter_private.hand_submissions;h smarter_private.hand_submission_handoffs;z smarter_private.hand_submission_handoff_results;stack_hand uuid;
BEGIN
 -- THE SEATED NON-PARTICIPANT PROMO INTEGRITY REFUSAL, PROVED FROM THE HAND'S OWN ROWS (2026-12-01).
 SELECT * INTO x FROM(VALUES
('071d2885-11aa-4cae-bd08-7b4c61e23357'::uuid,'37dc02e9-fc0d-4888-bee2-7e0bc372a10d'::uuid,61654815::bigint,'8e62c65460ddc87356aadb6a06952d68b8331becb2b6fc0eee85095ef059888f','34cd89ff4869b5cec6ccc64c47805869','747650cf38876b9fd2577f0a2c3e7c4e','f4709776881129e5cc30b14b4ba51ddb')
 )v(submission_id,table_id,hand_number,request_sha,request_md5,handoff_md5,result_md5) WHERE submission_id=e;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT * INTO s FROM smarter_private.hand_submissions WHERE submission_id=e;
 SELECT * INTO h FROM smarter_private.hand_submission_handoffs WHERE submission_id=e;
 SELECT * INTO z FROM smarter_private.hand_submission_handoff_results WHERE submission_id=e;
 IF s.submission_id IS NULL OR h.submission_id IS NULL OR z.submission_id IS NULL THEN RETURN NULL;END IF;
 stack_hand:=md5('ca-hand:'||s.table_id::text||':'||s.hand_number::text||CASE WHEN coalesce(s.request->>'p_ref','')='' THEN '' ELSE ':'||(s.request->>'p_ref') END)::uuid;
 IF s.table_id IS DISTINCT FROM x.table_id OR s.hand_number IS DISTINCT FROM x.hand_number
 OR s.request_hash IS DISTINCT FROM x.request_sha OR encode(sha256(convert_to(s.request::text,'UTF8')),'hex') IS DISTINCT FROM s.request_hash
 OR md5(s.request::text) IS DISTINCT FROM x.request_md5
 OR md5(to_jsonb(h)::text) IS DISTINCT FROM x.handoff_md5 OR md5(to_jsonb(z)::text) IS DISTINCT FROM x.result_md5
 OR h.original_generation IS DISTINCT FROM s.lease_generation OR h.request_hash IS DISTINCT FROM s.request_hash
 OR z.result->>'reason' IS DISTINCT FROM 'successor_authority_refused' OR z.result->>'sqlstate' IS DISTINCT FROM 'P0001'
 OR z.result->>'error' IS DISTINCT FROM 'held_original_hand_participant_missing'
 OR z.result->'success' IS DISTINCT FROM 'false'::jsonb OR z.result->'atomic_hand_commit' IS DISTINCT FROM 'false'::jsonb
 OR NOT EXISTS(SELECT FROM public.tables t WHERE t.id=s.table_id AND t.tournament_id IS NULL AND NOT COALESCE(t.is_deleted,false))
 OR (SELECT count(*) FROM public.hand_state_snapshots a WHERE a.table_id=s.table_id AND a.hand_number=s.hand_number AND NOT a.is_complete) IS DISTINCT FROM 1::bigint
 OR jsonb_typeof(s.request->'p_stacks') IS DISTINCT FROM 'array' OR jsonb_array_length(s.request->'p_stacks')=0
 -- Every original seat is still seated with the stack the hand dealt from.
 OR EXISTS(SELECT FROM jsonb_array_elements(s.request->'p_stacks') o(value) WHERE NOT EXISTS(
  SELECT FROM public.table_seats t WHERE t.table_id=s.table_id AND t.id=(o.value->>'seat_id')::uuid
   AND t.user_id=(o.value->>'user_id')::uuid AND t.joined_at=(o.value->>'seat_joined_at')::timestamptz AND t.left_at IS NULL
   AND t.stack=(o.value->>'stack_before')::numeric))
 -- The root fix (20261202003458) is installed.
 OR NOT EXISTS(SELECT FROM supabase_migrations.schema_migrations WHERE version='20261202003458')
 OR EXISTS(SELECT FROM public.settlement_idempotency_keys c WHERE c.table_id=s.table_id AND c.hand_id=stack_hand)
 OR EXISTS(SELECT FROM public.ca_settlements c WHERE c.settlement_type='hand_stacks' AND c.external_ref=s.table_id::text||':'||stack_hand::text)
 OR EXISTS(SELECT FROM smarter_private.hand_submission_failures f WHERE f.submission_id=e)
 OR EXISTS(SELECT FROM smarter_private.hand_submission_correction_claims c WHERE c.submission_id=e)
 OR EXISTS(SELECT FROM smarter_private.hand_submission_disposals d WHERE d.submission_id=e OR (d.table_id=s.table_id AND d.hand_number=s.hand_number))
 OR EXISTS(SELECT FROM public.hand_atomic_commits c WHERE c.table_id=s.table_id AND c.hand_number>=s.hand_number)
 OR EXISTS(SELECT FROM public.hand_history c WHERE c.table_id=s.table_id AND c.hand_number>=s.hand_number)
 OR EXISTS(SELECT FROM smarter_private.f06_hand_permits c WHERE c.table_id=s.table_id AND c.hand_number>=s.hand_number)
 OR EXISTS(SELECT FROM public.hand_projection_outbox c WHERE c.hand_id=e)
 THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('submission_id',e,'table_id',s.table_id,'hand_number',s.hand_number,'request_hash',s.request_hash,
 'request_md5',x.request_md5,'handoff_md5',x.handoff_md5,'result_md5',x.result_md5,'original_generation',s.lease_generation,
 'scope','cash','source_cause','promo_integrity_seated_nonparticipant_refusal',
 'source_version','20261202003458','proof_version','20261202031500');
END $function$
;
REVOKE ALL ON FUNCTION smarter_private.promo_integrity_nonparticipant_source_correction_proof(uuid) FROM PUBLIC;

DO $install$
DECLARE
 o_d text:=$anchor$ RETURN smarter_private.feeder_promo_position_source_correction_proof(e);
$anchor$;
 n_d text:=$anchor$ proof:=smarter_private.feeder_promo_position_source_correction_proof(e);
 IF proof IS NOT NULL THEN RETURN proof;END IF;
 -- The cash hand a seated non-participant's promo integrity custody stranded (2026-12-01).
 RETURN smarter_private.promo_integrity_nonparticipant_source_correction_proof(e);
$anchor$;
 sig_d constant regprocedure:='smarter_private.original_hand_source_correction_proof(uuid)'::regprocedure;
 d text; before jsonb;
BEGIN
 d:=pg_get_functiondef(sig_d);
 IF md5(d)<>'455ef9e547c87cda70c1e29a21b64eef' THEN RAISE EXCEPTION 'promo_nonparticipant_dispatcher_preimage_refused';END IF;
 IF (length(d)-length(replace(d,o_d,'')))/length(o_d)<>1 THEN RAISE EXCEPTION 'promo_nonparticipant_dispatcher_anchor_refused';END IF;
 SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) INTO before FROM pg_proc p WHERE p.oid=sig_d;
 EXECUTE replace(d,o_d,n_d);
 d:=pg_get_functiondef(sig_d);
 IF (length(d)-length(replace(d,'smarter_private.promo_integrity_nonparticipant_source_correction_proof(e)','')))/length('smarter_private.promo_integrity_nonparticipant_source_correction_proof(e)')<>1
 OR (length(d)-length(replace(d,'smarter_private.feeder_promo_position_source_correction_proof(e)','')))/length('smarter_private.feeder_promo_position_source_correction_proof(e)')<>1
 THEN RAISE EXCEPTION 'promo_nonparticipant_dispatcher_postimage_refused';END IF;
 IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner),p.prosecdef,p.provolatile,p.proacl::text,p.proconfig) FROM pg_proc p WHERE p.oid=sig_d) IS DISTINCT FROM before THEN RAISE EXCEPTION 'promo_nonparticipant_dispatcher_security_refused';END IF;
END $install$;

DO $certify$
DECLARE e constant uuid:='071d2885-11aa-4cae-bd08-7b4c61e23357'; c jsonb;
BEGIN
 IF smarter_private.promo_integrity_nonparticipant_source_correction_proof(e) IS NULL THEN RAISE EXCEPTION 'promo_nonparticipant_proof_refused: %',e;END IF;
 IF smarter_private.original_hand_source_correction_proof(e)->>'proof_version' IS DISTINCT FROM '20261202031500' THEN RAISE EXCEPTION 'promo_nonparticipant_dispatch_refused: %',e;END IF;
 c:=smarter_private.certify_original_hand_source_correction(e);
 IF c->>'certified' IS DISTINCT FROM 'true' OR c->>'financial_payment' IS DISTINCT FROM 'false'
 OR c->'proof'->>'source_cause' IS DISTINCT FROM 'promo_integrity_seated_nonparticipant_refusal' THEN RAISE EXCEPTION 'promo_nonparticipant_certify_refused: %',c;END IF;
 IF (SELECT count(*) FROM smarter_private.hand_submission_source_corrections WHERE submission_id=e)<>1 THEN RAISE EXCEPTION 'promo_nonparticipant_certified_count';END IF;
 IF EXISTS(SELECT FROM smarter_private.hand_submission_correction_claims WHERE submission_id=e) THEN RAISE EXCEPTION 'promo_nonparticipant_claimed_early';END IF;
END $certify$;

COMMIT;
