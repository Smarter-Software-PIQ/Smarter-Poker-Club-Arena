-- 20261217185144_a_chair_cashed_out_before_its_manifest_is_not_an_unchanged_s.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A CHAIR CASHED OUT BEFORE ITS MANIFEST IS NOT AN UNCHANGED STACK
--
-- @live-proof: (SELECT count(*)=1 FROM public.union_pnl_cash_outcome_resolutions WHERE table_id='abb9d0c5-b256-4441-b28d-6d10c950a2e5' AND hand_number=62649848 AND resolution_kind='departed_chair_dealt_after_cashout_settled_late')
-- @live-proof: (SELECT position('departed_chair_cashout_unproven' IN pg_get_functiondef('public.fn_union_pnl_prove_original_unchanged_stack(uuid,bigint)'::regprocedure))>0)
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_pnl_prove_original_unchanged_stack(uuid,bigint)'::regprocedure)) = 'c874a1c81586c81f52a64c31a43a394c')
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_pnl_resolve_original_unchanged_stack(uuid,bigint,text)'::regprocedure)) = 'b365e94cd6221756fd284e8e44ffd4dc')
-- @rehearsal-schema-only-exempt: clears one live hand (#62649848) and re-proves the 3 live unchanged-stack certificates; an empty schema has none of those rows
--
-- Reliability alert MondayCloseBlockerFoundEarly (weekly-payout, key
-- close-blocker:2026-12-21T08:00Z:hands_without_pnl_proof:fade0000...0001):
-- the Midway Union book for the week 2026-12-14..2026-12-21 is held by ONE
-- hand, table abb9d0c5 #62649848 (2026-12-15 04:28:16 UTC), whose outcome is
-- blocked with original_seat_or_starting_stack_unproven for horse d5535d14.
--
-- READ FROM ROWS. The horse's chair (occupancy 78a5b1f9, seat 4) carried
-- 1838.23 out of the accepted hand #62649807 (accepted 04:27:27.68). At
-- 04:27:28.23 a cashout of that chair started (chip_ledger 36821069,
-- table_cashout 1838.23 table_stack -> player_wallet) and its transaction took
-- about 20 s to commit (seat_cashout_receipts 04:27:48.05). The engine build
-- of that night (ef3232e4) treated the slow cashout as not having happened
-- and dealt the chair one more hand from 1838.23. The manifest for #62649848
-- was captured at 04:27:48.09, after the seat had left, so the starting stack
-- could not be proved. The horse won +10.00; the departed-seat route paid it
-- to the wallet (chip_ledger 53b854d4, late_seat_settle, 04:28:16.30). The
-- other two deltas are -9.00 and -1.00, rake 0, so the hand conserves.
--
-- THE ENGINE CAUSE is closed: #13431 (2026-12-15) quarantines an occupancy
-- whose cashout outcome is unconfirmed for 35 s and keeps HorseLifecycleManager
-- from cashing out on a live engine table. Live build a8fc6e79 contains it,
-- and no starting-stack manifest defect has been captured since
-- 2026-12-15 14:16 UTC.
--
-- THE PROOF GAP. fn_union_pnl_prove_original_unchanged_stack refuses
-- intervening funding, applications and seat moves, but not a cashout. On
-- this hand it answered "proven" (unchanged since #62649807) although the
-- chips had left the felt. A certificate that says "unchanged" here would be
-- false. So:
--   1. The proof now looks for the chair's cashout receipt. A cashout that
--      landed at or before the manifest capture is never "unchanged".
--   2. That chair is accepted only as its own class,
--      departed_chair_dealt_after_cashout_settled_late, and only when every
--      fact is on the rows: the cashout started after the accepted
--      predecessor and committed by the capture; it is the one credited,
--      non-tournament receipt of that occupancy, seat, user and table; it
--      returned exactly the dealt stack (= the predecessor's stack_after);
--      exactly one posted table_cashout ledger row of that amount moved it;
--      the hand did not take chips from it (delta >= 0, a departed chair has
--      nothing left to lose); and a positive delta was paid by exactly one
--      posted late_seat_settle row of that amount, between capture and
--      acceptance. Anything else refuses departed_chair_cashout_unproven.
--   3. The constraint admits the new kind and the existing resolver records
--      it (replay of either kind stays idempotent).
-- Every other clause of the proof is byte-for-byte unchanged (anchored
-- replacements against the exact live preimage below). Every existing
-- unchanged-stack certificate is re-proved inside this transaction. No ledger,
-- wallet, outcome, provenance or manifest row is written. The one new row is
-- the per-hand resolution, through the existing hash-bound resolver.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
BEGIN
 IF md5(pg_get_functiondef('public.fn_union_pnl_prove_original_unchanged_stack(uuid,bigint)'::regprocedure)) IS DISTINCT FROM '80a4d9307b599fecc5f16874a61f6304'
 OR md5(pg_get_functiondef('public.fn_union_pnl_resolve_original_unchanged_stack(uuid,bigint,text)'::regprocedure)) IS DISTINCT FROM 'ffdd9ff72d8ce00ebb217b1e1a6b8b92'
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.union_pnl_cash_outcome_resolutions'::regclass
   AND conname='union_pnl_cash_outcome_resolutions_resolution_kind_check' AND md5(pg_get_constraintdef(oid))='ec523b40c04929ac5bb8d46dbf0bce87')
 THEN RAISE EXCEPTION 'DEPARTED_CHAIR_PROOF_PREIMAGE_CHANGED'; END IF;
END $guard$;

ALTER TABLE public.union_pnl_cash_outcome_resolutions
 DROP CONSTRAINT union_pnl_cash_outcome_resolutions_resolution_kind_check,
 ADD CONSTRAINT union_pnl_cash_outcome_resolutions_resolution_kind_check CHECK (resolution_kind = ANY (ARRAY[
  'late_seat_credit_after_roster_snapshot'::text,
  'original_stack_unchanged_since_accepted_predecessor'::text,
  'departed_chair_dealt_after_cashout_settled_late'::text])) NOT VALID;
ALTER TABLE public.union_pnl_cash_outcome_resolutions
 VALIDATE CONSTRAINT union_pnl_cash_outcome_resolutions_resolution_kind_check;

DO $prover$
DECLARE source text; metadata jsonb; actual jsonb; a text; b text;
 anchors text[]:=ARRAY[
  -- declarations
  'prev_receipt public.cash_hand_provenance_receipts%ROWTYPE;',
  -- per-hand reset
  'v_result:=NULL; v_people:=''[]'';',
  -- after the existing intervening-input refusal
  E'RAISE EXCEPTION ''unchanged_stack_refused:intervening_original_input''; END IF;\n',
  -- per-person evidence
  '''intervening_funding_receipts'',0,''current_membership_used'',false));',
  -- certificate kind
  '''resolution_kind'',''original_stack_unchanged_since_accepted_predecessor'','];
 replacements text[]:=ARRAY[
  'prev_receipt public.cash_hand_provenance_receipts%ROWTYPE;'
   ||' v_cash public.seat_cashout_receipts%ROWTYPE; v_departure jsonb; v_departed boolean;'
   ||' v_cashout_ledger uuid[]; v_settle_ledger uuid[];',
  'v_departed:=false; v_result:=NULL; v_people:=''[]'';',
  E'RAISE EXCEPTION ''unchanged_stack_refused:intervening_original_input''; END IF;\n'
  ||E'  -- A chair cashed out at or before this manifest was captured did not carry\n'
  ||E'  -- its stack into the hand unchanged (2026-12-17, #62649848). It is accepted\n'
  ||E'  -- only as a departed chair whose cashout and late settlement are on the rows.\n'
  ||E'  v_departure:=''{}''::jsonb; v_cash:=NULL; v_cashout_ledger:=NULL; v_settle_ledger:=NULL;\n'
  ||E'  SELECT c.* INTO v_cash FROM public.seat_cashout_receipts c WHERE c.occupancy_id=v_occ;\n'
  ||E'  IF v_cash.occupancy_id IS NOT NULL AND v_cash.created_at<=m.captured_at THEN\n'
  ||E'   SELECT array_agg(l.id ORDER BY l.id) INTO v_cashout_ledger FROM public.chip_ledger l\n'
  ||E'    WHERE l.to_entity_id=v_user AND l.created_at>prev_at AND l.created_at<=m.captured_at\n'
  ||E'     AND l.category=''table_cashout'' AND l.status=''posted'' AND l.from_type=''table_stack'' AND l.to_type=''player_wallet''\n'
  ||E'     AND l.from_entity_id=p_table_id;\n'
  ||E'   SELECT array_agg(l.id ORDER BY l.id) INTO v_settle_ledger FROM public.chip_ledger l\n'
  ||E'    WHERE l.to_entity_id=v_user AND l.created_at>=m.captured_at AND l.created_at<=p.accepted_at\n'
  ||E'     AND l.category=''settlement'' AND l.status=''posted'' AND l.from_type=''table_stack'' AND l.to_type=''player_wallet''\n'
  ||E'     AND l.from_entity_id=p_table_id AND split_part(l.idempotency_key,'':'',1)=''late_seat_settle'' AND split_part(l.idempotency_key,'':'',3)=v_user::text;\n'
  ||E'   IF v_cash.created_at<=prev_at OR v_cash.table_id IS DISTINCT FROM p_table_id OR v_cash.user_id IS DISTINCT FROM v_user\n'
  ||E'    OR v_cash.seat_id IS DISTINCT FROM v_seat OR v_cash.receipt->''ok'' IS DISTINCT FROM ''true''::jsonb\n'
  ||E'    OR v_cash.receipt->''credited'' IS DISTINCT FROM ''true''::jsonb OR v_cash.receipt->''tournament_table'' IS DISTINCT FROM ''false''::jsonb\n'
  ||E'    OR v_cash.receipt->>''occupancy_id'' IS DISTINCT FROM v_occ::text OR v_cash.receipt->>''user_id'' IS DISTINCT FROM v_user::text\n'
  ||E'    OR v_cash.receipt->>''table_id'' IS DISTINCT FROM p_table_id::text\n'
  ||E'    OR (v_cash.receipt->>''stack'')::numeric IS DISTINCT FROM v_before OR prev_after IS DISTINCT FROM v_before\n'
  ||E'    OR COALESCE(cardinality(v_cashout_ledger),0)<>1\n'
  ||E'    OR (SELECT l.amount FROM public.chip_ledger l WHERE l.id=v_cashout_ledger[1]) IS DISTINCT FROM v_before\n'
  ||E'    OR v_after<v_before\n'
  ||E'    OR (v_after>v_before AND (COALESCE(cardinality(v_settle_ledger),0)<>1\n'
  ||E'     OR (SELECT l.amount FROM public.chip_ledger l WHERE l.id=v_settle_ledger[1]) IS DISTINCT FROM v_after-v_before))\n'
  ||E'    OR (v_after=v_before AND COALESCE(cardinality(v_settle_ledger),0)<>0) THEN\n'
  ||E'    RAISE EXCEPTION ''unchanged_stack_refused:departed_chair_cashout_unproven''; END IF;\n'
  ||E'   v_departed:=true;\n'
  ||E'   v_departure:=jsonb_build_object(''departed_before_capture'',true,''cashout_receipt_at'',v_cash.created_at,\n'
  ||E'    ''cashout_amount'',v_before,''cashout_ledger_id'',v_cashout_ledger[1],\n'
  ||E'    ''late_settlement'',v_after-v_before,''late_settlement_ledger_id'',v_settle_ledger[1]);\n'
  ||E'  END IF;\n',
  '''intervening_funding_receipts'',0,''current_membership_used'',false)||v_departure);',
  '''resolution_kind'',CASE WHEN v_departed THEN ''departed_chair_dealt_after_cashout_settled_late'' ELSE ''original_stack_unchanged_since_accepted_predecessor'' END,'];
BEGIN
 SELECT pg_get_functiondef(oid),jsonb_build_object('owner',proowner,'acl',proacl,'secdef',prosecdef,'settings',proconfig)
 INTO source,metadata FROM pg_proc WHERE oid='public.fn_union_pnl_prove_original_unchanged_stack(uuid,bigint)'::regprocedure;
 FOR i IN 1..cardinality(anchors) LOOP
  a:=anchors[i]; b:=replacements[i];
  IF (length(source)-length(replace(source,a,'')))/length(a)<>1 THEN
   RAISE EXCEPTION 'DEPARTED_CHAIR_PROOF_ANCHOR_CHANGED:%',i; END IF;
  source:=replace(source,a,b);
 END LOOP;
 EXECUTE source;
 SELECT jsonb_build_object('owner',proowner,'acl',proacl,'secdef',prosecdef,'settings',proconfig) INTO actual
 FROM pg_proc WHERE oid='public.fn_union_pnl_prove_original_unchanged_stack(uuid,bigint)'::regprocedure;
 IF actual IS DISTINCT FROM metadata THEN RAISE EXCEPTION 'DEPARTED_CHAIR_PROOF_AUTHORITY_CHANGED'; END IF;
END $prover$;

DO $resolver$
DECLARE source text; metadata jsonb; actual jsonb;
 a text:='OR v_prior.resolution_kind IS DISTINCT FROM ''original_stack_unchanged_since_accepted_predecessor'' THEN';
 b text:='OR v_prior.resolution_kind NOT IN (''original_stack_unchanged_since_accepted_predecessor'',''departed_chair_dealt_after_cashout_settled_late'') THEN';
BEGIN
 SELECT pg_get_functiondef(oid),jsonb_build_object('owner',proowner,'acl',proacl,'secdef',prosecdef,'settings',proconfig)
 INTO source,metadata FROM pg_proc WHERE oid='public.fn_union_pnl_resolve_original_unchanged_stack(uuid,bigint,text)'::regprocedure;
 IF (length(source)-length(replace(source,a,'')))/length(a)<>1 THEN
  RAISE EXCEPTION 'DEPARTED_CHAIR_RESOLVER_ANCHOR_CHANGED'; END IF;
 EXECUTE replace(source,a,b);
 SELECT jsonb_build_object('owner',proowner,'acl',proacl,'secdef',prosecdef,'settings',proconfig) INTO actual
 FROM pg_proc WHERE oid='public.fn_union_pnl_resolve_original_unchanged_stack(uuid,bigint,text)'::regprocedure;
 IF actual IS DISTINCT FROM metadata THEN RAISE EXCEPTION 'DEPARTED_CHAIR_RESOLVER_AUTHORITY_CHANGED'; END IF;
END $resolver$;

-- Every existing unchanged-stack certificate still proves under the hardened
-- proof with its original kind and evidence hash (none of them was a cashout).
DO $existing$
DECLARE r record; v jsonb;
BEGIN
 FOR r IN SELECT * FROM public.union_pnl_cash_outcome_resolutions
   WHERE resolution_kind='original_stack_unchanged_since_accepted_predecessor' LOOP
  v:=public.fn_union_pnl_prove_original_unchanged_stack(r.table_id,r.hand_number);
  IF v->>'status' IS DISTINCT FROM 'proven'
   OR v->>'resolution_kind' IS DISTINCT FROM r.resolution_kind
   OR v->>'outcome_evidence_md5' IS DISTINCT FROM r.outcome_evidence_md5 THEN
   RAISE EXCEPTION 'DEPARTED_CHAIR_EXISTING_CERTIFICATE_CHANGED:%:%:%',r.table_id,r.hand_number,v; END IF;
 END LOOP;
END $existing$;

-- Record the one blocked hand of the week 2026-12-14..2026-12-21 through the
-- existing hash-bound resolver. It must resolve as the new class, or nothing
-- in this migration is kept.
DO $resolve$
DECLARE v jsonb;
BEGIN
 v:=public.fn_union_pnl_resolve_original_unchanged_stack('abb9d0c5-b256-4441-b28d-6d10c950a2e5'::uuid,62649848,
  'Horse d5535d14 was cashed out for 1838.23 (seat_cashout_receipts 78a5b1f9, committed 20 s late) and the pre-#13431 engine dealt the chair one more hand from that stack; its +10.00 was paid by late_seat_settle 53b854d4, the other deltas -9.00/-1.00, rake 0. Reliability alert MondayCloseBlockerFoundEarly, 2026-12-17.');
 IF v->>'status' NOT IN ('resolved','already_resolved') THEN
  RAISE EXCEPTION 'DEPARTED_CHAIR_HAND_NOT_RESOLVED:%',v; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.union_pnl_cash_outcome_resolutions
   WHERE table_id='abb9d0c5-b256-4441-b28d-6d10c950a2e5' AND hand_number=62649848
    AND resolution_kind='departed_chair_dealt_after_cashout_settled_late') THEN
  RAISE EXCEPTION 'DEPARTED_CHAIR_HAND_WRONG_KIND:%',v; END IF;
 IF NOT (SELECT public.fn_union_pnl_cash_outcome_accepted(o) FROM public.union_pnl_cash_outcomes o
   WHERE o.table_id='abb9d0c5-b256-4441-b28d-6d10c950a2e5' AND o.hand_number=62649848) THEN
  RAISE EXCEPTION 'DEPARTED_CHAIR_HAND_NOT_ACCEPTED'; END IF;
END $resolve$;
COMMIT;
