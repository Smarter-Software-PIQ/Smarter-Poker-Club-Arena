-- ═══════════════════════════════════════════════════════════════════════════
-- 20261219152100_trivia_second_chance_smart_gated.sql
-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:        3 (function bodies & event switch only; no table/index DDL)
-- AUTHOR:      Antigravity (Trivia DB lane, 2026-12-19)
-- AFFECTS:     public.trivia_event_flags ('second_chance' installed ON),
--              public.trivia_second_chance_has_non_horse_round1_v1(uuid) (new),
--              public.trivia_second_chance_candidates_v1(uuid) (new),
--              public.trivia_second_chance_decide_v1(uuid) (new),
--              public.trivia_second_chance_decide_recent_v1() (new),
--              public.trivia_second_chance_free_eligible_v1(uuid, uuid) (new),
--              public.trivia_ledger_second_chance_free_entry(text, uuid, uuid, integer) (new),
--              public.trivia_tournament_second_chance_v1(uuid, uuid) (new),
--              public.trivia_tournament_admit(uuid, uuid, text, text, bigint) (pinned),
--              public.trivia_tournament_settle(uuid, bigint) (pinned),
--              public.trivia_tournament_instance_dto(uuid, uuid) (pinned),
--              public.trivia_tournament_receipt_v1(uuid, uuid) (pinned)
-- IRREVERSIBLE: no (rollback section below)
--
-- WHY:
--   PR #3615 built Second Chance (Best Early Exit) switched OFF because in
--   100%-horse tournaments (0 human entrants), running an unconditional award
--   on every event wasted work or risked handing awards to horses. With smart
--   gating, Second Chance installs ON automatically and awards ONE 30-day
--   treasury-funded Nightly seat to the Best Early Exit non-horse entrant
--   (eliminated in Round 1 or 2 with most correct, fastest total answer time,
--   earliest finish, best seed) ONLY when the settled public Nightly had at
--   least 1 non-horse entrant in Round 1. 100%-horse events spend 0 treasury
--   tickets and 0 award rows, and no client DTO ever exposes `is_horse` or
--   `participant_kind`.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
    IF to_regclass('public.trivia_event_flags') IS NULL
       OR to_regprocedure('public.trivia_event_flag_enabled(text)') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_event_flags infrastructure missing';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
         WHERE conrelid = 'public.trivia_event_flags'::regclass
           AND contype = 'c'
           AND pg_catalog.pg_get_constraintdef(oid) LIKE '%second_chance%'
    ) THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_event_flags does not accept second_chance';
    END IF;
    IF to_regclass('public.trivia_second_chance_awards') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_second_chance_awards must exist before Second Chance functions';
    END IF;
    IF to_regprocedure('public.trivia_second_chance_has_non_horse_round1_v1(uuid)') IS NOT NULL
       OR to_regprocedure('public.trivia_second_chance_candidates_v1(uuid)') IS NOT NULL
       OR to_regprocedure('public.trivia_second_chance_decide_v1(uuid)') IS NOT NULL
       OR to_regprocedure('public.trivia_second_chance_decide_recent_v1()') IS NOT NULL
       OR to_regprocedure('public.trivia_second_chance_free_eligible_v1(uuid,uuid)') IS NOT NULL
       OR to_regprocedure('public.trivia_ledger_second_chance_free_entry(text,uuid,uuid,integer)') IS NOT NULL
       OR to_regprocedure('public.trivia_tournament_second_chance_v1(uuid,uuid)') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: a Second Chance function already exists';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_admit(uuid,uuid,text,text,bigint)'::regprocedure))
       <> 'd8a2dc6c4077f4b14d34e9404ef04496' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_admit changed since it was read';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_settle(uuid,bigint)'::regprocedure))
       <> 'bac030e85703d8cb9334e9e292d276b3' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_settle changed since it was read';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_instance_dto(uuid,uuid)'::regprocedure))
       <> '637cf070ffcf6fa0f4d488e935cd52c2' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_instance_dto changed since it was read';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_receipt_v1(uuid,uuid)'::regprocedure))
       <> 'd256e52c47e266908f78f4e50adc28c2' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_receipt_v1 changed since it was read';
    END IF;
END
$pre$;

