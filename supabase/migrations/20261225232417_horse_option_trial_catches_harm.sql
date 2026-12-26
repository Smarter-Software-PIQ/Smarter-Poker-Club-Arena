-- 20261225232417_horse_option_trial_catches_harm.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @replaces-md5: public.fn_ca_horse_option_trial_terms_are_fixed()=ca3ca4a55189ed501662571936f70299
-- @replaces-md5: public.fn_ca_horse_option_trial_record_admission(text, text, text, text, text)=fc49d59445f4616120f10df91be802bf
-- @replaces-md5: public.fn_ca_horse_option_trial_set(text, text, integer, integer, text, text, numeric, integer, numeric, text)=8083c18b3bacd9cd2dae9f0a09e1270b
-- @replaces-md5: public.fn_ca_horse_option_trial_stop_reason(uuid)=ff3ca9171bacae3b7c6535c2f205ab70
-- @replaces-md5: public.fn_ca_horse_option_trial_effective()=c3ec0628d16d213b1fac3871310ec83b
-- @n-minus-1-safe: the four NOT NULL receipt columns: no serving engine can insert a receipt. It writes one only in a running trial; none exists or ever has (the guard block below refuses otherwise), and no trial can be set until every serving release reports option_trial_harm_capable_seen, whose rows carry all four. An older engine reads a running trial as none.
-- @live-proof: to_regprocedure('public.fn_ca_horse_option_trial_set(text, text, text, text, text)') IS NOT NULL
--
-- A HORSE OPTION TRIAL CATCHES HARM (2026-12-25, PLO lead-26 worker sweepD; lead ruling 2026-12-25: trials are for
-- catching HARM; no one will claim a gain a trial cannot see). STILL DARK: no trial, admission or receipt has ever
-- existed (checked below, and refused if one does), and this file creates none.
--
-- WHAT WAS WRONG with the instrument of 20261203205750, each measured on 30 days of recorded hands before any trial ran:
--   1. It read every decision the option could touch, about 17 for each one it changes, and counted later changed
--      decisions of a hand as if they were separate evidence. A later one exists only because of what the first did.
--      NOW: one receipt per hand, the hand's first changed decision (primary key hand_id, trial_id).
--   2. It compared raw chips, all-in luck included. NOW: luck_free_chips, the runout replaced by the recorded equity.
--   3. Its harm stop (below -2 SE, looked at every five minutes) stopped 15 to 18 of 100 harmless trials. NOW: one
--      boundary, |z| x (n / planned n)^(1/4) past the harm line, and an admission must state the simulated false-stop
--      rate of the whole rule, the cost cap included: at most 5% over the whole trial.
--   4. It could only turn an off option on. NOW: direction turn_off, for an option that is on.
--   5. It never saw a Horse-only hand. NOW: ground `horse` rows. They can stop a trial; nothing here passes an option.
--   6. Its trip check read every row of horse_brain_flush_receipts since the trial's start, with no index on the time it
--      filtered by: 2.4 s at 4 days, 6.7 s at 7, and past 14 days over the 8 s limit of the service role, after which
--      NO stop worked any more, expiry included. The capability check of the set call read the whole table too. NOW:
--      both read a short window through the table's own index on collected_at, and trips are kept on the trial row,
--      where they expire after a day. Harm is looked at first, expiry next, and every check stands alone: one that
--      fails is written down and silences no other. A trial whose harm check fails three times running is stopped.
--   7. 20% and 21 days could not see harm of the size that matters. NOW: 50% and 42 days, only when the lead's admission
--      says "Extended caps: APPROVED".
-- Every term is read from the lead's admission, whose section is hashed; the set call takes no number.
--
-- STOPS, all by the database with no agent running: S1 harm, S2 split, S3 cost (a true cap on the chips the treated hands
-- are behind: an end with no verdict), S4 expiry, S5 three workers tripped within a day, S6 planned sample reached, S7 the
-- option's switch row changed, S8 the harm check itself failing. Anyone stops a trial with fn_ca_horse_option_trial_stop.
--
-- RETENTION. A trial's receipts are deleted 180 days after it ended, in small batches, by the call the engines already
-- make. Its last check, with the final figures, stays on the trial row.
--
-- COMPATIBLE BOTH WAYS. An engine without the harm trial reads the version 2 answer as no trial, and the set call refuses
-- while any serving release has not reported option_trial_harm_capable_seen. An engine with it, on a database without this
-- file, is answered version 1 with no trial.
--
-- UNCHANGED: every switch row, the switch's set function and its Evidence MET check, the refused list, the stop function,
-- every other table, all money.
BEGIN;

SET LOCAL lock_timeout = '3s';

-- The three tables have never held a row. If one does, the shape below would not fit it: stop and look.
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ca_horse_option_trial)
     OR EXISTS (SELECT 1 FROM public.ca_horse_option_trial_admission)
     OR EXISTS (SELECT 1 FROM public.ca_horse_trial_receipts) THEN
    RAISE EXCEPTION 'the trial tables hold rows: this migration is written for tables that never did';
  END IF;
END
$guard$;

ALTER TABLE public.ca_horse_option_trial_admission
  DROP CONSTRAINT ca_horse_option_trial_admission_game_check,
  DROP CONSTRAINT ca_horse_option_trial_admission_replaces_bars_check,
  ALTER COLUMN replaces_bars SET DEFAULT '{}',
  ADD COLUMN terms jsonb NOT NULL,
  ADD CONSTRAINT ca_horse_option_trial_admission_game_check CHECK (game IN ('plo4', 'plo5', 'plo45', 'nlh_cash')) NOT VALID;

