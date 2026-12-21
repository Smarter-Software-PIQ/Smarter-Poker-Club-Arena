-- Midway funds one reward for a new, verified signup through a member's club link.
-- No historical awards. Only the inviter may request their own earned reward.
-- @live-proof: to_regclass('smarter_private.midway_referral_receipts') IS NOT NULL AND has_function_privilege('authenticated','public.fn_ca_promo_referral(uuid,uuid)','execute') AND NOT has_function_privilege('anon','public.fn_ca_promo_referral(uuid,uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE smarter_private.midway_referral_campaign (
  singleton boolean PRIMARY KEY CHECK (singleton),
  launched_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO smarter_private.midway_referral_campaign(singleton) VALUES (true);
CREATE TABLE smarter_private.midway_referral_receipts (
  referee_id uuid PRIMARY KEY,
  attribution_id uuid NOT NULL UNIQUE,
  inviter_id uuid NOT NULL CHECK (inviter_id <> referee_id),
  club_id uuid NOT NULL,
  phone_hash text NOT NULL UNIQUE,
  op_id uuid NOT NULL UNIQUE,
  transaction_id uuid NOT NULL UNIQUE,
  paid_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE smarter_private.midway_referral_devices (
  device_hash text PRIMARY KEY,
  referee_id uuid NOT NULL REFERENCES smarter_private.midway_referral_receipts(referee_id)
);
CREATE INDEX midway_referral_devices_referee_idx ON smarter_private.midway_referral_devices (referee_id);
ALTER TABLE smarter_private.midway_referral_campaign ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.midway_referral_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.midway_referral_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.midway_referral_campaign, smarter_private.midway_referral_receipts,
  smarter_private.midway_referral_devices FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.ca_money_rpc_registry(proname,status,notes)
VALUES ('fn_ca_promo_referral','system','Inviter-only verified Midway signup reward through fn_promo_disburse, one per account, phone and device.');

-- NULL attribution only reads availability. A tap binds one specific attribution,
-- so a double tap cannot consume a second earned reward.
CREATE FUNCTION public.fn_ca_promo_referral(p_club_id uuid, p_attribution_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public','pg_temp'
SET lock_timeout TO '3s'
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_candidate record;
  v_devices text[];
  v_op uuid := gen_random_uuid();
  v_payment jsonb;
  v_role text := current_setting('request.jwt.claim.role',true);
  v_sub text := current_setting('request.jwt.claim.sub',true);
  v_claims text := current_setting('request.jwt.claims',true);
BEGIN
  IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.club_members cm ON cm.club_id=uc.club_id
                 WHERE uc.union_id=v_union AND uc.club_id=p_club_id AND cm.user_id=v_actor
                   AND cm.status IN ('active','approved')) THEN
    RETURN jsonb_build_object('offered',false);
  END IF;
  IF p_attribution_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('midway-invite:' || p_attribution_id::text,0));
    IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts
               WHERE attribution_id=p_attribution_id AND inviter_id=v_actor AND club_id=p_club_id) THEN
      RETURN jsonb_build_object('offered',true,'paid',true,'replayed',true);
    END IF;
  END IF;

  FOR v_candidate IN
    SELECT a.id, a.user_id, b.phone_hash
      FROM public.club_invite_attributions a
      JOIN public.referrals r ON r.referee_id=a.user_id AND r.referrer_id=a.inviter_id
      JOIN public.profiles p ON p.id=a.user_id
      JOIN auth.users u ON u.id=p.id
      JOIN public.ca_signup_promo_verified_phones b ON b.user_id=p.id
      JOIN smarter_private.midway_referral_campaign c ON u.created_at >= c.launched_at
     WHERE a.inviter_id=v_actor AND a.club_id=p_club_id AND a.user_id<>v_actor
       AND (p_attribution_id IS NULL OR a.id=p_attribution_id)
       AND a.fresh_signup AND a.status IN ('signed_up','verified','joined') AND a.block_reason IS NULL
       AND p.phone_verified AND (p.email_verified OR (u.email_confirmed_at IS NOT NULL
            AND u.raw_app_meta_data->>'provider' IN ('google','apple')))
       AND NOT EXISTS (SELECT 1 FROM public.ca_signup_promo_verified_phones own
                        WHERE own.user_id=v_actor AND own.phone_hash=b.phone_hash)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts paid
                        WHERE paid.referee_id=a.user_id OR paid.phone_hash=b.phone_hash)
     ORDER BY a.claimed_at,a.id
  LOOP
    SELECT array_agg(encode(extensions.digest('midway-invite:'||d.device,'sha256'),'hex') ORDER BY d.device)
      INTO v_devices FROM (
        SELECT DISTINCT lower(s.device_id) AS device FROM public.anti_cheat_device_sightings s
         WHERE s.user_id=v_candidate.user_id
           AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         ORDER BY 1 LIMIT 101
      ) d;
    IF COALESCE(cardinality(v_devices),0) NOT BETWEEN 1 AND 100
       OR EXISTS (SELECT 1 FROM smarter_private.midway_referral_devices WHERE device_hash=ANY(v_devices))
       OR EXISTS (SELECT 1 FROM public.anti_cheat_device_sightings s WHERE s.user_id=v_actor
                   AND encode(extensions.digest('midway-invite:'||lower(s.device_id),'sha256'),'hex')=ANY(v_devices))
    THEN CONTINUE; END IF;
    IF p_attribution_id IS NULL THEN
      RETURN jsonb_build_object('offered',true,'claim',v_candidate.id);
    END IF;
    IF public.fn_platform_frozen() IS NOT FALSE OR public.fn_entry_purchases_frozen() IS NOT FALSE THEN
      RETURN jsonb_build_object('offered',true,'paid',false);
    END IF;

    -- Limit service context to this fixed internal transfer. Any exception,
    -- including a competing identity receipt, rolls back the entire transfer.
    PERFORM set_config('request.jwt.claim.role','service_role',true);
    PERFORM set_config('request.jwt.claim.sub','',true);
    PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
    v_payment := public.fn_promo_disburse('union',v_union,'player',v_actor,10,
      'Midway Verified Club Referral',p_club_id,v_op);
    PERFORM set_config('request.jwt.claim.role',COALESCE(v_role,''),true);
    PERFORM set_config('request.jwt.claim.sub',COALESCE(v_sub,''),true);
    PERFORM set_config('request.jwt.claims',COALESCE(v_claims,''),true);
    IF NOT COALESCE(v_payment @> '{"success":true,"replayed":false,"amount":10}'::jsonb,false)
       OR (v_payment->>'op_id')::uuid IS DISTINCT FROM v_op THEN
      RAISE EXCEPTION 'Referral Credit Unavailable';
    END IF;
    INSERT INTO smarter_private.midway_referral_receipts
      (referee_id,attribution_id,inviter_id,club_id,phone_hash,op_id,transaction_id)
      VALUES(v_candidate.user_id,v_candidate.id,v_actor,p_club_id,v_candidate.phone_hash,v_op,(v_payment->>'transaction_id')::uuid);
    INSERT INTO smarter_private.midway_referral_devices(device_hash,referee_id)
      SELECT unnest(v_devices),v_candidate.user_id;
    RETURN jsonb_build_object('offered',true,'paid',true,'replayed',false);
  END LOOP;
  RETURN jsonb_build_object('offered',true,'paid',false);
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_referral(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_referral(uuid,uuid) TO authenticated;

-- @probe-for: public.fn_ca_promo_referral
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims','{}',true);
  BEGIN
    PERFORM public.fn_ca_promo_referral(gen_random_uuid(),NULL);
    RAISE EXCEPTION 'Signed Out Referral Read Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
