-- Owner 2026-12-27. Sunday noon Central was empty. Add one weekly NLH
-- rebuy using the Nightly's 40 ten-minute levels and registration rules.
-- First Sunday (Dec 27) at 13:30. The scheduler selects noon from Dec 28.
-- Only the new series is materialized. The scheduler owns individual starts.
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id='dc9d3fa3-01df-4faa-b630-82b040eb40aa' AND active AND days_of_week=ARRAY[0] AND start_times_utc=ARRAY['12:00'] AND time_zone='America/Chicago' AND config @> '{"previousStartTimes":["13:30"],"startTimesEffectiveFrom":"2026-12-28","type":"rebuy","buyIn":25,"startingStack":10000,"guaranteedPrize":10000,"addOnAvailable":true,"addOnCost":25,"rebuyCost":25}'::jsonb)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  series constant uuid := 'dc9d3fa3-01df-4faa-b630-82b040eb40aa';
  title constant text := 'Sunday 10K Rebuy + Add-On (NLH)';
  midway constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_catalog jsonb := public.fn_ca_midway_weekly_catalog();
  event jsonb;
  cfg jsonb;
  terms jsonb;
  posted jsonb;
BEGIN
  SELECT e INTO STRICT event FROM jsonb_array_elements(v_catalog) e
   WHERE e->>'id'='099ac5a4-c866-4acb-917c-31337bf468b1';
  cfg := event->'config';
  terms := cfg->'midwayWeeklyTerms';
  IF (event @> jsonb_build_object('active',true,'club_id',midway,'union_id',midway,
          'time_zone','America/Chicago','interval_minutes',NULL)
      AND cfg @> '{"type":"rebuy","gameVariant":"nlh","isRebuy":true,"addOnAvailable":true,"lateRegistrationLevels":10,"rebuyLevels":12,"buyIn":35}'::jsonb
      AND terms @> '{"buy_in_amount":31.5,"buy_in_fee":3.5,"game_type":"NLH","is_rebuy":true,"add_on_available":true,"late_reg_levels":10,"rebuy_levels":12}'::jsonb
      AND jsonb_array_length(cfg->'blindStructure')=40
      AND cfg->'blindStructure'=(terms->>'blind_structure')::jsonb
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(cfg->'blindStructure') l
                       WHERE l->'durationMinutes' IS DISTINCT FROM '10'::jsonb)) IS NOT TRUE THEN
    RAISE EXCEPTION 'SUNDAY_NOON_TEMPLATE_CHANGED';
  END IF;

  IF EXISTS (SELECT FROM jsonb_array_elements(v_catalog) e WHERE e->>'id'=series::text
             OR (e->>'active')::boolean AND (e->>'name'=title OR
                (e->'days_of_week' @> '[0]'::jsonb AND e->'start_times_utc' ? '12:00')))
     OR EXISTS (SELECT FROM public.tournament_schedules WHERE id=series OR
         (union_id=midway AND active AND (name=title OR (0=ANY(days_of_week) AND '12:00'=ANY(start_times_utc))))) THEN
    RAISE EXCEPTION 'SUNDAY_NOON_ALREADY_BOOKED';
  END IF;

  terms := terms || jsonb_build_object('name',title,'buy_in_amount',22.5,'buy_in_fee',2.5,
    'starting_chips',10000,'guaranteed_prize',10000,'rebuy_cost',25,'rebuy_chips',10000,
    'addon_cost',25,'addon_chips',10000,'short_description',
    '10,000 Chip Guarantee. 10,000 Starting Chips. 10 Minute Levels. Late Registration Through Level 10.');
  cfg := cfg || jsonb_build_object('midwaySourceScheduleId',series,'name',title,
    'previousStartTimes',ARRAY['13:30'],'startTimesEffectiveFrom','2026-12-28',
    'buyIn',25,'startingStack',10000,'guaranteedPrize',10000,'rebuyCost',25,'rebuyChips',10000,
    'addOnCost',25,'addonCost',25,'addOnChips',10000,'addonChips',10000,'midwayWeeklyTerms',terms);
  event := event || jsonb_build_object('id',series,'name',title,'description','Sunday 10K Rebuy + Add-On',
    'days_of_week',ARRAY[0],'start_times_utc',ARRAY['12:00'],'config',cfg);
  v_catalog := v_catalog || jsonb_build_array(event);
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', v_catalog::text));

  IF public.fn_ca_midway_weekly_catalog() IS DISTINCT FROM v_catalog THEN
    RAISE EXCEPTION 'SUNDAY_NOON_CATALOG_MISMATCH';
  END IF;
  -- Schema-only rehearsal has no parent club. Never populate a partial board.
  IF EXISTS (SELECT FROM public.tournament_schedules WHERE union_id=midway) THEN
    INSERT INTO public.tournament_schedules AS s (id,club_id,union_id,name,active,days_of_week,start_times_utc,time_zone,config)
    VALUES (series,midway,midway,title,true,ARRAY[0],ARRAY['12:00'],'America/Chicago',cfg)
    RETURNING to_jsonb(s) INTO STRICT posted;
    IF (posted @> event AND posted->'config'=cfg) IS NOT TRUE THEN
      RAISE EXCEPTION 'SUNDAY_NOON_BOARD_MISMATCH';
    END IF;
  END IF;

  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(v_catalog) e
               WHERE (e->>'active')::boolean AND e->'config'->>'type' = 'satellite'
                 AND e->'days_of_week' = '[0,1,2,3,4,5,6]'::jsonb
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 12, "Sunday 200 Deep Stack": 4, "100 Chip Mystery Bounty (NLH)": 12}'::jsonb
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')) <> 8
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean
            AND e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')) <> 2 THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS';
  END IF;

END $catalog$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF NOT EXISTS (
    SELECT FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
    WHERE e->>'id'='dc9d3fa3-01df-4faa-b630-82b040eb40aa'
      AND e->'days_of_week'='[0]'::jsonb AND e->'start_times_utc'='["12:00"]'::jsonb
      AND e->'config'->'previousStartTimes'='["13:30"]'::jsonb
      AND e->'config'->>'startTimesEffectiveFrom'='2026-12-28'
      AND e->'config' @> '{"buyIn":25,"guaranteedPrize":10000,"startingStack":10000,"rebuyCost":25,"rebuyChips":10000,"addOnCost":25,"addOnChips":10000,"midwayWeeklyTerms":{"buy_in_amount":22.5,"buy_in_fee":2.5,"guaranteed_prize":10000,"starting_chips":10000,"rebuy_cost":25,"addon_cost":25,"rebuy_chips":10000,"addon_chips":10000}}'::jsonb
  ) THEN RAISE EXCEPTION 'SUNDAY_NOON_TERMS_MISMATCH'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