ALTER TABLE public.ca_horse_option_trial
  DROP CONSTRAINT ca_horse_option_trial_game_check,
  DROP CONSTRAINT ca_horse_option_trial_share_bp_check,
  DROP CONSTRAINT ca_horse_option_trial_horizon,
  DROP CONSTRAINT ca_horse_option_trial_harm_z_check,
  ALTER COLUMN replaces_bars SET DEFAULT '{}',
  ADD COLUMN direction text NOT NULL CHECK (direction IN ('turn_on', 'turn_off')),
  ADD COLUMN streets text[] NOT NULL,
  ADD COLUMN extended boolean NOT NULL,
  ADD COLUMN sample_person integer NOT NULL CHECK (sample_person BETWEEN 200 AND 20000),
  ADD COLUMN sample_horse integer NOT NULL CHECK (sample_horse BETWEEN 200 AND 50000),
  -- the workers that tripped in the last day: {"<worker id>": "<when>"}
  ADD COLUMN trips jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN harm_check_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN receipts_deleted_at timestamptz,
  ADD CONSTRAINT ca_horse_option_trial_game_check CHECK (game IN ('plo4', 'plo5', 'plo45', 'nlh_cash')) NOT VALID,
  -- 20% and 21 days; 50% and 42 days only on a row its admission approved
  ADD CONSTRAINT ca_horse_option_trial_share_bp_check CHECK (
    share_bp BETWEEN 1 AND CASE WHEN extended THEN 5000 ELSE 2000 END) NOT VALID,
  ADD CONSTRAINT ca_horse_option_trial_horizon CHECK (
    expires_at > starts_at
    AND expires_at <= starts_at + CASE WHEN extended THEN interval '42 days' ELSE interval '21 days' END) NOT VALID,
  -- the harm line: 2.5 to 4 standard errors at the planned sample, further out before it
  ADD CONSTRAINT ca_horse_option_trial_harm_z_check CHECK (harm_z BETWEEN -4.0 AND -2.5) NOT VALID,
  ADD CONSTRAINT ca_horse_option_trial_streets_check CHECK (
    cardinality(streets) BETWEEN 1 AND 4
    AND streets <@ ARRAY['preflop', 'flop', 'turn', 'river']::text[]
    -- the owner's hold: no Hold'em cash preflop decision is ever in a trial
    AND NOT (game = 'nlh_cash' AND 'preflop' = ANY (streets))) NOT VALID;

ALTER TABLE public.ca_horse_trial_receipts
  DROP CONSTRAINT ca_horse_trial_receipts_pkey,
  DROP CONSTRAINT ca_horse_trial_receipts_check,
  ADD COLUMN game text NOT NULL CHECK (game IN ('plo4', 'plo5', 'nlh_cash')),
  ADD COLUMN ground text NOT NULL CHECK (ground IN ('person', 'horse')),
  ADD COLUMN luck_free_chips numeric NOT NULL,
  ADD COLUMN luck_removed boolean NOT NULL,
  ADD CONSTRAINT ca_horse_trial_receipts_pkey PRIMARY KEY (hand_id, trial_id),
  -- a row is a changed decision: the only kind a trial can say anything about
  ADD CONSTRAINT ca_horse_trial_receipts_is_a_change CHECK (
    NOT unread AND (verdict_before <> verdict_after OR size_changed)) NOT VALID;

-- Two phases, as every CHECK on an existing table: added NOT VALID above, validated here (over no row).
ALTER TABLE public.ca_horse_option_trial_admission
  VALIDATE CONSTRAINT ca_horse_option_trial_admission_game_check;
ALTER TABLE public.ca_horse_option_trial
  VALIDATE CONSTRAINT ca_horse_option_trial_game_check,
  VALIDATE CONSTRAINT ca_horse_option_trial_share_bp_check,
  VALIDATE CONSTRAINT ca_horse_option_trial_horizon,
  VALIDATE CONSTRAINT ca_horse_option_trial_harm_z_check,
  VALIDATE CONSTRAINT ca_horse_option_trial_streets_check;
ALTER TABLE public.ca_horse_trial_receipts
  VALIDATE CONSTRAINT ca_horse_trial_receipts_is_a_change;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_terms_are_fixed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a trial row is never deleted (stop it: fn_ca_horse_option_trial_stop)';
  END IF;
  IF OLD.status <> 'running' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'trial % is %: a stopped or expired trial never runs again (a new trial needs a new id)',
      OLD.trial_id, OLD.status;
  END IF;
  IF (NEW.trial_id, NEW.option, NEW.game, NEW.share_bp, NEW.starts_at, NEW.expires_at, NEW.bars_sha256,
      NEW.authority_sha256, NEW.admission_id, NEW.code_version, NEW.replaces_bars, NEW.declared_changes,
      NEW.harm_z, NEW.min_changed, NEW.chip_cap, NEW.direction, NEW.streets, NEW.extended, NEW.sample_person,
      NEW.sample_horse, NEW.actor, NEW.created_at)
     IS DISTINCT FROM
     (OLD.trial_id, OLD.option, OLD.game, OLD.share_bp, OLD.starts_at, OLD.expires_at, OLD.bars_sha256,
      OLD.authority_sha256, OLD.admission_id, OLD.code_version, OLD.replaces_bars, OLD.declared_changes,
      OLD.harm_z, OLD.min_changed, OLD.chip_cap, OLD.direction, OLD.streets, OLD.extended, OLD.sample_person,
      OLD.sample_horse, OLD.actor, OLD.created_at) THEN
    RAISE EXCEPTION 'the terms of trial % are fixed once written (the question is never edited after arming: a new trial needs a new id)',
      OLD.trial_id;
  END IF;
  IF OLD.status <> 'running' AND (NEW.stop_reason, NEW.stopped_at, NEW.stopped_by)
       IS DISTINCT FROM (OLD.stop_reason, OLD.stopped_at, OLD.stopped_by) THEN
    RAISE EXCEPTION 'trial % already ended', OLD.trial_id;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_terms_are_fixed() FROM PUBLIC, anon, authenticated;

