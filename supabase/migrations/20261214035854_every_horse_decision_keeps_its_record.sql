-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='public.ca_horse_decision_records'::regclass) AND has_table_privilege('service_role','public.ca_horse_decision_records','INSERT') AND has_table_privilege('service_role','public.ca_horse_decision_records','SELECT') AND NOT has_table_privilege('service_role','public.ca_horse_decision_records','UPDATE') AND NOT has_table_privilege('service_role','public.ca_horse_decision_records','DELETE') AND NOT has_table_privilege('anon','public.ca_horse_decision_records','SELECT') AND NOT has_table_privilege('anon','public.ca_horse_decision_records','INSERT') AND NOT has_table_privilege('authenticated','public.ca_horse_decision_records','SELECT') AND NOT has_table_privilege('authenticated','public.ca_horse_decision_records','INSERT') AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.ca_horse_decision_records'::regclass) AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.ca_horse_decision_records'::regclass AND contype='f') AND to_regprocedure('smarter_private.prune_horse_decision_records(integer)') IS NOT NULL
-- 20261214035854_every_horse_decision_keeps_its_record.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- EVERY HORSE DECISION KEEPS ITS RECORD (2026-12-13, PLO lead-20 worker
-- evidence20). RECORD ONLY: no Horse decision changes.
--
-- The December 13 audits could prove only 42% of the week's Horse tournament
-- preflop decisions hand by hand: nothing kept which rule made a decision
-- unless an option changed it, and no per-decision EV was kept where a reader
-- could open it. public.ca_horse_decision_records holds one row per committed
-- hand with a Horse decision: for each accepted Horse decision, the accepted
-- action's ordinal in hand_history.actions, the Horse's seat, the executed (and,
-- when different, the decided) action word, a fallback flag, the deciding route
-- and its trail, the option receipts it carried, and the EV of the chosen action
-- and of the best priced alternative where the engine priced them
-- (server/src/engine/HorseDecisionRecord.ts). The engine writes it after the
-- hand's own commit, detached (server/src/services/HorseDecisionRecords.ts).
--
-- NO CARD AND NO PERSON. A Horse's own dealt cards are already kept by
-- smarter_private.horse_dealt_hole_cards (20261120014240) and join on (hand_id,
-- seat); nothing here repeats them. The CHECK refuses any JSON string that
-- starts with a card (a rank and a suit), so no card list can be stored even by
-- a defective writer. No user id column exists. Horse seats only: the writer
-- keeps a record only when the hand's roster names that player a Horse.
--
-- RETENTION. Horse-only hands follow hand_history_retention_policy
-- .horse_retention_days (8 days, Dan 2026-09-17), the policy for Horse-only
-- data. Hands a person was dealt into are kept 30 days (or the Horse window if
-- that is ever longer): bounded, and long enough for a grade window. pg_cron
-- runs smarter_private.prune_horse_decision_records every ten minutes, bounded.
-- Measured volume (2026-12-13): 44,437 hands in 24 hours (839 with a person),
-- about 10.6 Horse decisions a hand.
--
-- NO HOT TABLE IS TOUCHED. A new empty table, two partial indexes on it, one
-- prune function and one cron job: no foreign key (hand_history is hot), no
-- trigger, no ALTER of any existing relation. It needs no install window.
--
-- NO BROWSER ACCESS. RLS on with no policy; PUBLIC, anon and authenticated
-- hold nothing; service_role inserts and reads and cannot update or delete.
--
-- NO HORSE DECISION CHANGES. Nothing on the decision path reads this table.
--
-- One transaction, one schema-cache reload.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.ca_horse_decision_records (
  hand_id      uuid        NOT NULL,
  played_at    timestamptz NOT NULL,
  has_human    boolean     NOT NULL,
  tournament   boolean     NOT NULL,
  game_variant text        NOT NULL,
  big_blind    numeric     NOT NULL,
  decisions    jsonb       NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ca_horse_decision_records_pkey PRIMARY KEY (hand_id),
  CONSTRAINT ca_horse_decision_records_game_variant CHECK (game_variant ~ '^[a-z0-9_]{1,32}$'),
  CONSTRAINT ca_horse_decision_records_big_blind CHECK (big_blind > 0),
  CONSTRAINT ca_horse_decision_records_decisions_shape CHECK (
    jsonb_typeof(decisions) = 'array'
    AND jsonb_array_length(decisions) BETWEEN 1 AND 400
    AND octet_length(decisions::text) <= 65536
  ),
  CONSTRAINT ca_horse_decision_records_no_card CHECK (decisions::text !~ '"[2-9TJQKA][shdc]')
);

COMMENT ON TABLE public.ca_horse_decision_records IS
  'One row per committed hand with a Horse decision: per accepted Horse decision its ordinal in hand_history.actions, seat, executed/decided action word, fallback flag, deciding route and trail, option receipts, and the EV of the chosen action and the best priced alternative where the engine priced them. Never a card or a person (Horse cards: smarter_private.horse_dealt_hole_cards on hand_id+seat). Internal, never shown to players. Service role only. Written by server/src/services/HorseDecisionRecords.ts. Horse-only hands pruned after horse_retention_days, hands with a person after 30 days.';

CREATE INDEX ca_horse_decision_records_horse_only_played_at
  ON public.ca_horse_decision_records (played_at) WHERE NOT has_human;
CREATE INDEX ca_horse_decision_records_person_played_at
  ON public.ca_horse_decision_records (played_at) WHERE has_human;

