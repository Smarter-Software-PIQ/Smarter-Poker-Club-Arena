-- A private certification cash hand can collect both rake and a jackpot drop.
-- Reconcile those receipts before the regular welcome return. Keep every original
-- contribution, rake burn, pool counter, hand and owner reference.
-- @live-proof: to_regprocedure('public.fn_ca_retire_cash_fixture(uuid)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

INSERT INTO public.ca_money_rpc_registry(proname,status,notes) VALUES
 ('unwind_cash_fixture','system','Private verified certification cash fixture only. Return welcome principal after journalled jackpot settlement.'),
 ('fn_ca_retire_cash_fixture','system','Service only. Reconcile closed certification hands, retire the exact residual opening grant and preserve ownership history.')
ON CONFLICT (proname) DO NOTHING;

-- As in the heads-up certifier, the public unused-package check stays intact.
-- Only this private copy accepts historical contributions. All three balances
-- must already be back at the exact seed, with no payout or promo credit.
DO $install$
DECLARE
 src text := pg_get_functiondef('public.fn_unwind_unused_first_club_welcome_package(uuid,uuid)'::regprocedure);
BEGIN
 -- This public dependency is read only. Verify both the derived function
 -- and the untouched public definition in the same transaction below.
 src := replace(src,'public.fn_unwind_unused_first_club_welcome_package(p_club_id uuid, p_operation_id uuid)',
   'smarter_private.unwind_cash_fixture(p_club_id uuid, p_operation_id uuid, p_drop numeric)');
 src := replace(src,'COALESCE(v_bbj.total_contributed,0)<>0','v_bbj.total_contributed IS DISTINCT FROM p_drop');
 src := replace(src,'OR EXISTS(SELECT 1 FROM public.bbj_contributions WHERE pool_id=v_bbj.id)',
   'OR p_drop IS NULL OR p_drop <= 0');
 src := replace(src,'''returned_to_treasury'',jsonb_build_object(',
   '''certification_cash_drop'',p_drop,''returned_to_treasury'',jsonb_build_object(');
 IF position('smarter_private.unwind_cash_fixture(' in src)=0 OR position('certification_cash_drop' in src)=0
    OR position('IS DISTINCT FROM p_drop' in src)=0 OR position('p_drop <= 0' in src)=0 THEN
   RAISE EXCEPTION 'Cash fixture welcome anchors changed';
 END IF;
 EXECUTE src;
END $install$;
REVOKE ALL ON FUNCTION smarter_private.unwind_cash_fixture(uuid,uuid,numeric) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.fn_ca_retire_cash_fixture(p_club_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
SET statement_timeout='5s' SET lock_timeout='150ms' AS $body$
DECLARE
 c public.clubs%ROWTYPE;
 b public.bbj_pools%ROWTYPE;
 felt uuid;
 drops numeric;
 main_part numeric;
 backup_part numeric;
 promo_part numeric;
 rake_paid numeric;
 treasury numeric;
 retired_total numeric;
 impact jsonb;
 result jsonb;
 saved jsonb;
 prior_claims text := current_setting('request.jwt.claims',true);
 prior_sub text := current_setting('request.jwt.claim.sub',true);
BEGIN
 IF coalesce(auth.role(),'') <> 'service_role' AND session_user NOT IN ('postgres','supabase_admin') THEN
   RAISE EXCEPTION 'service_role_only' USING ERRCODE='42501';
 END IF;
 IF p_club_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','club required'); END IF;
 IF public.fn_platform_frozen() THEN RAISE EXCEPTION 'Platform frozen'; END IF;
 PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
 IF NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0)) THEN
   RAISE EXCEPTION 'Fixture cashier hierarchy busy' USING ERRCODE='55P03';
 END IF;
 -- @lifecycle-exclusive-lock: serialize final retirement against new club references and custody.
 SELECT * INTO STRICT c FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 IF c.name IS NULL OR c.name !~ '^Cert RH [0-9]{8}$' OR c.description IS NULL OR c.description NOT IN
    ('River squeeze certification (reserved certification accounts only)',
     'Rabbit hunt certification club (reserved certification accounts only)')
    OR c.asset IS DISTINCT FROM 'chips' OR c.is_public IS DISTINCT FROM false
    OR c.union_id IS NOT NULL OR coalesce(c.is_union,false) OR coalesce(c.is_platform,false)
    OR EXISTS(SELECT FROM public.union_clubs WHERE club_id=c.id OR union_id=c.id)
    OR NOT EXISTS(SELECT FROM public.club_creation_requests WHERE club_id=c.id AND user_id=c.owner_id)
    OR NOT EXISTS(SELECT FROM public.club_welcome_package_receipts WHERE club_id=c.id) THEN
    RAISE EXCEPTION 'Not a private cash certification' USING ERRCODE='42501';
 END IF;
 IF c.lifecycle_status='retired' AND EXISTS(SELECT FROM public.club_welcome_reset_receipts w
      WHERE w.club_id=c.id AND w.actor_id=c.owner_id AND w.result ? 'certification_cash_drop') THEN
   RETURN jsonb_build_object('success',true,'already_retired',true,'club_id',c.id);
 END IF;
 PERFORM 1 FROM public.club_members WHERE club_id=c.id ORDER BY user_id FOR UPDATE;
 IF c.lifecycle_status IS DISTINCT FROM 'active'
    OR NOT EXISTS(SELECT FROM public.club_members WHERE club_id=c.id AND user_id=c.owner_id AND role='owner')
    OR EXISTS(SELECT FROM public.club_members m LEFT JOIN auth.users u ON u.id=m.user_id
       LEFT JOIN public.profiles p ON p.id=m.user_id
       WHERE m.club_id=c.id AND (coalesce(u.email,'') !~ '^ca-customization-cert-postdeploy-[a-z0-9-]+@example[.]invalid$'
         OR u.deleted_at IS NOT NULL OR p.email IS DISTINCT FROM u.email OR p.role IS DISTINCT FROM 'user'
         OR p.is_admin OR p.status IS DISTINCT FROM 'active' OR m.role IS DISTINCT FROM CASE WHEN m.user_id=c.owner_id THEN 'owner' ELSE 'player' END
         OR m.chip_balance IS DISTINCT FROM 0 OR m.promo_balance IS DISTINCT FROM 0
         OR m.credit_used IS DISTINCT FROM 0 OR m.credit_limit IS DISTINCT FROM 0
         OR m.locked_chips IS DISTINCT FROM 0 OR m.held_chips IS DISTINCT FROM 0))
    OR EXISTS(SELECT FROM public.agents WHERE club_id=c.id)
    OR EXISTS(SELECT FROM public.club_welcome_reset_receipts WHERE club_id=c.id) THEN
   RAISE EXCEPTION 'Fixture membership or custody refused';
 END IF;
 SELECT t.id INTO STRICT felt FROM public.tables t WHERE t.club_id=c.id AND t.name='Cert RH'
   AND t.status='closed' AND t.tournament_id IS NULL FOR UPDATE; -- @lifecycle-exclusive-lock: exclude new seat and hand references during retirement.
 IF EXISTS(SELECT FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id
   WHERE t.club_id=c.id AND (s.left_at IS NULL OR s.table_id<>felt OR NOT EXISTS
     (SELECT FROM public.club_members m WHERE m.club_id=c.id AND m.user_id=s.user_id)))
   OR EXISTS(SELECT FROM public.hand_history h JOIN public.tables t ON t.id=h.table_id
      WHERE t.club_id=c.id AND (h.table_id<>felt OR h.ended_at IS NULL OR h.tournament_id IS NOT NULL))
   OR EXISTS(SELECT FROM public.hand_bank_obligation_pending WHERE table_id=felt)
   OR EXISTS(SELECT FROM public.cash_rake_pending WHERE table_id=felt)
   OR EXISTS(SELECT FROM public.hand_wallet_return_pending WHERE club_id=c.id)
   OR EXISTS(SELECT FROM public.tournament_players p JOIN public.tournaments t ON t.id=p.tournament_id WHERE t.club_id=c.id)
   THEN RAISE EXCEPTION 'Fixture play or settlement is unfinished'; END IF;

 SELECT * INTO STRICT b FROM public.bbj_pools WHERE club_id=c.id AND union_id IS NULL FOR UPDATE;
 SELECT sum(x.amount),sum(x.main_portion),sum(x.backup_portion),sum(x.promo_portion)
 INTO drops,main_part,backup_part,promo_part FROM public.bbj_contributions x WHERE x.pool_id=b.id;
 SELECT coalesce(sum(h.rake_amount),0) INTO rake_paid FROM public.hand_history h WHERE h.table_id=felt;
 IF drops IS NULL OR drops<=0 OR drops IS DISTINCT FROM main_part+backup_part+promo_part
   OR EXISTS(SELECT FROM public.bbj_contributions x LEFT JOIN public.hand_history h ON h.id=x.hand_id
     WHERE x.pool_id=b.id AND (x.club_id IS DISTINCT FROM c.id OR x.table_id IS DISTINCT FROM felt
       OR h.table_id IS DISTINCT FROM felt OR x.hand_number IS DISTINCT FROM h.hand_number
       OR h.bbj_amount IS DISTINCT FROM x.amount OR x.amount IS DISTINCT FROM x.main_portion+x.backup_portion+x.promo_portion
       OR least(x.main_portion,x.backup_portion,x.promo_portion)<0))
   OR drops IS DISTINCT FROM (SELECT sum(h.bbj_amount) FROM public.hand_history h WHERE h.table_id=felt)
   OR b.total_contributed IS DISTINCT FROM drops OR b.main_balance IS DISTINCT FROM 100+main_part
   OR b.backup_balance IS DISTINCT FROM backup_part OR b.promo_balance IS DISTINCT FROM 0
   OR c.promo_balance IS DISTINCT FROM promo_part OR b.status IS DISTINCT FROM 'active'
   OR b.merged_into_pool_id IS NOT NULL OR b.total_paid_out IS DISTINCT FROM 0 OR b.hit_count IS DISTINCT FROM 0
   OR EXISTS(SELECT FROM public.bbj_payouts WHERE pool_id=b.id)
   THEN RAISE EXCEPTION 'Unreconciled certification jackpot'; END IF;

 -- The opening principal, posted rake burn and the three destinations must
 -- explain the entire grant. A missing journal leg is never filled in here.
 IF c.chip_treasury IS DISTINCT FROM 99700-drops-rake_paid OR rake_paid<0
   OR NOT EXISTS(SELECT FROM public.ca_mint_ledger WHERE op_id='club-opening-grant:'||c.id
      AND holder_type='club' AND holder_id=c.id AND asset='chips' AND action='mint'
      AND amount=100000 AND balance_before=0 AND balance_after=100000)
   OR NOT EXISTS(SELECT FROM public.chip_transactions WHERE club_id=c.id AND transaction_type='club_opening_grant'
      AND amount=100000 AND balance_after=100000 AND metadata->>'mint_op_id'='club-opening-grant:'||c.id)
   OR NOT EXISTS(
     SELECT 1 FROM public.chip_ledger l WHERE l.club_id=c.id AND l.status='posted'
     HAVING sum(l.amount) FILTER(WHERE l.category='mint')=100000
       AND coalesce(sum(l.amount) FILTER(WHERE l.category='burn'),0)=rake_paid
       AND coalesce(sum(l.amount) FILTER(WHERE l.category='burn' AND l.table_id=felt
            AND l.from_type='table_stack' AND l.to_type='chip_retirement'),0)=rake_paid
       AND sum(l.amount) FILTER(WHERE l.category='bbj_contribution')=drops
       AND coalesce(sum(l.amount) FILTER(WHERE l.category='promo' AND l.from_entity_id=b.id
          AND l.to_type='promo_wallet' AND l.to_entity_id=c.id),0)=promo_part
       AND coalesce(sum(l.amount) FILTER(WHERE l.category='bbj_contribution' AND l.table_id=felt
            AND l.from_type='table_stack' AND l.to_type='bbj_pool' AND l.to_entity_id=b.id
            AND l.to_label='bbj_pools.main_balance'),0)=main_part
       AND coalesce(sum(l.amount) FILTER(WHERE l.category='bbj_contribution' AND l.table_id=felt
            AND l.from_type='table_stack' AND l.to_type='bbj_pool' AND l.to_entity_id=b.id
            AND l.to_label='bbj_pools.backup_balance'),0)=backup_part
       AND coalesce(sum(l.amount) FILTER(WHERE l.category='bbj_contribution' AND l.table_id=felt
            AND l.from_type='table_stack' AND l.to_type='bbj_pool' AND l.to_entity_id=b.id
            AND l.to_label='bbj_pools.promo_balance'),0)=promo_part)
   THEN RAISE EXCEPTION 'Fixture opening grant or posted charges disagree'; END IF;

 -- Same service-only owner attribution as the heads-up certifier. No transfer
 -- to a player, no reversal of the already posted hand rake.
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',c.owner_id,'role','service_role')::text,true);
 PERFORM set_config('request.jwt.claim.sub',c.owner_id::text,true);
 saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
 PERFORM public.fn_ca_declare_ledger('burn','chip_retirement',NULL,NULL,NULL,NULL);
 UPDATE public.bbj_pools SET main_balance=main_balance-main_part,backup_balance=backup_balance-backup_part,
   updated_at=now() WHERE id=b.id;
 UPDATE public.clubs SET promo_balance=promo_balance-promo_part,updated_at=now() WHERE id=c.id;
 PERFORM public.fn_ca_ledger_declaration_restore(saved);

 result := smarter_private.unwind_cash_fixture(c.id,gen_random_uuid(),drops);
 IF result->>'ok' IS DISTINCT FROM 'true' OR (result->>'certification_cash_drop')::numeric IS DISTINCT FROM drops THEN
   RAISE EXCEPTION 'Fixture welcome return refused';
 END IF;
 SELECT chip_treasury INTO STRICT treasury FROM public.clubs WHERE id=c.id;
 impact := public.fn_club_retirement_impact(c.id);
 IF treasury IS DISTINCT FROM 100000-drops-rake_paid OR treasury<0
   OR (impact->>'wallet_chips')::numeric IS DISTINCT FROM treasury
   OR (impact->>'open_obligations')::bigint IS DISTINCT FROM 0
   OR (impact->>'diamonds')::numeric IS DISTINCT FROM 0
   OR (impact->>'inventory_items')::bigint IS DISTINCT FROM 0
   OR (impact->>'running_tables')::int IS DISTINCT FROM 0
   OR (impact->>'active_tournaments')::int IS DISTINCT FROM 0 THEN
   RAISE EXCEPTION 'Fixture still has obligations or residual treasury mismatch: %',impact;
 END IF;
 saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
 PERFORM public.fn_ca_declare_ledger('burn','chip_retirement',NULL,NULL,'cert-cash-retire:'||c.id,NULL);
 UPDATE public.clubs SET chip_treasury=0,updated_at=now() WHERE id=c.id AND chip_treasury=treasury;
 IF NOT FOUND THEN RAISE EXCEPTION 'Fixture treasury changed'; END IF;
 PERFORM public.fn_ca_ledger_declaration_restore(saved);
 SELECT sum(l.amount) INTO retired_total FROM public.chip_ledger l WHERE l.club_id=c.id AND l.status='posted'
     AND l.category='burn' AND l.to_type='chip_retirement';
 IF retired_total IS DISTINCT FROM 100000 THEN
   RAISE EXCEPTION 'Certification grant was not fully retired';
 END IF;
 result := public.fn_retire_settled_club(c.id,c.name,'Closed cash certification, jackpot and rake reconciled');
 IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Fixture retirement refused: %',result; END IF;
 PERFORM set_config('request.jwt.claims',coalesce(prior_claims,''),true);
 PERFORM set_config('request.jwt.claim.sub',coalesce(prior_sub,''),true);
 RETURN result || jsonb_build_object('drop_retired',drops,'rake_already_retired',rake_paid,'treasury_retired',treasury);
END $body$;
REVOKE ALL ON FUNCTION public.fn_ca_retire_cash_fixture(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_retire_cash_fixture(uuid) TO service_role;

-- An immutable owner UUID remains on the retired club. Only the matching
-- settlement receipt distinguishes that historical link from real authority.
CREATE FUNCTION smarter_private.cash_fixture_owner_of_record(p_club uuid,p_owner uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $predicate$
 SELECT EXISTS(SELECT FROM public.clubs c JOIN public.club_welcome_reset_receipts w ON w.club_id=c.id
   WHERE c.id=p_club AND c.owner_id=p_owner AND c.lifecycle_status='retired'
     AND c.name ~ '^Cert RH [0-9]{8}$' AND c.is_public=false AND c.union_id IS NULL
     AND c.chip_treasury=0 AND c.promo_balance=0 AND w.actor_id=p_owner
     AND w.result->>'ok'='true' AND (w.result->>'certification_cash_drop')::numeric>0)
$predicate$;
REVOKE ALL ON FUNCTION smarter_private.cash_fixture_owner_of_record(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Retain all other authority, membership, cashout and credential checks.
DO $owner$
DECLARE
 clean text := pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure);
 verify text := pg_get_functiondef('public.fn_ca_certification_identity_retired(uuid)'::regprocedure);
 owner_test text := 'role = ''owner'' AND smarter_private.cash_fixture_owner_of_record(club_members.club_id,p_user_id)';
BEGIN
 IF md5(clean)<>'29f619e148877b17a7db340e626aa483' OR md5(verify)<>'e96ac4627305be35b1830097c9662aa2' THEN
   RAISE EXCEPTION 'Requalify cash certification owner cleanup';
 END IF;
 clean:=replace(clean,chr(10)||'    IF EXISTS (SELECT 1 FROM public.clubs WHERE owner_id = p_user_id)',
    chr(10)||'    IF EXISTS (SELECT 1 FROM public.clubs WHERE owner_id = p_user_id AND NOT smarter_private.cash_fixture_owner_of_record(id,p_user_id))');
 clean:=replace(clean,'OR (role = ''player'' AND EXISTS (SELECT 1 FROM public.clubs rc WHERE rc.id = club_members.club_id',
    'OR ('||owner_test||') OR (role = ''player'' AND EXISTS (SELECT 1 FROM public.clubs rc WHERE rc.id = club_members.club_id');
 verify:=replace(verify,'FROM public.clubs c WHERE c.owner_id = u.id)',
    'FROM public.clubs c WHERE c.owner_id = u.id AND NOT smarter_private.cash_fixture_owner_of_record(c.id,u.id))');
 IF regexp_count(clean,'cash_fixture_owner_of_record')<>3 OR regexp_count(verify,'cash_fixture_owner_of_record')<>1 THEN
   RAISE EXCEPTION 'Cash fixture owner anchors changed';
 END IF;
 EXECUTE clean;
 EXECUTE verify;
END $owner$;

DO $post$
BEGIN
 IF md5(pg_get_functiondef('public.fn_unwind_unused_first_club_welcome_package(uuid,uuid)'::regprocedure)) <> '31b3749dd0afa5212ccf5ec00140e0ee'
   OR md5(pg_get_functiondef('smarter_private.unwind_cash_fixture(uuid,uuid,numeric)'::regprocedure)) <> 'f0c24af54f4502e87d71ef2e16ee17e3'
   OR md5(pg_get_functiondef('public.cleanup_reserved_certification_account(uuid)'::regprocedure)) <> '0a79a763ca0587592923b37d90a55b3e'
   OR md5(pg_get_functiondef('public.fn_ca_certification_identity_retired(uuid)'::regprocedure)) <> 'a2844fdab817ba76c0ef9e28fc93c47e' THEN
   RAISE EXCEPTION 'Unexpected cash certification post-image';
 END IF;
END $post$;

-- @probe-for: public.fn_ca_retire_cash_fixture
-- @probe-for: public.cleanup_reserved_certification_account
-- @probe-for: public.fn_ca_certification_identity_retired
-- @probe-for: public.fn_unwind_unused_first_club_welcome_package
DO $probe$
DECLARE stranger uuid:=gen_random_uuid();
BEGIN
 IF (public.fn_ca_retire_cash_fixture(NULL)->>'success') IS DISTINCT FROM 'false'
   OR public.fn_ca_certification_identity_retired(stranger)
   OR smarter_private.cash_fixture_owner_of_record(stranger,stranger)
   OR (public.cleanup_reserved_certification_account(stranger)->>'already_removed') IS DISTINCT FROM 'true'
   OR (public.fn_unwind_unused_first_club_welcome_package(stranger,gen_random_uuid())->>'reason') IS DISTINCT FROM 'no_welcome_package'
   OR (smarter_private.unwind_cash_fixture(stranger,gen_random_uuid(),1)->>'reason') IS DISTINCT FROM 'no_welcome_package'
   THEN RAISE EXCEPTION 'Unexpected certification probe response'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
