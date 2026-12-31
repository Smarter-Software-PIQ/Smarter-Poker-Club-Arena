-- A failed browser setup retires a pristine welcome grant without a jackpot.
-- The historical owner UUID must survive while Auth and sessions are retired.
-- @live-proof: md5(pg_get_functiondef('smarter_private.cash_fixture_owner_of_record(uuid,uuid)'::regprocedure)) = 'a15ca846b67a588fe54a250aab2da56c'
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
DO $before$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.cash_fixture_owner_of_record(uuid,uuid)'::regprocedure)) <> '5ceece55463206baf397e40139505fac' THEN
   RAISE EXCEPTION 'Unexpected cash fixture owner predicate';
 END IF;
END $before$;
CREATE OR REPLACE FUNCTION smarter_private.cash_fixture_owner_of_record(p_club uuid,p_owner uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $predicate$
 SELECT EXISTS(SELECT FROM public.clubs c JOIN public.club_welcome_reset_receipts w ON w.club_id=c.id
   WHERE c.id=p_club AND c.owner_id=p_owner AND c.lifecycle_status='retired'
     AND c.name ~ '^Cert RH [0-9]{8}$' AND c.is_public=false AND c.union_id IS NULL
     AND c.chip_treasury=0 AND c.promo_balance=0 AND w.actor_id=p_owner
     AND w.result->>'ok'='true' AND (
       (w.result->>'certification_cash_drop')::numeric>0 OR (
         NOT (w.result ? 'certification_cash_drop') AND w.result->>'club_id'=c.id::text
         AND c.description='River Peel certification club (reserved certification accounts only)'
         AND c.asset='chips' AND c.is_platform=false AND NOT coalesce(c.is_union,false)
         AND EXISTS(SELECT FROM public.club_creation_requests WHERE club_id=c.id AND user_id=p_owner)
         AND EXISTS(SELECT FROM public.ca_certification_vip_grants WHERE user_id=p_owner
           AND op_id='rh-cert-vip-'||p_owner AND operator='Club Arena river certification' AND ended_at IS NOT NULL)
         AND (SELECT sum(l.amount) FROM public.chip_ledger l WHERE l.club_id=p_club AND l.status='posted'
           AND l.category='burn' AND l.to_type='chip_retirement')=100000
         AND EXISTS(SELECT FROM public.tables WHERE club_id=c.id AND name='Cert RH' AND status='closed' AND tournament_id IS NULL)
         AND NOT EXISTS(SELECT FROM public.tables t WHERE t.club_id=c.id AND (
           EXISTS(SELECT FROM public.table_seats s WHERE s.table_id=t.id)
           OR EXISTS(SELECT FROM public.cash_hand_participant_manifests m WHERE m.table_id=t.id)
           OR EXISTS(SELECT FROM public.hand_history h WHERE h.table_id=t.id)))
       )))
$predicate$;
REVOKE ALL ON FUNCTION smarter_private.cash_fixture_owner_of_record(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- @probe-for: smarter_private.cash_fixture_owner_of_record
DO $after$
BEGIN
 IF smarter_private.cash_fixture_owner_of_record(NULL,NULL) OR
    md5(pg_get_functiondef('smarter_private.cash_fixture_owner_of_record(uuid,uuid)'::regprocedure)) <> 'a15ca846b67a588fe54a250aab2da56c' THEN
   RAISE EXCEPTION 'Unexpected retired owner behavior';
 END IF;
END $after$;
COMMIT;
