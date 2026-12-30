-- @live-proof: pg_get_functiondef('smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure) LIKE '%fn_ca_account_promo_eligible%'
-- GATE_PROMO_CAMPAIGN_VERDICT_ELIGIBILITY_20261230
-- Non-engine promo hardening: gate Club Arena promo_campaign_verdict on centralized
-- smarter_private.fn_ca_account_promo_eligible(p_user) so denied/chargeback accounts
-- cannot see or claim promotional campaigns.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_verdict(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v jsonb := smarter_private.promo_campaign_rules(c, p_user, p_club);
  v_host jsonb;
BEGIN
  -- What a player already claimed stays theirs, and staff always see their own card.
  IF v ->> 'state' IN ('hidden', 'claimed', 'pending')
     OR COALESCE(v ->> 'reason', '') IN ('setup', 'club_off', 'host_on')
     OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club AND m.user_id = p_user AND m.role IN ('owner', 'co_owner')) THEN
    RETURN v;
  END IF;
  IF NOT smarter_private.fn_ca_account_promo_eligible(p_user) THEN
    RETURN jsonb_build_object('state', 'hidden', 'reason', 'promo_ineligible', 'would_be', v ->> 'state');
  END IF;
  IF c.kind IN ('deposit_match', 'deposit_reload') THEN
    v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, p_user, p_club, 'player');
    IF NOT (v_host ->> 'on')::boolean THEN
      RETURN jsonb_build_object('state', 'hidden', 'reason', 'host_off', 'would_be', v ->> 'state');
    END IF;
  END IF;
  IF c.holdout_percent > 0
     AND ('x' || left(md5(c.id::text || ':' || p_user::text), 8))::bit(32)::bigint % 100 < c.holdout_percent
     AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_reach r
                      WHERE r.campaign_id = c.id AND r.user_id = p_user AND NOT r.held_out) THEN
    RETURN jsonb_build_object('state', 'hidden', 'reason', 'holdout', 'would_be', v ->> 'state');
  END IF;
  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns, uuid, uuid) TO service_role;

-- @probe-for: smarter_private.promo_campaign_verdict
DO $probe$
DECLARE
  v_c smarter_private.promo_campaigns;
BEGIN
  v_c.id := '00000000-0000-0000-0000-000000000000'::uuid;
  v_c.kind := 'chip_drop';
  v_c.status := 'draft';
  v_c.holdout_percent := 0;
  PERFORM smarter_private.promo_campaign_verdict(
    v_c,
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
