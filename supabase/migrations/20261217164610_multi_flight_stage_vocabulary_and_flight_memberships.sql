-- 20261217164610_multi_flight_stage_vocabulary_and_flight_memberships.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ===========================================================================
--  MULTI-FLIGHT TOURNAMENTS, STEP 1: THE VOCABULARY AND THE MEMBERSHIP RECORD
--  Design: docs/handoffs/club-arena-product-completion/MULTI-DAY-DESIGN.md
--  section 12 (multi-flight, multi-flight-v1).
-- ===========================================================================
--
-- WHAT THIS CHANGES. Cold multi-day tables only. Production holds no row in
-- any of them (the capability is 'planned'; zero plans exist, read
-- 2026-12-17). No column, trigger or constraint of tournaments,
-- tournament_players, table_seats or any other hot table is touched, and no
-- foreign key to a hot table is added (CLAUDE.md section 2 rule 7).
--
--   1. tournament_stage_plans admits the multi-flight capability with its own
--      rule version, and only as a pair: single_flight <-> multi-day-v1,
--      multi_flight <-> multi-flight-v1.
--   2. tournament_stages gains flight_label (NULL on a day, '1A'..'1Z' on a
--      flight); kind admits 'flight'. A flight is always day 1; a day keeps
--      day_no <= stage_no (the single-flight seal still writes day_no =
--      stage_no, unchanged). state admits 'registering' (a later flight that
--      takes entries) and 'cancelled' (an unstarted flight that was refunded).
--      flight_label is sealed like the rest of the structure (its own trigger,
--      so the pinned fn_multi_day_stage_rows_are_rpc_owned is not edited).
--   3. tournament_stage_transitions.kind admits 'flight_start_begin',
--      'flight_start_complete', 'flight_cancel' and 'entries_closed'.
--   4. A bag's clock snapshot and an entitlement may name any LATER stage
--      (a flight's qualifiers go to the merge day, not to the next flight);
--      previously exactly stage + 1.
--   5. New table tournament_flight_memberships: one row per paid flight entry
--      or re-entry, keyed one-to-one on its funding receipt. At most one live
--      membership (registered, playing or qualified) per player per event:
--      re-entry only after elimination, and a qualified player cannot buy a
--      second flight. Written only under the stage-writer marker; DELETE and
--      TRUNCATE refused; identity immutable; state moves only
--      registered -> playing | refunded, playing -> eliminated | qualified.
--   6. tournament_stage_bags.membership_id (NULL for single-flight bags,
--      UNIQUE): each membership yields at most one bag, and each bag at most
--      one entitlement (source_bag_row_id is already UNIQUE).
--
-- ORDER WITH #13526. That pull request widens the same two CHECKs (state
-- 'blocked', kinds 'blocked'/'unblocked') against an EXACT preimage. This file
-- accepts either the original vocabulary or #13526's and keeps 'blocked' /
-- 'unblocked' when present, so it installs before or after it; #13526 must
-- merge FIRST, because its exact preimage check would refuse after this file.
--
-- UNREACHABLE. Nothing writes a flight stage or a membership until the
-- multi-flight seal (step 2) exists and fn_capability_available(
-- 'tournament.multi_day.multi_flight') is true; the capability is 'planned'.
--
-- NO MONEY. No chip, escrow, obligation, rake, ledger or wallet row is read or
-- written. Horses and humans are not distinguished anywhere in this file.
--
-- ROLLBACK (only while tournament_flight_memberships is empty and no plan has
-- capability_id 'tournament.multi_day.multi_flight'): drop the membership
-- table, its two trigger functions, the flight-label trigger and function,
-- tournament_stage_bags.membership_id and tournament_stages.flight_label, and
-- restore the six CHECKs to their preimage text recorded below.
--
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_class c WHERE c.oid = 'public.tournament_flight_memberships'::regclass AND c.relrowsecurity)
-- @live-proof: (SELECT NOT has_table_privilege('authenticated','public.tournament_flight_memberships','SELECT') AND NOT has_table_privilege('anon','public.tournament_flight_memberships','SELECT') AND NOT has_table_privilege('service_role','public.tournament_flight_memberships','INSERT') AND has_table_privilege('service_role','public.tournament_flight_memberships','SELECT'))
-- @live-proof: (SELECT pg_get_constraintdef(oid) LIKE '%''flight''%' FROM pg_catalog.pg_constraint WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_kind_check')
-- @live-proof: (SELECT pg_get_constraintdef(oid) LIKE '%''registering''%''cancelled''%' FROM pg_catalog.pg_constraint WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_state_check')
-- @live-proof: (SELECT pg_get_constraintdef(oid) LIKE '%multi-flight-v1%' FROM pg_catalog.pg_constraint WHERE conrelid = 'public.tournament_stage_plans'::regclass AND conname = 'tournament_stage_plans_capability_pair_check')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
DECLARE
  v_state text;
  v_kind text;
BEGIN
  IF to_regclass('public.tournament_stage_plans') IS NULL
     OR to_regclass('public.tournament_stages') IS NULL
     OR to_regclass('public.tournament_stage_bags') IS NULL
     OR to_regclass('public.tournament_qualification_entitlements') IS NULL
     OR to_regclass('public.tournament_stage_clock_snapshots') IS NULL
     OR to_regprocedure('public.fn_capability_available(text)') IS NULL
     OR to_regclass('public.platform_capabilities') IS NULL THEN
    -- The registry row itself is data (20260924025555 seeds it as 'planned');
    -- the schema-only rehearsal copy holds none, so only the objects are checked.
    RAISE EXCEPTION 'MULTI_FLIGHT_REQUIRES_THE_STAGE_FOUNDATION_AND_CAPABILITY' USING ERRCODE = '55000';
  END IF;
  IF to_regclass('public.tournament_flight_memberships') IS NOT NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_TABLE_NAME_TAKEN' USING ERRCODE = '42P07';
  END IF;
  -- The cold tables must be empty of anything this file reinterprets.
  IF EXISTS (SELECT 1 FROM public.tournament_stage_plans
              WHERE capability_id <> 'tournament.multi_day.single_flight') THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_UNEXPECTED_PLAN' USING ERRCODE = '55000';
  END IF;

  -- Exact preimages: the original vocabulary, or #13526's.
  SELECT pg_get_constraintdef(oid) INTO v_state FROM pg_catalog.pg_constraint
   WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_state_check';
  SELECT pg_get_constraintdef(oid) INTO v_kind FROM pg_catalog.pg_constraint
   WHERE conrelid = 'public.tournament_stage_transitions'::regclass AND conname = 'tournament_stage_transitions_kind_check';
  IF v_state IS DISTINCT FROM 'CHECK ((state = ANY (ARRAY[''planned''::text, ''running''::text, ''day_ending''::text, ''bagged''::text, ''scheduled''::text, ''resuming''::text, ''closed''::text])))'
     AND v_state IS DISTINCT FROM 'CHECK ((state = ANY (ARRAY[''planned''::text, ''running''::text, ''day_ending''::text, ''blocked''::text, ''bagged''::text, ''scheduled''::text, ''resuming''::text, ''closed''::text])))' THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_STAGE_STATE_CHECK_CHANGED: %', v_state USING ERRCODE = '55000';
  END IF;
  IF v_kind IS DISTINCT FROM 'CHECK ((kind = ANY (ARRAY[''seal''::text, ''day_end''::text, ''bag''::text, ''reschedule''::text, ''resume_begin''::text, ''resume_complete''::text])))'
     AND v_kind IS DISTINCT FROM 'CHECK ((kind = ANY (ARRAY[''seal''::text, ''day_end''::text, ''bag''::text, ''reschedule''::text, ''resume_begin''::text, ''resume_complete''::text, ''blocked''::text, ''unblocked''::text])))' THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_TRANSITION_KIND_CHECK_CHANGED: %', v_kind USING ERRCODE = '55000';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_kind_check')
       IS DISTINCT FROM 'CHECK ((kind = ''day''::text))'
     OR (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_check')
       IS DISTINCT FROM 'CHECK ((day_no = stage_no))'
     OR (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stage_plans'::regclass AND conname = 'tournament_stage_plans_capability_id_check')
       IS DISTINCT FROM 'CHECK ((capability_id = ''tournament.multi_day.single_flight''::text))'
     OR (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stage_plans'::regclass AND conname = 'tournament_stage_plans_rule_version_check')
       IS DISTINCT FROM 'CHECK ((rule_version = ''multi-day-v1''::text))'
     OR (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stage_clock_snapshots'::regclass AND conname = 'tournament_stage_clock_snapshots_check1')
       IS DISTINCT FROM 'CHECK ((next_stage_no = (stage_no + 1)))'
     OR (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_qualification_entitlements'::regclass AND conname = 'tournament_qualification_entitlements_check')
       IS DISTINCT FROM 'CHECK ((target_stage_no = (source_stage_no + 1)))' THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_STAGE_CHECK_PREIMAGE_CHANGED' USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- ---------------------------------------------------------------------------
-- 1. THE PLAN: a capability is always paired with its own rule version.
-- ---------------------------------------------------------------------------
ALTER TABLE public.tournament_stage_plans
  DROP CONSTRAINT tournament_stage_plans_capability_id_check,
  DROP CONSTRAINT tournament_stage_plans_rule_version_check,
  ADD CONSTRAINT tournament_stage_plans_capability_pair_check
    CHECK ((capability_id = 'tournament.multi_day.single_flight' AND rule_version = 'multi-day-v1')
        OR (capability_id = 'tournament.multi_day.multi_flight' AND rule_version = 'multi-flight-v1')) NOT VALID;
ALTER TABLE public.tournament_stage_plans VALIDATE CONSTRAINT tournament_stage_plans_capability_pair_check;

-- ---------------------------------------------------------------------------
-- 2. THE STAGES.
-- ---------------------------------------------------------------------------
ALTER TABLE public.tournament_stages ADD COLUMN flight_label text;

DO $stages$
DECLARE
  v_blocked boolean;
BEGIN
  v_blocked := (SELECT pg_get_constraintdef(oid) LIKE '%''blocked''%' FROM pg_catalog.pg_constraint
                 WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_state_check');
  EXECUTE 'ALTER TABLE public.tournament_stages
             DROP CONSTRAINT tournament_stages_kind_check,
             DROP CONSTRAINT tournament_stages_check,
             DROP CONSTRAINT tournament_stages_state_check,
             ADD CONSTRAINT tournament_stages_kind_check
               CHECK ((kind = ''day'' AND flight_label IS NULL AND day_no BETWEEN 1 AND stage_no)
                   OR (kind = ''flight'' AND day_no = 1 AND flight_label IS NOT NULL AND flight_label ~ ''^1[A-Z]$'')) NOT VALID,
             ADD CONSTRAINT tournament_stages_state_check
               CHECK (state IN (''planned'',''registering'',''running'',''day_ending'','
             || CASE WHEN v_blocked THEN '''blocked'',' ELSE '' END
             || '''bagged'',''scheduled'',''resuming'',''closed'',''cancelled'')) NOT VALID';
END
$stages$;
ALTER TABLE public.tournament_stages VALIDATE CONSTRAINT tournament_stages_kind_check;
ALTER TABLE public.tournament_stages VALIDATE CONSTRAINT tournament_stages_state_check;
-- One label per event. A UNIQUE constraint (NULL labels of days are distinct);
-- the table is empty in production and cold, so its index builds at once.
ALTER TABLE public.tournament_stages
  ADD CONSTRAINT tournament_stages_one_flight_label UNIQUE (tournament_id, flight_label);

-- flight_label is part of the sealed structure. A second BEFORE UPDATE trigger,
-- so the pinned writer-rule function keeps its body.
CREATE FUNCTION public.fn_tournament_stage_flight_label_is_sealed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF NEW.flight_label IS DISTINCT FROM OLD.flight_label THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_STRUCTURE_IS_SEALED: flight_label' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_tournament_stage_flight_label_is_sealed() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER tournament_stages_flight_label_sealed
  BEFORE UPDATE OF flight_label ON public.tournament_stages
  FOR EACH ROW EXECUTE FUNCTION public.fn_tournament_stage_flight_label_is_sealed();

-- ---------------------------------------------------------------------------
-- 3. THE TRANSITION KINDS.
-- ---------------------------------------------------------------------------
DO $kinds$
DECLARE
  v_blocked boolean;
BEGIN
  v_blocked := (SELECT pg_get_constraintdef(oid) LIKE '%''unblocked''%' FROM pg_catalog.pg_constraint
                 WHERE conrelid = 'public.tournament_stage_transitions'::regclass
                   AND conname = 'tournament_stage_transitions_kind_check');
  EXECUTE 'ALTER TABLE public.tournament_stage_transitions
             DROP CONSTRAINT tournament_stage_transitions_kind_check,
             ADD CONSTRAINT tournament_stage_transitions_kind_check
               CHECK (kind IN (''seal'',''day_end'',''bag'',''reschedule'',''resume_begin'',''resume_complete'','
             || CASE WHEN v_blocked THEN '''blocked'',''unblocked'',' ELSE '' END
             || '''flight_start_begin'',''flight_start_complete'',''flight_cancel'',''entries_closed'')) NOT VALID';
END
$kinds$;
ALTER TABLE public.tournament_stage_transitions VALIDATE CONSTRAINT tournament_stage_transitions_kind_check;

-- ---------------------------------------------------------------------------
-- 4. A FLIGHT'S QUALIFIERS GO TO THE MERGE DAY.
-- ---------------------------------------------------------------------------
ALTER TABLE public.tournament_stage_clock_snapshots
  DROP CONSTRAINT tournament_stage_clock_snapshots_check1,
  ADD CONSTRAINT tournament_stage_clock_snapshots_check1 CHECK (next_stage_no > stage_no) NOT VALID;
ALTER TABLE public.tournament_stage_clock_snapshots VALIDATE CONSTRAINT tournament_stage_clock_snapshots_check1;
ALTER TABLE public.tournament_qualification_entitlements
  DROP CONSTRAINT tournament_qualification_entitlements_check,
  ADD CONSTRAINT tournament_qualification_entitlements_check CHECK (target_stage_no > source_stage_no) NOT VALID;
ALTER TABLE public.tournament_qualification_entitlements VALIDATE CONSTRAINT tournament_qualification_entitlements_check;

-- ---------------------------------------------------------------------------
-- 5. THE MEMBERSHIP: one row per flight entry or re-entry.
-- ---------------------------------------------------------------------------
CREATE TABLE public.tournament_flight_memberships (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id      uuid NOT NULL,
  flight_stage_no    integer NOT NULL,
  user_id            uuid NOT NULL,
  -- tournament_players.id; one roster row per player per event, reused by a
  -- re-entry. Validated by the writer, not a foreign key (hot table).
  registration_id    uuid NOT NULL,
  -- tournament_participant_funding_receipts.id of the entry or re-entry that
  -- paid for this flight. One receipt, one membership.
  funding_receipt_id uuid NOT NULL UNIQUE,
  operation          text NOT NULL CHECK (operation IN ('entry', 'reentry')),
  state              text NOT NULL DEFAULT 'registered'
                     CHECK (state IN ('registered', 'playing', 'eliminated', 'qualified', 'refunded')),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  state_changed_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  transaction_id     xid8 NOT NULL DEFAULT pg_current_xact_id(),
  FOREIGN KEY (tournament_id, flight_stage_no)
    REFERENCES public.tournament_stages(tournament_id, stage_no) ON DELETE RESTRICT
);
-- Re-entry only after elimination; a qualified player never buys again.
CREATE UNIQUE INDEX tournament_flight_memberships_one_live
  ON public.tournament_flight_memberships (tournament_id, user_id)
  WHERE state IN ('registered', 'playing', 'qualified');
CREATE INDEX tournament_flight_memberships_flight_idx
  ON public.tournament_flight_memberships (tournament_id, flight_stage_no, state);

CREATE FUNCTION public.fn_flight_membership_rows_are_rpc_owned()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_IS_PERMANENT: % refused', TG_OP USING ERRCODE = '55000';
  END IF;
  IF current_setting('app.multi_day_stage_writer', true) IS DISTINCT FROM NEW.tournament_id::text THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_WRITER_REQUIRED: % on tournament_flight_memberships belongs to the flight RPCs', TG_OP
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'registered' THEN
      RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_STARTS_REGISTERED' USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.tournament_stages s
                     JOIN public.tournament_stage_plans p ON p.tournament_id = s.tournament_id
                    WHERE s.tournament_id = NEW.tournament_id AND s.stage_no = NEW.flight_stage_no
                      AND s.kind = 'flight' AND p.capability_id = 'tournament.multi_day.multi_flight') THEN
      RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_NEEDS_A_FLIGHT_STAGE' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tournament_id, NEW.flight_stage_no, NEW.user_id, NEW.registration_id,
      NEW.funding_receipt_id, NEW.operation, NEW.created_at, NEW.transaction_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tournament_id, OLD.flight_stage_no, OLD.user_id, OLD.registration_id,
      OLD.funding_receipt_id, OLD.operation, OLD.created_at, OLD.transaction_id) THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_IDENTITY_IS_IMMUTABLE' USING ERRCODE = '55000';
  END IF;
  IF NEW.state = OLD.state
     OR (OLD.state = 'registered' AND NEW.state IN ('playing', 'refunded'))
     OR (OLD.state = 'playing' AND NEW.state IN ('eliminated', 'qualified')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_TRANSITION_REFUSED: % -> %', OLD.state, NEW.state
    USING ERRCODE = '55000';
END
$fn$;

CREATE FUNCTION public.fn_flight_membership_rows_never_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  RAISE EXCEPTION 'MULTI_FLIGHT_MEMBERSHIP_IS_PERMANENT: TRUNCATE refused' USING ERRCODE = '55000';
END
$fn$;

CREATE TRIGGER tournament_flight_memberships_rpc_owned
  BEFORE INSERT OR UPDATE OR DELETE ON public.tournament_flight_memberships
  FOR EACH ROW EXECUTE FUNCTION public.fn_flight_membership_rows_are_rpc_owned();
CREATE TRIGGER tournament_flight_memberships_no_truncate
  BEFORE TRUNCATE ON public.tournament_flight_memberships
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_flight_membership_rows_never_truncate();
ALTER TABLE public.tournament_flight_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tournament_flight_memberships FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.tournament_flight_memberships TO service_role;
REVOKE ALL ON FUNCTION public.fn_flight_membership_rows_are_rpc_owned() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_flight_membership_rows_never_truncate() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. ONE MEMBERSHIP, AT MOST ONE BAG (and the bag's entitlement is already
--    one-to-one through source_bag_row_id UNIQUE).
-- ---------------------------------------------------------------------------
ALTER TABLE public.tournament_stage_bags
  ADD COLUMN membership_id uuid UNIQUE
    REFERENCES public.tournament_flight_memberships(id) ON DELETE RESTRICT;

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgrelid = 'public.tournament_flight_memberships'::regclass
         AND NOT t.tgisinternal AND t.tgenabled = 'O') <> 2
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
                     WHERE t.tgrelid = 'public.tournament_stages'::regclass
                       AND t.tgname = 'tournament_stages_flight_label_sealed' AND t.tgenabled = 'O')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                 WHERE conrelid IN ('public.tournament_stage_plans'::regclass, 'public.tournament_stages'::regclass,
                                    'public.tournament_stage_transitions'::regclass,
                                    'public.tournament_stage_clock_snapshots'::regclass,
                                    'public.tournament_qualification_entitlements'::regclass)
                   AND contype = 'c' AND NOT convalidated) THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_VOCABULARY_NOT_INSTALLED' USING ERRCODE = '55000';
  END IF;
END
$post$;

COMMIT;
