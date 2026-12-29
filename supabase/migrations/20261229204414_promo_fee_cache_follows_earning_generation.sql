-- Late registrations post their receipt after the wallet can already be cached.
-- Reuse the member's bounded receipt window and observe both postings and starts.
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=d95f8e79acb3692aaa3e24f31b611664
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) = 'a80dc1e239dc21ccb6c28a9e776bed6b'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'd95f8e79acb3692aaa3e24f31b611664' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_fee_state_signature';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
SELECT md5(
   'cumulative_4x_20261229|' ||
   (SELECT count(*)::text FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants x ON x.id = u.grant_id
     WHERE x.club_id = p_club AND x.user_id = p_user) || '|' ||
   -- A late registration can post after the last cache read while the
   -- waiting count stays zero. Read this member's receipt index alone.
   (SELECT count(*)::text || ':' || COALESCE(extract(epoch FROM max(f.earned_at))::text, '')
      FROM public.ca_promo_event_fee_consumption_receipts f
     WHERE f.club_id = p_club AND f.player_id = p_user
       AND f.earned_at > clock_timestamp() - interval '7 days') || '|' ||
   -- Entries whose event has not started: when one starts, its fee begins to count.
   (SELECT count(*)::text FROM public.ca_promo_event_fee_consumption_receipts f
      JOIN public.tournament_refund_entitlements e ON e.id = f.entitlement_id
      JOIN public.tournaments t ON t.id = e.tournament_id
     WHERE f.club_id = p_club AND f.player_id = p_user AND f.earned_at > clock_timestamp() - interval '7 days'
       AND t.started_at IS NULL AND t.status IN ('ANNOUNCED', 'REGISTERING')) || '|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user
 );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) TO service_role;
DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'a80dc1e239dc21ccb6c28a9e776bed6b' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_fee_state_signature';
  END IF;
END $postimage$;
-- @probe-for: public.fn_ca_promo_fee_state_signature
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_fee_state_signature(gen_random_uuid(),gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