-- 1. Install switch ON (smart-gated per event on >= 1 non-horse Round 1 entrant).
INSERT INTO public.trivia_event_flags (key, enabled, reason)
VALUES ('second_chance', true, 'smart-gated on >= 1 non-horse Round 1 entrant (2026-12-19)')
ON CONFLICT (key) DO UPDATE
   SET enabled = true,
       reason = 'smart-gated on >= 1 non-horse Round 1 entrant (2026-12-19)',
       updated_at = pg_catalog.now();

-- 2. Smart gate predicate: true iff >= 1 non-horse entrant was seated in Round 1.
CREATE FUNCTION public.trivia_second_chance_has_non_horse_round1_v1(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
          FROM public.trivia_tournament_seats s
          JOIN public.trivia_tournament_entrants e
            ON e.id = s.entrant_id AND e.tournament_id = s.tournament_id
          LEFT JOIN public.profiles pr ON pr.id = e.participant_id
         WHERE s.tournament_id = p_tournament_id
           AND s.round_number = 1
           AND e.participant_kind = 'human'
           AND NOT COALESCE(pr.is_horse, false)
    )
$function$;

-- 3. Eligible Best Early Exit candidates: non-horse entrants eliminated in Round 1 or 2 who played.
CREATE FUNCTION public.trivia_second_chance_candidates_v1(p_tournament_id uuid)
RETURNS TABLE (
    entrant_id uuid,
    user_id uuid,
    display_name text,
    eliminated_round integer,
    correct_count integer,
    answer_time_ms bigint,
    finished_at timestamptz,
    seed_number integer,
    rank bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT e.id, e.participant_id, e.display_name, e.eliminated_round,
           s.correct_count, s.tiebreak_ms, s.finished_at, e.seed_number,
           row_number() OVER (
               ORDER BY s.correct_count DESC,
                        s.tiebreak_ms ASC NULLS LAST,
                        s.finished_at ASC NULLS LAST,
                        e.seed_number ASC NULLS LAST,
                        e.id
           )
      FROM public.trivia_tournaments t
      JOIN public.trivia_tournament_entrants e ON e.tournament_id = t.id
      JOIN public.trivia_tournament_seats s
        ON s.tournament_id = t.id AND s.entrant_id = e.id AND s.round_number = e.eliminated_round
      JOIN public.trivia_tournament_matchups m ON m.id = s.matchup_id
     WHERE t.id = p_tournament_id
       AND t.schedule_kind = 'public_nightly'
       AND e.participant_kind = 'human'
       AND e.eliminated_round IN (1, 2)
       AND m.status = 'resolved'
       AND m.winner_entrant_id IS DISTINCT FROM e.id
       AND s.status = 'finished'
       AND COALESCE(s.answered_count, 0) > 0
       AND s.correct_count IS NOT NULL
       AND NOT EXISTS (
           SELECT 1 FROM public.profiles pr
            WHERE pr.id = e.participant_id AND COALESCE(pr.is_horse, false)
       )
$function$;

-- 4. Smart-gated award decision for a settled public Nightly.
CREATE FUNCTION public.trivia_second_chance_decide_v1(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    t public.trivia_tournaments%ROWTYPE;
    w record;
    v_count integer;
    v_inserted boolean := false;
BEGIN
    IF NOT public.trivia_event_flag_enabled('second_chance') THEN
        RETURN jsonb_build_object('decided', false, 'reason', 'switch_off');
    END IF;
    SELECT * INTO t FROM public.trivia_tournaments WHERE id = p_tournament_id;
    IF NOT FOUND OR t.schedule_kind IS DISTINCT FROM 'public_nightly' THEN
        RETURN jsonb_build_object('decided', false, 'reason', 'not_public_nightly');
    END IF;
    IF t.lifecycle_state IS DISTINCT FROM 'settled' THEN
        RETURN jsonb_build_object('decided', false, 'reason', 'not_settled');
    END IF;
    IF EXISTS (SELECT 1 FROM public.trivia_second_chance_awards a WHERE a.source_tournament_id = t.id) THEN
        RETURN jsonb_build_object('decided', false, 'reason', 'already_decided');
    END IF;
    -- Smart gate: 100%-horse tournaments (0 non-horse Round 1 entrants) issue 0 awards.
    IF NOT public.trivia_second_chance_has_non_horse_round1_v1(t.id) THEN
        RETURN jsonb_build_object('decided', false, 'reason', 'no_non_horse_round1_entrant');
    END IF;
    SELECT count(*) INTO v_count FROM public.trivia_second_chance_candidates_v1(t.id);
    SELECT * INTO w FROM public.trivia_second_chance_candidates_v1(t.id) c WHERE c.rank = 1;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('decided', false, 'reason', 'no_candidates');
    END IF;
    INSERT INTO public.trivia_second_chance_awards (
        source_tournament_id, user_id, entrant_id, eliminated_round, correct_count,
        answer_time_ms, candidates, decided_at, expires_at
    )
    VALUES (
        t.id, w.user_id, w.entrant_id, w.eliminated_round, w.correct_count,
        w.answer_time_ms, v_count, pg_catalog.now(), pg_catalog.now() + interval '30 days'
    )
    ON CONFLICT (source_tournament_id) DO NOTHING;
    v_inserted := FOUND;
    RETURN jsonb_build_object('decided', v_inserted, 'tournament_id', t.id, 'candidates', v_count);
END;
$function$;

CREATE FUNCTION public.trivia_second_chance_decide_recent_v1()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_id uuid;
    v_res jsonb;
    v_decided integer := 0;
BEGIN
    IF NOT public.trivia_event_flag_enabled('second_chance') THEN
        RETURN jsonb_build_object('enabled', false);
    END IF;
    FOR v_id IN
        SELECT t.id
          FROM public.trivia_tournaments t
         WHERE t.schedule_kind = 'public_nightly'
           AND t.lifecycle_state = 'settled'
           AND t.start_time > pg_catalog.now() - interval '3 days'
           AND NOT EXISTS (SELECT 1 FROM public.trivia_second_chance_awards a WHERE a.source_tournament_id = t.id)
           AND public.trivia_second_chance_has_non_horse_round1_v1(t.id)
         ORDER BY t.start_time
         LIMIT 5
    LOOP
        v_res := public.trivia_second_chance_decide_v1(v_id);
        IF COALESCE((v_res ->> 'decided')::boolean, false) THEN
            v_decided := v_decided + 1;
        END IF;
    END LOOP;
    RETURN jsonb_build_object('enabled', true, 'decided', v_decided);
END;
$function$;

-- 5. Redemption eligibility & Mint-backed treasury subsidy journal.
CREATE FUNCTION public.trivia_second_chance_free_eligible_v1(p_user_id uuid, p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT p_user_id IS NOT NULL AND p_tournament_id IS NOT NULL
       AND EXISTS (
           SELECT 1 FROM public.trivia_tournaments t
            WHERE t.id = p_tournament_id AND t.schedule_kind = 'public_nightly'
       )
       AND EXISTS (
           SELECT 1 FROM public.trivia_second_chance_awards a
            WHERE a.user_id = p_user_id
              AND a.redeemed_tournament_id IS NULL
              AND a.expires_at > pg_catalog.now()
              AND a.source_tournament_id <> p_tournament_id
       )
       AND NOT EXISTS (
           SELECT 1 FROM public.trivia_second_chance_awards a
            WHERE a.user_id = p_user_id AND a.redeemed_tournament_id = p_tournament_id
       )
$function$;

CREATE FUNCTION public.trivia_ledger_second_chance_free_entry(
    p_idempotency_key text,
    p_tournament_id uuid,
    p_beneficiary_id uuid,
    p_amount integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_req jsonb;
    v_pre jsonb;
    s public.trivia_settlements%ROWTYPE;
    v_res jsonb;
    v_detail text;
    c_reason constant text := 'Second Chance: best early exit earns a free Nightly entry, funded by the Mint-backed Trivia treasury';
BEGIN
    v_req := jsonb_build_object(
        'op', 'subsidy', 'subject_type', 'tournament', 'subject_id', p_tournament_id,
        'beneficiary_id', p_beneficiary_id, 'amount', p_amount,
        'purpose', 'second_chance_free', 'reason', c_reason
    );
    BEGIN
        v_pre := public.trivia_ledger_begin(p_idempotency_key, 'subsidy', v_req);
        IF v_pre IS NOT NULL THEN RETURN v_pre; END IF;
        IF p_amount IS NULL OR p_amount <= 0 THEN
            PERFORM public.trivia_ledger_raise('invalid_request', jsonb_build_object('amount', p_amount));
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.trivia_tournaments WHERE id = p_tournament_id AND schedule_kind = 'public_nightly') THEN
            PERFORM public.trivia_ledger_raise('invalid_subject', jsonb_build_object('tournament_id', p_tournament_id));
        END IF;
        IF NOT public.trivia_second_chance_free_eligible_v1(p_beneficiary_id, p_tournament_id) THEN
            PERFORM public.trivia_ledger_raise('second_chance_free_not_eligible', jsonb_build_object('beneficiary_id', p_beneficiary_id));
        END IF;
        s := public.trivia_ledger_entry_settlement('tournament', p_tournament_id, p_beneficiary_id, p_amount);
        PERFORM public.trivia_ledger_treasury_guard(p_amount);
        v_res := public.trivia_ledger_post(
            jsonb_build_object(
                'idempotency_key', p_idempotency_key, 'operation', 'subsidy', 'request', v_req,
                'source_event', 'tournament.second_chance_free_funded', 'source_type', 'tournament',
                'source_id', p_tournament_id::text, 'subject_type', 'tournament', 'subject_id', p_tournament_id,
                'settlement_id', s.id, 'rules_version_id', s.rules_version_id,
                'actor_kind', 'human', 'actor_id', p_beneficiary_id, 'funding_source', 'treasury'
            ),
            jsonb_build_array(
                jsonb_build_object('account', 'treasury:trivia', 'amount', -p_amount, 'user_id', p_beneficiary_id,
                                   'participant_kind', 'human', 'memo', 'Second Chance free entry (Mint-backed treasury)'),
                jsonb_build_object('account', s.escrow_account_code, 'amount', p_amount, 'user_id', p_beneficiary_id,
                                   'participant_kind', 'human', 'memo', 'Second Chance free entry held')
            )
        );
        INSERT INTO public.trivia_settlement_participants (
            settlement_id, user_id, participant_kind, funding_source,
            entry_amount, hold_journal_id, hold_reference
        )
        VALUES (s.id, p_beneficiary_id, 'human', 'treasury', p_amount, (v_res ->> 'journal_id')::uuid, p_idempotency_key);
        UPDATE public.trivia_settlements
           SET held_total = held_total + p_amount, subsidy_total = subsidy_total + p_amount
         WHERE id = s.id;
        INSERT INTO public.trivia_settlement_events (settlement_id, event, from_state, to_state, detail)
        VALUES (
            s.id, 'subsidy', s.state, s.state,
            jsonb_build_object('user_id', p_beneficiary_id, 'amount', p_amount,
                               'journal_id', v_res ->> 'journal_id', 'purpose', 'second_chance_free', 'reason', c_reason)
        );
        RETURN v_res;
    EXCEPTION
        WHEN SQLSTATE 'TL001' THEN
            GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
            RETURN public.trivia_ledger_error(SQLERRM, v_detail, p_idempotency_key, 'subsidy');
        WHEN OTHERS THEN
            RETURN public.trivia_ledger_unexpected(SQLSTATE, SQLERRM, p_idempotency_key, 'subsidy');
    END;
END;
$function$;

-- 7. Blind player-facing Second Chance read model (zero horse/kind fields).
CREATE FUNCTION public.trivia_tournament_second_chance_v1(p_tournament_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    t public.trivia_tournaments%ROWTYPE;
    v_enabled boolean := public.trivia_event_flag_enabled('second_chance');
    v_award jsonb;
    v_held jsonb;
    v_me_rank bigint;
    v_me_correct integer;
    v_me_round integer;
    v_total integer;
BEGIN
    SELECT * INTO t
      FROM public.trivia_tournaments
     WHERE id = p_tournament_id AND schedule_kind = 'public_nightly';
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'tournament_not_found');
    END IF;
    IF p_user_id IS NOT NULL THEN
        SELECT jsonb_build_object(
                   'sourceTournamentId', a.source_tournament_id,
                   'sourceLocalDate', src.scheduled_local_date,
                   'expiresAt', a.expires_at
               )
          INTO v_held
          FROM public.trivia_second_chance_awards a
          JOIN public.trivia_tournaments src ON src.id = a.source_tournament_id
         WHERE a.user_id = p_user_id
           AND a.redeemed_tournament_id IS NULL
           AND a.expires_at > pg_catalog.now()
         ORDER BY a.decided_at
         LIMIT 1;
    END IF;
    IF NOT v_enabled AND v_held IS NULL THEN
        RETURN jsonb_build_object('success', true, 'enabled', false);
    END IF;
    SELECT jsonb_build_object(
               'decided', true,
               'winnerName', e.display_name,
               'correct', a.correct_count,
               'candidates', a.candidates,
               'viewerWon', a.user_id IS NOT DISTINCT FROM p_user_id
           )
      INTO v_award
      FROM public.trivia_second_chance_awards a
      JOIN public.trivia_tournament_entrants e ON e.id = a.entrant_id
     WHERE a.source_tournament_id = t.id;
    SELECT count(*) INTO v_total FROM public.trivia_second_chance_candidates_v1(t.id);
    IF p_user_id IS NOT NULL THEN
        SELECT c.rank, c.correct_count, c.eliminated_round
          INTO v_me_rank, v_me_correct, v_me_round
          FROM public.trivia_second_chance_candidates_v1(t.id) c
         WHERE c.user_id = p_user_id;
    END IF;
    RETURN jsonb_build_object(
        'success', true,
        'enabled', v_enabled,
        'state', t.lifecycle_state,
        'candidates', v_total,
        'standing', COALESCE((
            SELECT jsonb_agg(
                       jsonb_build_object(
                           'rank', c.rank,
                           'displayName', c.display_name,
                           'round', c.eliminated_round,
                           'correct', c.correct_count
                       )
                       ORDER BY c.rank
                   )
              FROM public.trivia_second_chance_candidates_v1(t.id) c
             WHERE c.rank <= 5
        ), '[]'::jsonb),
        'award', COALESCE(v_award, jsonb_build_object('decided', false)),
        'viewer', CASE WHEN p_user_id IS NULL THEN NULL ELSE jsonb_build_object(
            'inStanding', v_me_rank IS NOT NULL,
            'rank', v_me_rank,
            'correct', v_me_correct,
            'round', v_me_round,
            'freeEntryHeld', v_held
        ) END
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.trivia_second_chance_has_non_horse_round1_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trivia_second_chance_candidates_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trivia_second_chance_decide_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trivia_second_chance_decide_recent_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trivia_second_chance_free_eligible_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trivia_ledger_second_chance_free_entry(text, uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trivia_tournament_second_chance_v1(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trivia_tournament_second_chance_v1(uuid, uuid) TO service_role;

-- 8. Exact-once anchored patches on pinned admit, settle, instance_dto & receipt.
DO $admit$
DECLARE
    v_def text := pg_catalog.pg_get_functiondef('public.trivia_tournament_admit(uuid,uuid,text,text,bigint)'::regprocedure);
    c_decl constant text := E'    v_ticket uuid;\n';
    c_hold constant text := E'            IF NOT v_free THEN\n                v_res := public.trivia_ledger_hold(';
    v_anchor text;
BEGIN
    IF strpos(v_def, 'trivia_ledger_second_chance_free_entry') > 0 THEN
        RAISE EXCEPTION 'trivia_tournament_admit already carries Second Chance redemption';
    END IF;
    FOREACH v_anchor IN ARRAY ARRAY[c_decl, c_hold] LOOP
        IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
            RAISE EXCEPTION 'trivia_tournament_admit anchor not found exactly once: %', v_anchor;
        END IF;
    END LOOP;
    v_def := replace(v_def, c_decl, c_decl || E'    v_second_chance uuid;\n');
    v_def := replace(v_def, c_hold,
           E'            -- Second Chance award (30-day expiry; spent after 7-day Daily seat ticket).\n'
        || E'            IF NOT v_free AND t.schedule_kind = ''public_nightly'' AND COALESCE(v_fee, 0) > 0\n'
        || E'               AND public.trivia_second_chance_free_eligible_v1(p_participant_id, t.id) THEN\n'
        || E'                BEGIN\n'
        || E'                    SELECT a.source_tournament_id INTO v_second_chance\n'
        || E'                      FROM public.trivia_second_chance_awards a\n'
        || E'                     WHERE a.user_id = p_participant_id AND a.redeemed_tournament_id IS NULL\n'
        || E'                       AND a.expires_at > pg_catalog.now() AND a.source_tournament_id <> t.id\n'
        || E'                     ORDER BY a.decided_at\n'
        || E'                     LIMIT 1\n'
        || E'                       FOR UPDATE SKIP LOCKED;\n'
        || E'                    IF v_second_chance IS NOT NULL THEN\n'
        || E'                        v_res := public.trivia_ledger_second_chance_free_entry(v_ref, t.id, p_participant_id, v_fee);\n'
        || E'                        IF COALESCE((v_res->>''success'')::boolean, false) IS NOT TRUE THEN\n'
        || E'                            RAISE EXCEPTION USING ERRCODE = ''P0001'', MESSAGE = ''second_chance_free_refused'';\n'
        || E'                        END IF;\n'
        || E'                        UPDATE public.trivia_second_chance_awards\n'
        || E'                           SET redeemed_tournament_id = t.id, redeemed_reference = v_ref,\n'
        || E'                               ledger_journal_id = (v_res->>''journal_id'')::uuid, redeemed_at = pg_catalog.now()\n'
        || E'                         WHERE source_tournament_id = v_second_chance AND redeemed_tournament_id IS NULL;\n'
        || E'                        v_free := true;\n'
        || E'                    END IF;\n'
        || E'                EXCEPTION\n'
        || E'                    WHEN unique_violation THEN\n'
        || E'                        v_free := false;\n'
        || E'                    WHEN raise_exception THEN\n'
        || E'                        IF SQLERRM = ''second_chance_free_refused'' THEN\n'
        || E'                            RETURN jsonb_build_object(''success'', false, ''error'', COALESCE(v_res->>''error'', ''ledger_refused''),\n'
        || E'                                                      ''ledger_detail'', v_res->''detail'');\n'
        || E'                        END IF;\n'
        || E'                        RAISE;\n'
        || E'                END;\n'
        || E'            END IF;\n'
        || c_hold);
    EXECUTE v_def;
END;
$admit$;

DO $settle$
DECLARE
    v_def text := pg_catalog.pg_get_functiondef('public.trivia_tournament_settle(uuid,bigint)'::regprocedure);
    c_ret constant text := E'    RETURN jsonb_build_object(''settled'', true, ''gross'', v_gross, ''rake'', v_rake, ''prize_pool'', v_pool,\n';
BEGIN
    IF strpos(v_def, 'trivia_second_chance_decide_v1') > 0 THEN
        RAISE EXCEPTION 'trivia_tournament_settle already decides Second Chance awards';
    END IF;
    IF (length(v_def) - length(replace(v_def, c_ret, ''))) / length(c_ret) <> 1 THEN
        RAISE EXCEPTION 'trivia_tournament_settle return anchor not found exactly once';
    END IF;
    v_def := replace(v_def, c_ret,
           E'    -- Smart-gated Second Chance: decide immediately after settlement; isolated so it never blocks settlement.\n'
        || E'    BEGIN\n'
        || E'        PERFORM public.trivia_second_chance_decide_v1(t.id);\n'
        || E'        PERFORM public.trivia_second_chance_decide_recent_v1();\n'
        || E'    EXCEPTION WHEN OTHERS THEN\n'
        || E'        RAISE WARNING ''second chance decide skipped on settle (%): %'', SQLSTATE, SQLERRM;\n'
        || E'    END;\n'
        || c_ret);
    EXECUTE v_def;
END;
$settle$;

DO $dto$
DECLARE
    v_dto text := pg_catalog.pg_get_functiondef('public.trivia_tournament_instance_dto(uuid,uuid)'::regprocedure);
    c_anchor constant text := E'                                  ''seatTicketExpiresAt'',';
    v_rec text := pg_catalog.pg_get_functiondef('public.trivia_tournament_receipt_v1(uuid,uuid)'::regprocedure);
    c_rec_anchor constant text := E'               ''at'', e.entered_at,';
BEGIN
    IF (length(v_dto) - length(replace(v_dto, c_anchor, ''))) / length(c_anchor) <> 1 THEN
        RAISE EXCEPTION 'trivia_tournament_instance_dto anchor not found exactly once';
    END IF;
    v_dto := replace(v_dto, c_anchor,
           E'                                  ''secondChanceFree'', (e.id IS NULL AND t.schedule_kind = ''public_nightly''\n'
        || E'                                      AND t.lifecycle_state IN (''scheduled'', ''registration'')\n'
        || E'                                      AND NOT public.trivia_nightly_first_entry_free_eligible_v1(p_user_id)\n'
        || E'                                      AND NOT public.trivia_nightly_seat_ticket_available_v1(p_user_id)\n'
        || E'                                      AND public.trivia_second_chance_free_eligible_v1(p_user_id, t.id)),\n'
        || c_anchor);
    EXECUTE v_dto;

    IF (length(v_rec) - length(replace(v_rec, c_rec_anchor, ''))) / length(c_rec_anchor) <> 1 THEN
        RAISE EXCEPTION 'trivia_tournament_receipt_v1 anchor not found exactly once';
    END IF;
    v_rec := replace(v_rec, c_rec_anchor,
           E'               ''secondChance'', EXISTS (\n'
        || E'                   SELECT 1 FROM public.trivia_second_chance_awards a\n'
        || E'                    WHERE a.redeemed_tournament_id = e.tournament_id AND a.user_id = e.participant_id\n'
        || E'               ),\n'
        || c_rec_anchor);
    EXECUTE v_rec;
END;
$dto$;

DO $post$
DECLARE
    v_admit text := pg_catalog.pg_get_functiondef('public.trivia_tournament_admit(uuid,uuid,text,text,bigint)'::regprocedure);
    v_settle text := pg_catalog.pg_get_functiondef('public.trivia_tournament_settle(uuid,bigint)'::regprocedure);
    v_dto text := pg_catalog.pg_get_functiondef('public.trivia_tournament_instance_dto(uuid,uuid)'::regprocedure);
    v_rec text := pg_catalog.pg_get_functiondef('public.trivia_tournament_receipt_v1(uuid,uuid)'::regprocedure);
BEGIN
    IF NOT public.trivia_event_flag_enabled('second_chance') THEN
        RAISE EXCEPTION 'post-apply assertion failed: second_chance must install ON (smart-gated)';
    END IF;
    IF strpos(v_admit, 'trivia_ledger_second_chance_free_entry') = 0
       OR strpos(v_admit, 'trivia_ledger_nightly_seat_ticket_entry') = 0
       OR strpos(v_admit, 'trivia_ledger_first_nightly_free_entry') = 0
       OR strpos(v_admit, 'trivia_ledger_hold(') = 0 THEN
        RAISE EXCEPTION 'post-apply assertion failed: trivia_tournament_admit lost a funding path';
    END IF;
    IF strpos(v_settle, 'trivia_second_chance_decide_v1') = 0 THEN
        RAISE EXCEPTION 'post-apply assertion failed: trivia_tournament_settle missing Second Chance hook';
    END IF;
    IF strpos(v_dto, '''secondChanceFree''') = 0
       OR strpos(v_rec, '''secondChance''') = 0 THEN
        RAISE EXCEPTION 'post-apply assertion failed: DTO or receipt missing Second Chance field';
    END IF;
    IF has_table_privilege('service_role', 'public.trivia_second_chance_awards', 'SELECT')
       OR has_table_privilege('anon', 'public.trivia_second_chance_awards', 'SELECT')
       OR has_table_privilege('authenticated', 'public.trivia_second_chance_awards', 'SELECT')
       OR has_function_privilege('anon', 'public.trivia_tournament_second_chance_v1(uuid,uuid)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_tournament_second_chance_v1(uuid,uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-apply assertion failed: Second Chance privileges leaked to browser roles';
    END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (Tier 3 — run as a new forward migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- SELECT public.trivia_event_flag_set('second_chance', false, 'rollback');
-- -- Reinstall trivia_tournament_admit (d8a2dc6c4077f4b14d34e9404ef04496),
-- -- trivia_tournament_settle (bac030e85703d8cb9334e9e292d276b3),
-- -- trivia_tournament_instance_dto (637cf070ffcf6fa0f4d488e935cd52c2), and
-- -- trivia_tournament_receipt_v1 (d256e52c47e266908f78f4e50adc28c2), then
-- -- DROP FUNCTION public.trivia_tournament_second_chance_v1(uuid, uuid);
-- -- DROP FUNCTION public.trivia_ledger_second_chance_free_entry(text, uuid, uuid, integer);
-- -- DROP FUNCTION public.trivia_second_chance_free_eligible_v1(uuid, uuid);
-- -- DROP FUNCTION public.trivia_second_chance_decide_recent_v1();
-- -- DROP FUNCTION public.trivia_second_chance_decide_v1(uuid);
-- -- DROP FUNCTION public.trivia_second_chance_candidates_v1(uuid);
-- -- DROP FUNCTION public.trivia_second_chance_has_non_horse_round1_v1(uuid);
-- COMMIT;
