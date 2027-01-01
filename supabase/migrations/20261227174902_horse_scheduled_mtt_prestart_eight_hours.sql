-- Reserved by scripts/new-migration.mjs against main and remote branches.
-- Owner December 27, 2026: paid scheduled MTTs open for random direct Horse
-- buy-ins eight hours before start time (free entries retain their 24-hour
-- window), so scheduled tournaments do not show zero players or exclusively
-- satellite winners hours ahead of start.
-- Patch only the qualified installed body of fn_ca_horse_mtt_entry_purchase_window_open;
-- fn_ca_horse_mtt_purchase_window_open delegates directly to it, and
-- fn_register_horse_for_tournament plus all money/capacity/freeze/budget guards
-- remain byte-for-byte intact.
-- @live-proof: public.fn_ca_horse_mtt_entry_purchase_window_open('mtt-v2','REGISTERING',now()+interval '8 hours',now(),180::numeric,20::numeric,false) AND NOT public.fn_ca_horse_mtt_entry_purchase_window_open('mtt-v2','REGISTERING',now()+interval '8 hours 0.001 seconds',now(),180::numeric,20::numeric,false) AND public.fn_ca_horse_mtt_entry_purchase_window_open('mtt-v2','REGISTERING',now()+interval '24 hours',now(),0::numeric,0::numeric,false) AND NOT public.fn_ca_horse_mtt_entry_purchase_window_open('mtt-v2','REGISTERING',now()+interval '24 hours 0.001 seconds',now(),0::numeric,0::numeric,false)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $eighthour$
DECLARE
  v_source text;
  v_definition text;
  v_after text;
  v_before_metadata jsonb;
  v_after_metadata jsonb;
BEGIN
  SELECT p.prosrc, pg_get_functiondef(p.oid),
         jsonb_build_object('owner',p.proowner,'acl',p.proacl,'secdef',p.prosecdef,
           'config',p.proconfig,'volatile',p.provolatile,'parallel',p.proparallel,
           'strict',p.proisstrict,'leakproof',p.proleakproof)
    INTO v_source,v_definition,v_before_metadata
    FROM pg_proc p WHERE p.oid=
      'public.fn_ca_horse_mtt_entry_purchase_window_open(text,text,timestamptz,timestamptz,numeric,numeric,boolean)'::regprocedure;
  IF md5(v_source) IS DISTINCT FROM '4a9e9536cbd0f37dae42b79834ef3fdc' THEN
    RAISE EXCEPTION 'horse_paid_eight_hour_window_preimage_changed';
  END IF;
  v_after := replace(v_definition, 'interval ''1 hour''', 'interval ''8 hours''');
  IF v_after=v_definition OR position('interval ''1 hour''' IN v_after)>0 THEN
    RAISE EXCEPTION 'horse_paid_eight_hour_window_anchor_changed';
  END IF;
  EXECUTE v_after;
  SELECT jsonb_build_object('owner',p.proowner,'acl',p.proacl,'secdef',p.prosecdef,
           'config',p.proconfig,'volatile',p.provolatile,'parallel',p.proparallel,
           'strict',p.proisstrict,'leakproof',p.proleakproof)
    INTO v_after_metadata FROM pg_proc p WHERE p.oid=
      'public.fn_ca_horse_mtt_entry_purchase_window_open(text,text,timestamptz,timestamptz,numeric,numeric,boolean)'::regprocedure;
  IF v_after_metadata IS DISTINCT FROM v_before_metadata THEN
    RAISE EXCEPTION 'horse_paid_eight_hour_window_authority_changed';
  END IF;
END;
$eighthour$;
COMMIT;
