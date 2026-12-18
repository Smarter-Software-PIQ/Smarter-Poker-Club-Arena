-- 20261218170258_daily_9_pm_100_chip_mystery_bounty_20k
--
-- DAILY 100 CHIP MYSTERY BOUNTY, 9:00 PM CHICAGO, 20K GUARANTEED (2026-12-18).
--
-- Owner, 2026-12-18 10:59 Chicago, verbatim: "100 chip daily mystery bounty at
-- 9pm cst 50% of prize pool goes to the mystery bounty pool like always.  20k
-- guarantee".
--
-- 1. NEW Midway series a70c1028-2100: "100 Chip Mystery Bounty - 20K GTD
--    (NLH)", every day, 21:00 America/Chicago. Its terms are the maintained NLH
--    mystery event's (Sunday Night Mystery Bounty, 255eb83a, retired) with the
--    price and guarantee the owner named:
--      entry 100 (90 + 10 fee), bounty 50, guarantee 20,000; 10,000 chips,
--      8 minute levels, 9 handed, big blind ante, late registration through
--      level 10, unlimited rebuys at 100, one add-on at 100.
--    "50% like always" is the platform's own mystery rule
--    (fn_ca_mystery_mtt_terms): half of the whole entry, 50 of 100, funds the
--    mystery pool; the fee comes out of the other half; 100% of that pool is
--    paid from chests from the money on. The bounty pool never reduces what
--    counts toward the guarantee (owner 2026-11-06), so 200 paid entries,
--    rebuys included, cover 20,000. Pinned (featured) like the Nightly 35K and
--    the Sunday 200, the other two guarantees of this size.
-- 2. Monday Knockout (296696e7) moves from 21:00 to 21:30 on Mondays, its only
--    day. It held the same minute, and tournaments never start at the same time
--    (owner 2026-10-16). Price, guarantee and every other term unchanged.
--
-- The catalog grows 145 -> 146 entries. Postimage: 23 active series, 193 weekly
-- starts, 400,250 weekly GTD (was 22 / 186 / 260,250). Both Nightly 35K
-- satellite feeders (f54d66e4, f44bc95c) are checked unchanged and on.
--
-- Chips, not money. No table, trigger, cron or repair loop.
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT count(*) = 1 AND bool_and(s.active AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND s.start_times_utc = ARRAY['21:00'] AND s.time_zone = 'America/Chicago' AND (s.config#>>'{midwayWeeklyTerms,guaranteed_prize}')::numeric = 20000 AND (s.config#>>'{midwayWeeklyTerms,bounty_amount}')::numeric = 50 AND (s.config#>>'{midwayWeeklyTerms,buy_in_amount}')::numeric = 90) FROM public.tournament_schedules s WHERE s.id = 'a70c1028-2100-4000-9000-000000000001'::uuid), false) AND COALESCE((SELECT s.active AND s.start_times_utc = ARRAY['21:30'] FROM public.tournament_schedules s WHERE s.id = '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_new constant text := 'a70c1028-2100-4000-9000-000000000001';
  v_name constant text := '100 Chip Mystery Bounty - 20K GTD (NLH)';
  v_entry jsonb;
  v_projected jsonb;
BEGIN
  IF (SELECT count(*) <> 145
             OR count(*) FILTER (WHERE (e->>'active')::boolean) <> 22
             OR coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc'))
                           FILTER (WHERE (e->>'active')::boolean), 0) <> 186
             OR count(*) FILTER (WHERE e->>'id' = v_new) <> 0
        FROM jsonb_array_elements(v_cat) e) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_cat) e
     WHERE e->>'id' = '296696e7-7789-44f7-85bc-35b2911ef5cd'
       AND (e->>'active')::boolean
       AND e->'days_of_week' = '[1]'::jsonb
       AND e->'start_times_utc' = '["21:00"]'::jsonb) THEN
    RAISE EXCEPTION 'MONDAY_KNOCKOUT_PREIMAGE_CHANGED';
  END IF;

  -- The spawner posts up to 72 hours ahead. A Monday event already posted at
  -- 9:00 PM would be joined by a second one at 9:30 PM.
  IF EXISTS (
    SELECT 1 FROM public.tournaments t
     WHERE t.schedule_id = '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid
       AND t.start_time > now()) THEN
    RAISE EXCEPTION 'MONDAY_KNOCKOUT_ALREADY_POSTED_AT_THE_OLD_TIME';
  END IF;

  SELECT e INTO v_entry FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '255eb83a-6c6d-4757-b04e-e659885705d0'
     AND e->'config'->>'type' = 'mystery_bounty'
     AND (e->'config'->'midwayWeeklyTerms'->>'is_mystery_bounty')::boolean
     AND e->'config'->'midwayWeeklyTerms'->>'game_type' = 'NLH'
     AND (e->'config'->>'mysteryBountyPoolPercent')::numeric = 100
     AND (e->'config'->'midwayWeeklyTerms'->>'mystery_bounty_pool_percent')::numeric = 100;
  IF v_entry IS NULL THEN
    RAISE EXCEPTION 'MYSTERY_TEMPLATE_PREIMAGE_CHANGED';
  END IF;

  v_entry := v_entry || jsonb_build_object(
    'id', v_new,
    'name', v_name,
    'active', true,
    'description', 'Daily Mystery Bounty, 9:00 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb,
    'start_times_utc', '["21:00"]'::jsonb,
    'config', (v_entry->'config') || jsonb_build_object(
      'name', v_name,
      'buyIn', 100,
      'rebuyCost', 100,
      'addOnCost', 100,
      'addonCost', 100,
      'bountyAmount', 50,
      'guaranteedPrize', 20000,
      'maxPlayers', 1000,
      'isFeatured', true,
      'midwaySourceScheduleId', v_new,
      'midwayWeeklyTerms', (v_entry->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', v_name,
        'is_pinned', true,
        'buy_in_amount', 90,
        'buy_in_fee', 10,
        'rebuy_cost', 100,
        'addon_cost', 100,
        'bounty_amount', 50,
        'mystery_bounty_min', 25,
        'mystery_bounty_max', 500,
        'guaranteed_prize', 20000)));

  SELECT jsonb_agg(
           CASE e->>'id'
             WHEN '296696e7-7789-44f7-85bc-35b2911ef5cd' THEN
               jsonb_set(e, '{start_times_utc}', '["21:30"]'::jsonb, true)
             ELSE e END
           ORDER BY ord) || jsonb_build_array(v_entry)
    INTO v_projected
    FROM jsonb_array_elements(v_cat) WITH ORDINALITY AS t(e, ord);

  IF v_projected IS NULL OR jsonb_array_length(v_projected) <> 146 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_FAILED';
  END IF;

  -- Every installed entry survives whole, its config included; the Knockout
  -- differs in its start time only. The new entry carries the sheet marker the
  -- engine reads (server/src/config/fixedBoard.ts isOwnerSheetRow).
  IF EXISTS (
       SELECT 1
         FROM jsonb_array_elements(v_cat) WITH ORDINALITY AS o(e, ord)
         JOIN jsonb_array_elements(v_projected) WITH ORDINALITY AS n(e, ord) USING (ord)
        WHERE n.e IS DISTINCT FROM CASE o.e->>'id'
                WHEN '296696e7-7789-44f7-85bc-35b2911ef5cd'
                  THEN o.e || '{"start_times_utc":["21:30"]}'::jsonb
                ELSE o.e END)
     OR coalesce(v_projected->145->'config'->>'midwayWeeklyRevision', '') <> 'owner-sheet-2026-11-07-v1' THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_TOUCHED_AN_EXISTING_EVENT';
  END IF;

  EXECUTE $create_fn$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
     RETURNS jsonb
     LANGUAGE sql
     STABLE
     SET search_path TO 'pg_catalog', 'public'
    AS $function$
      SELECT $midway_cat$
  $create_fn$ || v_projected::text || $create_fn_end$
      $midway_cat$::jsonb;
    $function$;
  $create_fn_end$;