-- The lead's admission, read whole from the option's authority file. Its "## Harm trial admission" section holds one
-- "- <Term>: <value>" line per term; the status paragraph names the sha256 of that section (its text between the heading
-- and the next "## ", without the blank lines around it), so no term can change after the question was hashed.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_record_admission(
  p_option text, p_game text, p_path text, p_text text, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_states   text[] := public.fn_ca_horse_option_switch_states(p_option);
  v_lines    text[];
  v_n        integer;
  v_i        integer;
  v_status   text := '';
  v_section  text := '';
  v_said     text;
  v_hash     text;
  v_m        text[];
  t          jsonb := '{}'::jsonb;
  v_key      text;
  v_streets  text[];
  v_decl     text[];
  v_d        text;
  v_extended boolean;
  v_share    integer;
  v_days     integer;
  v_safety   jsonb := '{}'::jsonb;
  v_terms    jsonb;
  v_sha      text;
  v_id       bigint;
BEGIN
  IF NOT public.fn_ca_horse_option_trial_actor_is_lead(p_actor) THEN
    RAISE EXCEPTION 'only the PLO-OWNER lead records a trial admission (actor "PLO-OWNER lead-<n> (Claude session_<id>)"); got %',
      coalesce(p_actor, '(null)');
  END IF;
  IF v_states IS NULL OR NOT (ARRAY['on', 'off']::text[] <@ v_states) OR 'canary' = ANY (v_states) THEN
    RAISE EXCEPTION 'option % cannot be in a trial: not a registered option that takes on and off', coalesce(p_option, '(null)');
  END IF;
  IF p_option = ANY (public.fn_ca_horse_option_trial_refused()) THEN
    RAISE EXCEPTION 'option % cannot be in a trial: a main-thread reader gates on it and would not see the trial', p_option;
  END IF;
  IF p_game IS NULL OR p_game NOT IN ('plo4', 'plo5', 'plo45', 'nlh_cash') THEN
    RAISE EXCEPTION 'a trial game is plo4, plo5, plo45 (both) or nlh_cash (got %)', coalesce(p_game, '(null)');
  END IF;
  IF p_path IS DISTINCT FROM ('docs/horse-option-authority.d/' || p_option || '.md') THEN
    RAISE EXCEPTION 'the authority file of option % is docs/horse-option-authority.d/%.md (got %)',
      p_option, p_option, coalesce(p_path, '(null)');
  END IF;
  IF p_text IS NULL OR length(p_text) NOT BETWEEN 1 AND 2000000 THEN
    RAISE EXCEPTION 'the whole authority file text is required (1 to 2,000,000 characters)';
  END IF;
  -- the status paragraph: the first paragraph under the "# " title (as fn_ca_horse_option_switch_record_authority)
  v_lines := string_to_array(p_text, E'\n');
  v_n := coalesce(array_length(v_lines, 1), 0);
  v_i := 1;
  WHILE v_i <= v_n AND left(v_lines[v_i], 2) <> '# ' LOOP v_i := v_i + 1; END LOOP;
  IF v_i > v_n THEN RAISE EXCEPTION 'the authority file of option % has no "# " title', p_option; END IF;
  v_i := v_i + 1;
  WHILE v_i <= v_n AND v_lines[v_i] ~ '^\s*$' LOOP v_i := v_i + 1; END LOOP;
  WHILE v_i <= v_n AND v_lines[v_i] !~ '^\s*$' AND left(v_lines[v_i], 1) <> '#' LOOP
    v_status := v_status || CASE WHEN v_status = '' THEN '' ELSE ' ' END || v_lines[v_i];
    v_i := v_i + 1;
  END LOOP;
  v_m := regexp_match(regexp_replace(v_status, '\*', '', 'g'),
                      'HARM TRIAL ADMITTED for ' || p_game || ' question ([0-9a-f]{64})');
  IF v_m IS NULL THEN
    RAISE EXCEPTION 'the status paragraph of option % does not state "HARM TRIAL ADMITTED for % question <sha256>"', p_option, p_game;
  END IF;
  v_said := v_m[1];
  v_i := 1;
  WHILE v_i <= v_n AND v_lines[v_i] !~ '^## Harm trial admission\s*$' LOOP v_i := v_i + 1; END LOOP;
  IF v_i > v_n THEN RAISE EXCEPTION 'the authority file of option % has no "## Harm trial admission" section', p_option; END IF;
  v_i := v_i + 1;
  WHILE v_i <= v_n AND left(v_lines[v_i], 3) <> '## ' LOOP
    v_section := v_section || v_lines[v_i] || E'\n';
    v_m := regexp_match(v_lines[v_i], '^- ([A-Z][A-Za-z0-9 ]{0,30}): (.*)$');
    IF v_m IS NOT NULL THEN
      IF t ? v_m[1] THEN RAISE EXCEPTION 'the admission names "%" twice', v_m[1]; END IF;
      t := t || jsonb_build_object(v_m[1], btrim(v_m[2]));
    END IF;
    v_i := v_i + 1;
  END LOOP;
  v_hash := encode(sha256(convert_to(btrim(v_section, E' \t\r\n'), 'UTF8')), 'hex');
  IF v_hash <> v_said THEN
    RAISE EXCEPTION 'the admission section of option % hashes to %, the status paragraph says %: a term changed after the question was hashed',
      p_option, v_hash, v_said;
  END IF;

  FOREACH v_key IN ARRAY ARRAY['Question', 'Direction', 'Streets', 'Share', 'Days', 'Harm line', 'Cost cap',
                               'Person sample', 'Horse sample', 'False stops', 'Can see', 'Exposure', 'Rollback'] LOOP
    IF coalesce(t ->> v_key, '') = '' THEN
      RAISE EXCEPTION 'the harm trial admission of option % has no "- %: ..." line', p_option, v_key;
    END IF;
  END LOOP;
  IF length(t ->> 'Question') NOT BETWEEN 80 AND 4000 THEN
    RAISE EXCEPTION 'the question is stated in 80 to 4000 characters';
  END IF;
  IF length(t ->> 'Can see') < 80 THEN
    RAISE EXCEPTION 'what the trial can and cannot see, at the hands a day it will really get, is stated in 80 characters or more';
  END IF;
  IF length(t ->> 'Exposure') < 40 OR length(t ->> 'Rollback') < 40 THEN
    RAISE EXCEPTION 'exposure (chips a day) and rollback are stated in 40 characters or more each';
  END IF;
  FOREACH v_key IN ARRAY ARRAY['Share', 'Days', 'Cost cap', 'Person sample', 'Horse sample'] LOOP
    IF t ->> v_key !~ '^[0-9]{1,6}$' THEN
      RAISE EXCEPTION 'the term "%" is one whole number (got %)', v_key, t ->> v_key;
    END IF;
  END LOOP;
  IF t ->> 'Harm line' !~ '^[0-9]\.[0-9]{1,2}$' OR (t ->> 'Harm line')::numeric NOT BETWEEN 2.5 AND 4.0 THEN
    RAISE EXCEPTION 'the harm line is 2.5 to 4.0 standard errors at the planned sample (got %)', t ->> 'Harm line';
  END IF;
  -- the false-stop rate is simulated on the option's own recorded outcomes before the trial: 5% over the whole trial
  v_m := regexp_match(t ->> 'False stops', '^([0-9]{1,2}(?:\.[0-9]{1,2})?)% ');
  IF v_m IS NULL OR v_m[1]::numeric > 5 THEN
    RAISE EXCEPTION 'the admission states the simulated share of harmless trials the whole rule would stop, 5%% at most, as "- False stops: <n>%% <how>" (got %)',
      left(t ->> 'False stops', 80);
  END IF;
  IF t ->> 'Direction' NOT IN ('turn_on', 'turn_off') THEN
    RAISE EXCEPTION 'the direction is turn_on or turn_off (got %)', t ->> 'Direction';
  END IF;
  SELECT array_agg(btrim(x)) INTO v_streets FROM unnest(string_to_array(t ->> 'Streets', ',')) x;
  IF NOT (v_streets <@ ARRAY['preflop', 'flop', 'turn', 'river']::text[])
     OR cardinality(v_streets) <> (SELECT count(DISTINCT x) FROM unnest(v_streets) x) THEN
    RAISE EXCEPTION 'the streets are named once each from preflop, flop, turn, river (got %)', t ->> 'Streets';
  END IF;
  IF p_game = 'nlh_cash' AND 'preflop' = ANY (v_streets) THEN
    RAISE EXCEPTION 'no Hold''em cash preflop decision is ever in a trial (owner hold)';
  END IF;
  IF t ? 'Extended caps' AND t ->> 'Extended caps' <> 'APPROVED' THEN
    RAISE EXCEPTION '"- Extended caps:" is APPROVED or left out (got %)', t ->> 'Extended caps';
  END IF;
  v_extended := t ? 'Extended caps';
  v_share := (t ->> 'Share')::integer;
  v_days := (t ->> 'Days')::integer;
  IF v_share NOT BETWEEN 1 AND (CASE WHEN v_extended THEN 5000 ELSE 2000 END)
     OR v_days NOT BETWEEN 1 AND (CASE WHEN v_extended THEN 42 ELSE 21 END) THEN
    RAISE EXCEPTION 'a trial treats 1..2000 basis points of hands for 1..21 days; 5000 and 42 only with "- Extended caps: APPROVED" (got % for % days)',
      v_share, v_days;
  END IF;
  SELECT coalesce(array_agg(btrim(x)), '{}') INTO v_decl
    FROM unnest(string_to_array(coalesce(t ->> 'Declared changes', ''), ',')) x WHERE btrim(x) NOT IN ('', 'none');
  FOREACH v_d IN ARRAY v_decl LOOP
    IF v_d !~ '^(?:(?:ip|oop):)?(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$' AND v_d <> 'stackoff' THEN
      RAISE EXCEPTION 'declared change % is not [ip:|oop:]<kind>><kind> or stackoff', v_d;
    END IF;
  END LOOP;
  IF t ->> 'Direction' = 'turn_on' THEN
    -- an option that is off enters only with every safety bar recorded passed
    FOREACH v_key IN ARRAY ARRAY['E1', 'E1b', 'E2', 'E3', 'E4', 'E5', 'E6'] LOOP
      IF coalesce(t ->> v_key, '') !~ '^PASS\M' THEN
        RAISE EXCEPTION 'option % cannot enter a trial: safety bar % is not recorded PASS (a safety failure is never routed to a trial)',
          p_option, v_key;
      END IF;
      v_safety := v_safety || jsonb_build_object(v_key, t ->> v_key);
    END LOOP;
  ELSE
    IF length(coalesce(t ->> 'Off state', '')) < 80 THEN
      RAISE EXCEPTION 'turning option % off needs "- Off state:" (80+ characters): what a Horse does without it and why that is safe',
        p_option;
    END IF;
    v_safety := jsonb_build_object('Off state', t ->> 'Off state');
  END IF;
  v_terms := jsonb_build_object(
    'direction', t ->> 'Direction', 'streets', to_jsonb(v_streets), 'share_bp', v_share, 'days', v_days,
    'extended', v_extended, 'harm_line', (t ->> 'Harm line')::numeric, 'cost_cap', (t ->> 'Cost cap')::integer,
    'sample_person', (t ->> 'Person sample')::integer, 'sample_horse', (t ->> 'Horse sample')::integer,
    'false_stops', t ->> 'False stops', 'can_see', t ->> 'Can see', 'exposure', t ->> 'Exposure', 'rollback', t ->> 'Rollback');
  v_sha := encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
  INSERT INTO public.ca_horse_option_trial_admission
    (option, game, authority_path, authority_sha256, bars_sha256, safety, offline_reason, declared_changes, terms,
     checked_by)
  VALUES (p_option, p_game, p_path, v_sha, v_hash, v_safety, t ->> 'Question', v_decl, v_terms, p_actor)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('admission_id', v_id, 'option', p_option, 'game', p_game, 'authority_sha256', v_sha,
                            'question_sha256', v_hash, 'declared_changes', to_jsonb(v_decl), 'terms', v_terms);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_record_admission(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_record_admission(text, text, text, text, text) TO service_role;

-- The set call takes no number: every term is the admission's.
DROP FUNCTION public.fn_ca_horse_option_trial_set(text, text, integer, integer, text, text, numeric, integer, numeric, text);
CREATE FUNCTION public.fn_ca_horse_option_trial_set(
  p_option text, p_game text, p_question_sha256 text, p_code_version text, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_adm     record;
  v_state   text;
  v_need    text;
  v_running uuid;
  v_id      uuid;
  v_at      timestamptz := now();
  v_end     timestamptz;
  v_rel     text;
BEGIN
  IF NOT public.fn_ca_horse_option_trial_actor_is_lead(p_actor) THEN
    RAISE EXCEPTION 'only the PLO-OWNER lead sets a trial (actor "PLO-OWNER lead-<n> (Claude session_<id>)"); got %',
      coalesce(p_actor, '(null)');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ca_horse_option_trial'));
  SELECT x.trial_id INTO v_running FROM public.ca_horse_option_trial x WHERE x.status = 'running';
  IF v_running IS NOT NULL THEN
    RAISE EXCEPTION 'trial % is running: one trial at a time', v_running;
  END IF;
  SELECT * INTO v_adm FROM public.ca_horse_option_trial_admission a
  WHERE a.option = p_option AND a.game = p_game AND a.bars_sha256 = p_question_sha256
    AND a.checked_at > v_at - interval '2 hours'
  ORDER BY a.checked_at DESC, a.id DESC LIMIT 1;
  IF v_adm.id IS NULL THEN
    RAISE EXCEPTION 'option % has no harm trial admission for % with question % recorded in the last 2 hours (fn_ca_horse_option_trial_record_admission reads its authority file first)',
      p_option, p_game, coalesce(p_question_sha256, '(null)');
  END IF;
  IF p_option = ANY (public.fn_ca_horse_option_trial_refused()) THEN
    RAISE EXCEPTION 'option % cannot be in a trial', p_option;
  END IF;
  v_need := CASE v_adm.terms ->> 'direction' WHEN 'turn_off' THEN 'on' ELSE 'off' END;
  SELECT s.state INTO v_state FROM public.ca_horse_style_switch s WHERE s.option = p_option;
  IF v_state IS DISTINCT FROM v_need THEN
    RAISE EXCEPTION 'a % trial of option % runs only while its switch row is % (it is %)',
      v_adm.terms ->> 'direction', p_option, v_need, coalesce(v_state, 'without a row');
  END IF;
  -- The serving builds read harm trials: every release that flushed Horse counters in the last 30 minutes must have
  -- reported option_trial_harm_capable_seen in that window (collected_at: the time this table is indexed by).
  SELECT r.source_release INTO v_rel
  FROM public.horse_brain_flush_receipts r
  WHERE r.collected_at > v_at - interval '30 minutes'
  GROUP BY r.source_release
  HAVING NOT bool_or(r.fires @> '[{"feature": "option_trial_harm_capable_seen"}]'::jsonb)
  LIMIT 1;
  IF v_rel IS NOT NULL THEN
    RAISE EXCEPTION 'release % serves Horse decisions and does not read harm trials (no option_trial_harm_capable_seen in 30 minutes)', v_rel;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.horse_brain_flush_receipts r
                 WHERE r.collected_at > v_at - interval '30 minutes'
                   AND r.fires @> '[{"feature": "option_trial_harm_capable_seen"}]'::jsonb) THEN
    RAISE EXCEPTION 'no serving build has reported option_trial_harm_capable_seen in the last 30 minutes';
  END IF;
  v_end := v_at + make_interval(days => (v_adm.terms ->> 'days')::integer);
  INSERT INTO public.ca_horse_option_trial
    (option, game, direction, streets, share_bp, extended, starts_at, expires_at, bars_sha256, authority_sha256,
     admission_id, code_version, declared_changes, harm_z, min_changed, chip_cap, sample_person, sample_horse, actor)
  VALUES (p_option, p_game, v_adm.terms ->> 'direction',
          ARRAY(SELECT jsonb_array_elements_text(v_adm.terms -> 'streets')), (v_adm.terms ->> 'share_bp')::integer,
          (v_adm.terms ->> 'extended')::boolean, v_at, v_end, v_adm.bars_sha256, v_adm.authority_sha256, v_adm.id,
          p_code_version, v_adm.declared_changes, -(v_adm.terms ->> 'harm_line')::numeric, 50,
          (v_adm.terms ->> 'cost_cap')::numeric, (v_adm.terms ->> 'sample_person')::integer,
          (v_adm.terms ->> 'sample_horse')::integer, p_actor)
  RETURNING trial_id INTO v_id;
  RETURN jsonb_build_object('trial_id', v_id, 'option', p_option, 'game', p_game, 'starts_at', v_at,
                            'expires_at', v_end, 'terms', v_adm.terms);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_set(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_set(text, text, text, text, text) TO service_role;

-- HARM, COST AND SAMPLE of one trial: its receipts only (one trial's, by index; tens of thousands of rows at most).
--
-- THE HARM RULE. One row is one hand's first changed decision. For each ground the option's effect is the mean of the
-- hands where it was on minus the mean where it was off, in big blinds with the all-in luck removed, in standard errors.
-- It is compared with the line
--     harm line x (N / n)^(1/4)      n = rows so far, N = the ground's planned sample; never under the harm line itself
-- so the early looks are stricter than the last one, and looking every five minutes for weeks stops a harmless option
-- about as rarely as looking once at a slightly stricter line. Past its planned sample a ground is still watched, at the
-- harm line. No look before min_changed rows on each side. The option harms when it is past the line downwards. In a
-- turn_off trial the hands without the option can be the worse ones: past the line upwards stops it too. In a turn_on
-- trial that side is not a harm, so nothing happens, and nothing is said about it: a trial never claims a gain.
-- S3, THE COST CAP, is not a finding: when the treated hands with a person still in are chip_cap chips behind what the
-- same number of untreated ones made (luck removed), the trial ends, whatever the reason, with no verdict.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_harm(p_trial_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  t         record;
  c         record;
  v_plan    integer;
  v_se      numeric;
  v_line    numeric;
  v_behind  numeric;
  v_grounds jsonb := '{}'::jsonb;
  v_stop    jsonb;
  v_full    boolean := false;
BEGIN
  SELECT * INTO t FROM public.ca_horse_option_trial WHERE trial_id = p_trial_id;
  IF t.trial_id IS NULL THEN RETURN NULL; END IF;
  FOR c IN
    SELECT g.ground,
           count(r.*)                                                                 AS n,
           count(r.*) FILTER (WHERE r.arm = 'on')                                     AS n_on,
           count(r.*) FILTER (WHERE r.arm = 'off')                                    AS n_off,
           avg(r.luck_free_chips / r.big_blind) FILTER (WHERE r.arm = 'on')           AS m_on,
           avg(r.luck_free_chips / r.big_blind) FILTER (WHERE r.arm = 'off')          AS m_off,
           var_samp(r.luck_free_chips / r.big_blind) FILTER (WHERE r.arm = 'on')      AS v_on,
           var_samp(r.luck_free_chips / r.big_blind) FILTER (WHERE r.arm = 'off')     AS v_off,
           coalesce(avg(r.luck_free_chips) FILTER (WHERE r.arm = 'on'), 0)            AS c_on,
           coalesce(avg(r.luck_free_chips) FILTER (WHERE r.arm = 'off'), 0)           AS c_off
      FROM (VALUES ('person'), ('horse')) AS g(ground)
      LEFT JOIN public.ca_horse_trial_receipts r ON r.trial_id = t.trial_id AND r.ground = g.ground
     GROUP BY g.ground
     ORDER BY g.ground DESC
  LOOP
    v_plan := CASE c.ground WHEN 'person' THEN t.sample_person ELSE t.sample_horse END;
    v_line := -t.harm_z * power(greatest(1.0, v_plan::numeric / greatest(c.n, 1)), 0.25);
    v_se := CASE WHEN c.n_on >= t.min_changed AND c.n_off >= t.min_changed
                 THEN sqrt(c.v_on / c.n_on + c.v_off / c.n_off) END;
    v_grounds := v_grounds || jsonb_build_object(c.ground, jsonb_build_object(
      'n_on', c.n_on, 'n_off', c.n_off, 'line', round(v_line, 3),
      'on_minus_off_bb', CASE WHEN v_se IS NOT NULL THEN round(c.m_on - c.m_off, 3) END, 'se_bb', round(v_se, 3)));
    IF v_stop IS NULL AND v_se > 0 AND ((c.m_on - c.m_off) / v_se < -v_line
                    OR (t.direction = 'turn_off' AND (c.m_on - c.m_off) / v_se > v_line)) THEN
      v_stop := jsonb_build_object('stop', 'S1 harm', 'ground', c.ground,
                                   'harmful', CASE WHEN c.m_on < c.m_off THEN 'on' ELSE 'off' END);
    END IF;
    IF c.ground = 'person' THEN
      v_full := c.n >= v_plan;
      v_behind := CASE t.direction WHEN 'turn_off' THEN (c.c_on - c.c_off) * c.n_off ELSE (c.c_off - c.c_on) * c.n_on END;
      v_grounds := v_grounds || jsonb_build_object('treated_behind_chips', round(v_behind, 2));
    END IF;
  END LOOP;
  IF v_stop IS NULL AND v_behind >= t.chip_cap THEN v_stop := jsonb_build_object('stop', 'S3 cost'); END IF;
  -- S6: the planned sample of hands with a person is complete and no harm line was passed
  IF v_stop IS NULL AND v_full THEN v_stop := jsonb_build_object('stop', 'S6 sample reached'); END IF;
  RETURN jsonb_build_object('stop', v_stop -> 'stop', 'ground', v_stop -> 'ground', 'harmful', v_stop -> 'harmful',
                            'figures', v_grounds);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_harm(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_harm(uuid) TO service_role;

-- TRIPS of one trial (an undeclared change, a stack-off change, or slow verdicts: a tripped worker applies the trial no
-- more). Reads the last 20 minutes of the Horses' counters through their index on collected_at, never more: the checks
-- run every 5 minutes, so each trip is read about four times, and kept once, under its worker. A trip counts for one day:
-- workers restart daily, so a real fault trips again, and three unrelated slow spells in weeks do not end a trial.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_trips(p_trial_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_kept jsonb;
  v_new  jsonb;
BEGIN
  SELECT jsonb_object_agg(x.worker_id, x.at) INTO v_new
    FROM (SELECT r.worker_id::text AS worker_id, max(r.collected_at) AS at
            FROM public.horse_brain_flush_receipts r
           WHERE r.collected_at > now() - interval '20 minutes'
             AND r.fires @> jsonb_build_array(jsonb_build_object(
                   'feature', 'option_trial_tripped_' || replace(p_trial_id::text, '-', '') || '_seen'))
           GROUP BY r.worker_id
           LIMIT 100) x;
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_kept
    FROM public.ca_horse_option_trial t,
         jsonb_each(t.trips || coalesce(v_new, '{}'::jsonb)) e
   WHERE t.trial_id = p_trial_id AND (e.value #>> '{}')::timestamptz > now() - interval '1 day';
  UPDATE public.ca_horse_option_trial SET trips = v_kept WHERE trial_id = p_trial_id AND trips IS DISTINCT FROM v_kept;
  RETURN (SELECT count(*) FROM jsonb_object_keys(v_kept));
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_trips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_trips(uuid) TO service_role;

-- The automatic stops of one running trial. Returns the stop, or NULL to keep running. Harm first, expiry next, then the
-- rest, EACH IN ITS OWN BLOCK: a check that fails (a statement timeout included: query_canceled is not among OTHERS) is
-- named in failed_checks and the next one runs.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_stop_reason(p_trial_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  t        record;
  v_harm   jsonb;
  v_extra  jsonb := '{}'::jsonb;
  v_failed text[] := '{}';
  v_state  text;
  v_trips  integer;
  v_n      bigint;
  v_nt     bigint;
  v_p      numeric;
  v_z      numeric;
BEGIN
  SELECT * INTO t FROM public.ca_horse_option_trial WHERE trial_id = p_trial_id;
  IF t.trial_id IS NULL OR t.status <> 'running' THEN RETURN NULL; END IF;
  -- S1 harm, S3 cost, S6 sample
  BEGIN
    v_harm := public.fn_ca_horse_option_trial_harm(p_trial_id);
    IF t.harm_check_failures > 0 THEN
      UPDATE public.ca_horse_option_trial SET harm_check_failures = 0 WHERE trial_id = p_trial_id;
    END IF;
    v_extra := jsonb_build_object('figures', v_harm -> 'figures');
    IF v_harm ->> 'stop' IS NOT NULL THEN RETURN v_harm; END IF;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    v_failed := v_failed || ('harm: ' || left(SQLERRM, 200));
    v_extra := jsonb_build_object('failed_checks', to_jsonb(v_failed));
  END;
  -- S4: the last day has had its look
  IF now() >= t.expires_at THEN RETURN jsonb_build_object('stop', 'S4 expiry') || v_extra; END IF;
  -- S8: nobody is watched by a check that does not run
  IF cardinality(v_failed) > 0 THEN
    IF t.harm_check_failures >= 2 THEN
      RETURN jsonb_build_object('stop', 'S8 harm check fails') || v_extra;
    END IF;
    UPDATE public.ca_horse_option_trial SET harm_check_failures = t.harm_check_failures + 1 WHERE trial_id = p_trial_id;
  END IF;
  -- S7: the option's switch row is no longer the state the trial flips (switching the option ends the trial)
  BEGIN
    SELECT s.state INTO v_state FROM public.ca_horse_style_switch s WHERE s.option = t.option;
    IF v_state IS DISTINCT FROM (CASE t.direction WHEN 'turn_off' THEN 'on' ELSE 'off' END) THEN
      RETURN jsonb_build_object('stop', 'S7 switch changed', 'state', v_state) || v_extra;
    END IF;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    v_failed := v_failed || ('switch: ' || left(SQLERRM, 200));
  END;
  -- S2: treated hands off the share by more than 4 SE, from 200 hands (4, not 3: it is looked at for weeks)
  BEGIN
    SELECT count(*), count(*) FILTER (WHERE arm = CASE t.direction WHEN 'turn_off' THEN 'off' ELSE 'on' END)
      INTO v_n, v_nt FROM public.ca_horse_trial_receipts WHERE trial_id = t.trial_id;
    IF v_n >= 200 THEN
      v_p := t.share_bp / 10000.0;
      v_z := (v_nt - v_n * v_p) / sqrt(v_n * v_p * (1 - v_p));
      IF abs(v_z) > 4 THEN
        RETURN jsonb_build_object('stop', 'S2 split', 'treated', v_nt, 'untreated', v_n - v_nt, 'z', round(v_z, 2)) || v_extra;
      END IF;
    END IF;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    v_failed := v_failed || ('split: ' || left(SQLERRM, 200));
  END;
  -- S5: three workers tripped within a day
  BEGIN
    v_trips := public.fn_ca_horse_option_trial_trips(p_trial_id);
    IF v_trips >= 3 THEN
      RETURN jsonb_build_object('stop', 'S5 trips', 'workers', v_trips) || v_extra;
    END IF;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    v_failed := v_failed || ('trips: ' || left(SQLERRM, 200));
  END;
  IF cardinality(v_failed) > 0 THEN
    RETURN jsonb_build_object('stop', NULL, 'failed_checks', to_jsonb(v_failed));
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_stop_reason(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_stop_reason(uuid) TO service_role;

-- What the engines read. Applies the automatic stops first (no agent needed), then answers the trial in force:
-- version 1 with none, version 2 with one (an engine that only knows version 1 reads that as no trial).
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_effective()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  t      record;
  v_stop jsonb;
  v_n    integer;
  v_out  jsonb := '[]'::jsonb;
BEGIN
  -- one caller every 5 minutes claims the check (another caller does not wait for it); a trial past its last day gets its
  -- last look now
  FOR t IN
    SELECT x.trial_id, x.expires_at FROM public.ca_horse_option_trial x
     WHERE x.status = 'running'
       AND (x.last_checked_at IS NULL OR x.last_checked_at < now() - interval '5 minutes' OR now() >= x.expires_at)
       FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.ca_horse_option_trial SET last_checked_at = now() WHERE trial_id = t.trial_id;
    v_stop := public.fn_ca_horse_option_trial_stop_reason(t.trial_id);
    IF v_stop ->> 'stop' IS NOT NULL THEN
      UPDATE public.ca_horse_option_trial
         SET status = CASE WHEN v_stop ->> 'stop' IN ('S4 expiry', 'S6 sample reached') THEN 'expired' ELSE 'stopped' END,
             stop_reason = v_stop ->> 'stop', stopped_at = now(), stopped_by = 'database', last_check = v_stop
       WHERE trial_id = t.trial_id AND status = 'running';
    ELSE
      -- a failed check is on the row while the trial runs; an estimate never is
      UPDATE public.ca_horse_option_trial SET last_check = v_stop
       WHERE trial_id = t.trial_id AND last_check IS DISTINCT FROM v_stop;
    END IF;
  END LOOP;
  -- retention: 180 days after its end a trial's receipts go, 2,000 a call, and never at the price of the answer
  BEGIN
    SELECT x.trial_id INTO t FROM public.ca_horse_option_trial x
     WHERE x.status <> 'running' AND x.receipts_deleted_at IS NULL AND x.stopped_at < now() - interval '180 days'
     ORDER BY x.stopped_at LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF FOUND THEN
      DELETE FROM public.ca_horse_trial_receipts r
       WHERE r.trial_id = t.trial_id
         AND r.hand_id IN (SELECT y.hand_id FROM public.ca_horse_trial_receipts y WHERE y.trial_id = t.trial_id LIMIT 2000);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n < 2000 THEN
        UPDATE public.ca_horse_option_trial SET receipts_deleted_at = now() WHERE trial_id = t.trial_id;
      END IF;
    END IF;
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    NULL; -- tried again at the next call
  END;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trial_id', x.trial_id, 'option', x.option, 'game', x.game, 'direction', x.direction,
           'streets', to_jsonb(x.streets), 'share_bp', x.share_bp, 'extended', x.extended,
           'starts_at', to_char(x.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'expires_at', to_char(x.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'declared_changes', to_jsonb(x.declared_changes))), '[]'::jsonb)
    INTO v_out
    FROM public.ca_horse_option_trial x
   WHERE x.status = 'running' AND now() >= x.starts_at AND now() < x.expires_at;
  RETURN jsonb_build_object('version', CASE WHEN jsonb_array_length(v_out) = 0 THEN 1 ELSE 2 END, 'trials', v_out);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_effective() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_effective() TO service_role;

-- PROBE (rolled back with the file on failure): still dark, and no browser role reaches any of it.
DO $probe$
BEGIN
  IF public.fn_ca_horse_option_trial_effective() IS DISTINCT FROM '{"version": 1, "trials": []}'::jsonb THEN
    RAISE EXCEPTION 'with no trial row the effective call must answer no trial';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_horse_option_trial_set(text, text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_horse_option_trial_record_admission(text, text, text, text, text)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.ca_horse_trial_receipts', 'INSERT')
     OR has_table_privilege('authenticated', 'public.ca_horse_option_trial', 'SELECT') THEN
    RAISE EXCEPTION 'a browser role can reach the trial instrument';
  END IF;
END
$probe$;

-- FUNCTION PROBES: each body runs once inside a subtransaction that is always undone. An option whose switch row is on is
-- admitted for a turn_off trial, the trial row is written past the set call's capability check when no serving build
-- reads harm trials yet, one receipt is judged and the terms trigger refuses an edit. Nothing survives.
-- @probe-for: public.fn_ca_horse_option_trial_terms_are_fixed
-- @probe-for: public.fn_ca_horse_option_trial_record_admission
-- @probe-for: public.fn_ca_horse_option_trial_set
-- @probe-for: public.fn_ca_horse_option_trial_harm
-- @probe-for: public.fn_ca_horse_option_trial_trips
-- @probe-for: public.fn_ca_horse_option_trial_stop_reason
-- @probe-for: public.fn_ca_horse_option_trial_effective
DO $probe$
DECLARE
  v_opt     text;
  v_lead    text := 'PLO-OWNER lead-26 (Claude session_migrationprobe)';
  v_section text;
  v_hash    text;
  v_adm     jsonb;
  v_id      uuid;
BEGIN
  PERFORM public.fn_ca_horse_option_trial_stop_reason(gen_random_uuid());
  PERFORM public.fn_ca_horse_option_trial_harm(gen_random_uuid());
  PERFORM public.fn_ca_horse_option_trial_trips(gen_random_uuid());
  PERFORM public.fn_ca_horse_option_trial_effective();
  SELECT s.option INTO v_opt FROM public.ca_horse_style_switch s
   WHERE s.state = 'on'
     AND ARRAY['on', 'off']::text[] <@ coalesce(public.fn_ca_horse_option_switch_states(s.option), '{}')
     AND NOT 'canary' = ANY (coalesce(public.fn_ca_horse_option_switch_states(s.option), '{}'))
     AND NOT s.option = ANY (public.fn_ca_horse_option_trial_refused())
   ORDER BY s.option LIMIT 1;
  IF v_opt IS NOT NULL THEN
    v_section := '- Question: migration probe only, this text exercises the admission parser inside a subtransaction that is always undone'
      || E'\n- Direction: turn_off\n- Streets: turn, river\n- Share: 5000\n- Days: 42\n- Extended caps: APPROVED\n- Harm line: 2.9'
      || E'\n- Cost cap: 10000\n- Person sample: 300\n- Horse sample: 20000\n- False stops: 3.1% probe\n- Can see: migration probe only: this text is long enough to pass the eighty character rule of the parser, no more\n- Declared changes: check>bet, stackoff'
      || E'\n- Exposure: migration probe only, no hand is ever played under this trial\n- Rollback: migration probe only, the subtransaction is always undone'
      || E'\n- Off state: migration probe only: this text is long enough to pass the eighty character rule of the parser';
    v_hash := encode(sha256(convert_to(v_section, 'UTF8')), 'hex');
    v_adm := public.fn_ca_horse_option_trial_record_admission(
      v_opt, 'plo45', 'docs/horse-option-authority.d/' || v_opt || '.md',
      '# ' || v_opt || E'\n\nHARM TRIAL ADMITTED for plo45 question ' || v_hash || E'.\n\n## Harm trial admission\n\n' || v_section || E'\n',
      v_lead);
    BEGIN
      PERFORM public.fn_ca_horse_option_trial_set(v_opt, 'plo45', v_hash, repeat('0', 40), v_lead);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE '%does not read harm trials%' AND SQLERRM NOT LIKE 'no serving build has reported%' THEN RAISE; END IF;
      INSERT INTO public.ca_horse_option_trial
        (option, game, direction, streets, share_bp, extended, starts_at, expires_at, bars_sha256, authority_sha256,
         admission_id, code_version, declared_changes, harm_z, min_changed, chip_cap, sample_person, sample_horse, actor)
      VALUES (v_opt, 'plo45', 'turn_off', '{turn,river}', 5000, true, now(), now() + interval '42 days', v_hash, v_hash,
              (v_adm ->> 'admission_id')::bigint, repeat('0', 40), '{}', -2.9, 50, 10000, 300, 20000, v_lead);
    END;
    SELECT x.trial_id INTO v_id FROM public.ca_horse_option_trial x WHERE x.status = 'running';
    IF public.fn_ca_horse_option_trial_stop_reason(v_id) IS NOT NULL
       OR public.fn_ca_horse_option_trial_harm(v_id) ->> 'stop' IS NOT NULL
       OR public.fn_ca_horse_option_trial_trips(v_id) <> 0
       OR public.fn_ca_horse_option_trial_effective() ->> 'version' <> '2' THEN
      RAISE EXCEPTION 'a new trial with no receipt must run';
    END IF;
    BEGIN
      UPDATE public.ca_horse_option_trial SET sample_person = 301 WHERE trial_id = v_id;
      RAISE EXCEPTION 'the terms of a trial could be edited';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE '%fixed once written%' THEN RAISE; END IF;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