ALTER TABLE public.ca_horse_decision_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_horse_decision_records FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.ca_horse_decision_records TO service_role;

CREATE FUNCTION smarter_private.prune_horse_decision_records(p_limit integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, smarter_private
AS $function$
DECLARE
  v_days integer;
  v_limit integer := greatest(least(coalesce(p_limit, 0), 50000), 1);
  v_horse_cut timestamptz;
  v_person_cut timestamptz;
  v_deleted integer := 0;
  v_more integer := 0;
BEGIN
  SELECT greatest(coalesce(horse_retention_days, 8), 1) INTO v_days
    FROM public.hand_history_retention_policy LIMIT 1;
  v_horse_cut := now() - make_interval(days => coalesce(v_days, 8));
  v_person_cut := now() - make_interval(days => greatest(30, coalesce(v_days, 8)));
  -- The oldest rows past their window, one bounded indexed page each.
  DELETE FROM public.ca_horse_decision_records x
   WHERE x.hand_id IN (SELECT hand_id FROM public.ca_horse_decision_records
                        WHERE NOT has_human AND played_at < v_horse_cut
                        ORDER BY played_at LIMIT v_limit);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  DELETE FROM public.ca_horse_decision_records x
   WHERE x.hand_id IN (SELECT hand_id FROM public.ca_horse_decision_records
                        WHERE has_human AND played_at < v_person_cut
                        ORDER BY played_at LIMIT v_limit);
  GET DIAGNOSTICS v_more = ROW_COUNT;
  RETURN v_deleted + v_more;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.prune_horse_decision_records(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.prune_horse_decision_records
-- Runs the real prune: an expired Horse-only row and an expired person row go,
-- a fresh Horse-only row and a 20-day person row stay.
DO $probe$
DECLARE
  v_keep_h uuid := gen_random_uuid();
  v_keep_p uuid := gen_random_uuid();
  v_pruned integer;
BEGIN
  INSERT INTO public.ca_horse_decision_records
    (hand_id, played_at, has_human, tournament, game_variant, big_blind, decisions)
  VALUES
    (gen_random_uuid(), now() - interval '400 days', false, false, 'nlh', 2, '[{"o":3,"s":1,"a":"fold","r":"reference"}]'),
    (gen_random_uuid(), now() - interval '400 days', true, true, 'nlh', 20, '[{"o":3,"s":1,"a":"call","r":"reference"}]'),
    (v_keep_h, now(), false, false, 'nlh', 2, '[{"o":3,"s":1,"a":"fold","r":"reference"}]'),
    (v_keep_p, now() - interval '20 days', true, false, 'plo4', 2, '[{"o":5,"s":2,"a":"check","r":"reference"}]');
  v_pruned := smarter_private.prune_horse_decision_records(10);
  IF v_pruned IS DISTINCT FROM 2
     OR NOT EXISTS (SELECT 1 FROM public.ca_horse_decision_records WHERE hand_id = v_keep_h)
     OR NOT EXISTS (SELECT 1 FROM public.ca_horse_decision_records WHERE hand_id = v_keep_p) THEN
    RAISE EXCEPTION 'HORSE_DECISION_RECORDS_PROBE_PRUNE (%)', v_pruned USING ERRCODE = '55000';
  END IF;
  -- A card can never be stored.
  BEGIN
    INSERT INTO public.ca_horse_decision_records
      (hand_id, played_at, has_human, tournament, game_variant, big_blind, decisions)
    VALUES (gen_random_uuid(), now(), true, false, 'nlh', 2, '[{"o":1,"s":1,"a":"fold","r":"reference","x":["As","Kd"]}]');
    RAISE EXCEPTION 'HORSE_DECISION_RECORDS_PROBE_CARD_STORED' USING ERRCODE = '55000';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $verify$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ca_horse_decision_records'::regclass) THEN
    RAISE EXCEPTION 'ca_horse_decision_records must keep row level security on';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.ca_horse_decision_records', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.ca_horse_decision_records', 'SELECT')
     OR has_table_privilege('service_role', 'public.ca_horse_decision_records', 'UPDATE')
     OR has_table_privilege('service_role', 'public.ca_horse_decision_records', 'DELETE')
     OR has_table_privilege('anon', 'public.ca_horse_decision_records', 'SELECT')
     OR has_table_privilege('anon', 'public.ca_horse_decision_records', 'INSERT')
     OR has_table_privilege('authenticated', 'public.ca_horse_decision_records', 'SELECT')
     OR has_table_privilege('authenticated', 'public.ca_horse_decision_records', 'INSERT') THEN
    RAISE EXCEPTION 'ca_horse_decision_records grants are not service-role insert and read only';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.ca_horse_decision_records'::regclass) THEN
    RAISE EXCEPTION 'ca_horse_decision_records must carry no policy';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conrelid = 'public.ca_horse_decision_records'::regclass AND contype = 'f') THEN
    RAISE EXCEPTION 'ca_horse_decision_records must carry no foreign key';
  END IF;
END
$verify$;

-- periodic-work: retention pruning is the product here: the owner's storage rule (CLAUDE.md 10.5, eight days for Horse-only data) needs old rows removed on a clock; nothing upstream failed or is being caught up.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'horse-decision-records-prune',
      '7,17,27,37,47,57 * * * *',
      $job$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_decision_records(20000);$job$
    );
  END IF;
END
$cron$;

COMMIT;