END
$catalog$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

-- The board rows follow the catalog (a01_tournament_schedule_board_is_hard_coded
-- fills the new row from it). A schema-only rehearsal copy has no board.
UPDATE public.tournament_schedules
   SET updated_at = clock_timestamp()
 WHERE id = '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid;

INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone)
SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid, e->>'name', e->>'description', true,
       ARRAY[0,1,2,3,4,5,6], ARRAY['21:00'], NULL, e->'config', e->>'time_zone'
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
 WHERE e->>'id' = 'a70c1028-2100-4000-9000-000000000001'
   AND EXISTS (SELECT 1 FROM public.tournament_schedules
                WHERE id = '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid);

DO $verify$
DECLARE
  v_n integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_n, v_starts, v_gtd
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
   WHERE (e->>'active')::boolean;
  IF v_n <> 23 OR v_starts <> 193 OR v_gtd <> 400250 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
  END IF;

  -- The Nightly 35K satellite feeders are untouched: on, daily, six starts each.
  IF (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
         AND (e->>'active')::boolean
         AND jsonb_array_length(e->'days_of_week') = 7
         AND jsonb_array_length(e->'start_times_utc') = 6) <> 2 THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDERS_CHANGED';
  END IF;

  -- Nothing else on the active calendar starts with either event.
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) a,
           jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) b
     WHERE a->>'id' IN ('a70c1028-2100-4000-9000-000000000001', '296696e7-7789-44f7-85bc-35b2911ef5cd')
       AND b->>'id' <> a->>'id' AND (b->>'active')::boolean
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(a->'days_of_week') d WHERE b->'days_of_week' @> d)
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(a->'start_times_utc') st WHERE b->'start_times_utc' @> st)) THEN
    RAISE EXCEPTION 'TWO_TOURNAMENTS_START_AT_THE_SAME_TIME';
  END IF;

  IF EXISTS (SELECT 1 FROM public.tournament_schedules
              WHERE id = '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid) THEN
    IF NOT EXISTS (
         SELECT 1 FROM public.tournament_schedules s
          WHERE s.id = 'a70c1028-2100-4000-9000-000000000001'::uuid
            AND s.active AND s.name = '100 Chip Mystery Bounty - 20K GTD (NLH)'
            AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
            AND s.time_zone = 'America/Chicago'
            AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND s.start_times_utc = ARRAY['21:00']
            AND (s.config->>'guaranteedPrize')::numeric = 20000
            AND (s.config#>>'{midwayWeeklyTerms,guaranteed_prize}')::numeric = 20000
            AND (s.config#>>'{midwayWeeklyTerms,buy_in_amount}')::numeric
              + (s.config#>>'{midwayWeeklyTerms,buy_in_fee}')::numeric = 100
            AND (s.config#>>'{midwayWeeklyTerms,bounty_amount}')::numeric = 50)
       OR NOT EXISTS (
         SELECT 1 FROM public.tournament_schedules s
          WHERE s.id = '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid
            AND s.active AND s.days_of_week = ARRAY[1] AND s.start_times_utc = ARRAY['21:30']) THEN
      RAISE EXCEPTION 'MIDWAY_BOARD_ROWS_DID_NOT_FOLLOW_THE_CATALOG';
    END IF;
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE v_cat jsonb;
BEGIN
  v_cat := public.fn_ca_midway_weekly_catalog();
  IF jsonb_array_length(v_cat) <> 146 THEN
    RAISE EXCEPTION 'probe_catalog_len_mismatch: %', jsonb_array_length(v_cat);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
