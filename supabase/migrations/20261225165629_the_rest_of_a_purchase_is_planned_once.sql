-- 20261225165629_the_rest_of_a_purchase_is_planned_once.sql
--
-- 20261225031801 found that a purchase spends much of its time in LANGUAGE sql functions, because Postgres plans their
-- queries again on every call, and moved the three most asked to plpgsql. These five are the next largest in the same
-- profile (44 add-ons, December 24): about 7.5 ms of each purchase. The Club Data rollup, the felt and supply totals of
-- the chip-mint guard, "is this table cash felt", and the promo state a purchase reads.
--
-- Each body is taken from the installed function and wrapped, not retyped: same query, arguments, owner, search path and
-- privileges, so the same answers. The plan is kept for the session.
-- @replaces-md5: public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)=de4447706fdc32f7d180871f107af90d
-- @replaces-md5: public.fn_ca_felt_counts_table(uuid)=f927a7f671c765112799d5e36bd552ba
-- @replaces-md5: public.fn_ca_tournament_chip_supply(uuid)=c29dfa4a0ebef95fddeb8a0982ef07e1
-- @replaces-md5: public.fn_ca_tournament_felt_total(uuid)=a2698ca8bafd2a3b76c7ac156d654276
-- @replaces-md5: public.fn_ca_promo_play_through_state(uuid,uuid)=ad1350461ee9161dd2db467bf1e3423b
-- @live-proof: (SELECT count(*) = 5 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE l.lanname = 'plpgsql' AND p.oid IN ('public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamptz)'::regprocedure, 'public.fn_ca_felt_counts_table(uuid)'::regprocedure, 'public.fn_ca_tournament_chip_supply(uuid)'::regprocedure, 'public.fn_ca_tournament_felt_total(uuid)'::regprocedure, 'public.fn_ca_promo_play_through_state(uuid,uuid)'::regprocedure))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $wrap$
DECLARE
  r record;
  v_def text;
  v_body text;
  v_new text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamptz)', 'de4447706fdc32f7d180871f107af90d', 'void'),
    ('public.fn_ca_felt_counts_table(uuid)', 'f927a7f671c765112799d5e36bd552ba', 'value'),
    ('public.fn_ca_tournament_chip_supply(uuid)', 'c29dfa4a0ebef95fddeb8a0982ef07e1', 'value'),
    ('public.fn_ca_tournament_felt_total(uuid)', 'a2698ca8bafd2a3b76c7ac156d654276', 'value'),
    ('public.fn_ca_promo_play_through_state(uuid,uuid)', 'ad1350461ee9161dd2db467bf1e3423b', 'rows')
  ) AS x(sig, was, shape) LOOP
    v_def := pg_get_functiondef(r.sig::regprocedure);
    IF md5(v_def) IS DISTINCT FROM r.was THEN
      RAISE EXCEPTION 'planned-once: pre-image drift in %: %', r.sig, md5(v_def);
    END IF;
    SELECT rtrim(p.prosrc, E' \n\t;') INTO v_body FROM pg_proc p WHERE p.oid = r.sig::regprocedure;
    v_new := CASE r.shape
      WHEN 'value' THEN E'\nBEGIN\n RETURN (' || v_body || E'\n );\nEND;\n'
      WHEN 'rows' THEN E'\n#variable_conflict use_column\nBEGIN\n RETURN QUERY' || v_body || E';\nEND;\n'
      ELSE E'\nBEGIN' || v_body || E';\nEND;\n' END;
    v_def := split_part(v_def, 'AS $function$', 1);
    IF (length(v_def) - length(replace(v_def, E'\n LANGUAGE sql\n', ''))) <> length(E'\n LANGUAGE sql\n') THEN
      RAISE EXCEPTION 'planned-once: % is not one LANGUAGE sql function', r.sig;
    END IF;
    EXECUTE replace(v_def, E'\n LANGUAGE sql\n', E'\n LANGUAGE plpgsql\n') || 'AS $function$' || v_new || '$function$';
    IF r.sig LIKE 'public.fn_ca_%' AND split_part(split_part(r.sig, '.', 2), '(', 1) = ANY (public.fn_ca_guard_watchlist()) THEN
      PERFORM public.fn_ca_declare_guard_redefinition(split_part(split_part(r.sig, '.', 2), '(', 1),
        'migration 20261225165629_the_rest_of_a_purchase_is_planned_once');
    END IF;
  END LOOP;
END $wrap$;

-- Already closed to browsers; stated again so this file says who may ask.
REVOKE ALL ON FUNCTION public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_felt_counts_table(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_chip_supply(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_felt_total(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_state(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_ca_club_data_fact_put_pre_pacific
-- @probe-for: public.fn_ca_felt_counts_table
-- @probe-for: public.fn_ca_tournament_chip_supply
-- @probe-for: public.fn_ca_tournament_felt_total
-- @probe-for: public.fn_ca_promo_play_through_state
DO $probe$
BEGIN
  IF public.fn_ca_felt_counts_table(gen_random_uuid()) IS DISTINCT FROM false
     OR public.fn_ca_tournament_chip_supply(gen_random_uuid()) IS NOT NULL
     OR public.fn_ca_tournament_felt_total(gen_random_uuid()) IS DISTINCT FROM 0
     OR EXISTS (SELECT 1 FROM public.fn_ca_promo_play_through_state(gen_random_uuid(), gen_random_uuid())) THEN
    RAISE EXCEPTION 'a purchase check answers differently for an unknown player, table or event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
