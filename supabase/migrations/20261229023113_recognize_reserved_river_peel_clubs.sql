-- The river certification uses a distinct label. It must meet the same
-- service, creation, membership, closed-play and full journal checks.
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_retire_cash_fixture(uuid)'::regprocedure)) = 'dfd7905673f51bb46399dfb51c68c66f'
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

DO $before$
BEGIN
 IF md5(pg_get_functiondef('public.fn_ca_retire_cash_fixture(uuid)'::regprocedure)) IS DISTINCT FROM '6eb712644baab5ef8ead7ec8fab6aab5' THEN
   RAISE EXCEPTION 'Cash certification pre-image changed';
 END IF;
END $before$;

CREATE OR REPLACE FUNCTION public.fn_ca_retire_cash_fixture(p_club_id uuid)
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
     'River Peel certification club (reserved certification accounts only)',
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

-- @probe-for: public.fn_ca_retire_cash_fixture
DO $probe$
BEGIN
 IF md5(pg_get_functiondef('public.fn_ca_retire_cash_fixture(uuid)'::regprocedure)) IS DISTINCT FROM 'dfd7905673f51bb46399dfb51c68c66f'
    OR has_function_privilege('authenticated','public.fn_ca_retire_cash_fixture(uuid)','EXECUTE')
    OR has_function_privilege('anon','public.fn_ca_retire_cash_fixture(uuid)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.fn_ca_retire_cash_fixture(uuid)','EXECUTE')
    OR (public.fn_ca_retire_cash_fixture(NULL)->>'success') IS DISTINCT FROM 'false' THEN
   RAISE EXCEPTION 'Unexpected cash certification definition, access or null-input result';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
