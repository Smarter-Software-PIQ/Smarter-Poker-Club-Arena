-- trivia_friend_challenges_reach_horses (ledger 186): a friend challenge can target
-- any player, horses included; the horse answers like a person, with no tell.
DO $pre$
BEGIN
    IF md5(pg_get_functiondef('public.trivia_friend_challenge_create_v1(uuid, integer, integer, uuid)'::regprocedure))
       IS DISTINCT FROM '440e019319ca134e9d16b6ab1bd134fd' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_friend_challenge_create_v1 is not the installed body this edits';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_expire_stale_sessions_v1(integer)'::regprocedure))
       IS DISTINCT FROM 'e37b33945f9e5047fcbd054569e3422c' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_expire_stale_sessions_v1 is not the installed body this edits';
    END IF;
    IF to_regclass('public.trivia_friend_challenge_horse_answers') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: install the horse answer table first';
    END IF;
    IF to_regprocedure('public.trivia_friend_challenge_horse_answers_due_v1(uuid, text, integer, boolean)') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: the horse answer functions already exist';
    END IF;
END
$pre$;

-- One uniform draw in (0, 1) from the cryptographic generator.
CREATE FUNCTION public.trivia_friend_challenge__horse_u01()
RETURNS double precision LANGUAGE sql VOLATILE SET search_path TO '' AS $$
    SELECT ((('x' || encode(extensions.gen_random_bytes(6), 'hex'))::bit(48)::bigint)::double precision + 0.5)
           / 281474976710656.0
$$;

-- How long a person takes to answer an invitation. Two kinds of moment, as with
-- people: noticing it within a minute or two (median 40 s), or coming back to it
-- later (median 12 min, long tail). Both are log-normal, never under 6 s. A
-- retry after a refused attempt is the short kind (median 45 s).
CREATE FUNCTION public.trivia_friend_challenge__horse_delay_seconds(p_kind text)
RETURNS double precision LANGUAGE plpgsql VOLATILE SET search_path TO '' AS $$
DECLARE
    z double precision := sqrt(-2 * ln(public.trivia_friend_challenge__horse_u01()))
                          * cos(2 * pi() * public.trivia_friend_challenge__horse_u01());
BEGIN
    IF p_kind = 'retry' THEN
        RETURN 6 + exp(ln(45) + 0.6 * z);
    END IF;
    IF public.trivia_friend_challenge__horse_u01() < 0.6 THEN
        RETURN 6 + exp(ln(40) + 0.7 * z);
    END IF;
    RETURN 6 + exp(ln(720) + 0.9 * z);
END $$;

-- Drawn once, when the challenge is created: whether this horse answers at all
-- (85 %), and when. An instant at or after the challenge's expiry means it never
-- answered in time, exactly like a person who saw it too late.
CREATE FUNCTION public.trivia_friend_challenge__horse_draw(p_challenge_id uuid, p_horse_id uuid, p_created_at timestamptz)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path TO '' AS $$
DECLARE
    v_answers boolean := public.trivia_friend_challenge__horse_u01() < 0.85;
BEGIN
    INSERT INTO public.trivia_friend_challenge_horse_answers (challenge_id, horse_id, answers, answer_at)
    VALUES (p_challenge_id, p_horse_id, v_answers,
            CASE WHEN v_answers
                 THEN p_created_at + make_interval(secs => public.trivia_friend_challenge__horse_delay_seconds('first'))
            END);
END $$;

-- Act on one challenged horse's drawn answer, if it is due. The horse accepts
-- through the same bind a person's acceptance uses, with the committed plan an
-- automatic runback uses. Returns {state: pending|busy|retry|lapsed|accepted}.
CREATE FUNCTION public.trivia_friend_challenge__horse_answer(p_challenge_id uuid, p_notify boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions' AS $$
DECLARE
    v_c public.trivia_friend_challenges%ROWTYPE;
    v_a public.trivia_friend_challenge_horse_answers%ROWTYPE;
    v_t timestamptz := clock_timestamp();
    v_bind_at timestamptz;
    v_rules_version text;
    v_rules jsonb;
    v_window integer;
    v_cfg public.trivia_pvp_engine_config%ROWTYPE;
    v_plan jsonb;
    v_bal bigint;
    v_challenger_horse boolean;
    v_ticket uuid;
    v_wait integer;
    v_match_id uuid;
    v_bind jsonb;
    v_existing record;
    v_reason text;
    v_retry boolean := false;
    v_sqlstate text;
BEGIN
    SELECT * INTO v_c FROM public.trivia_friend_challenges WHERE id = p_challenge_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN jsonb_build_object('state', 'busy'); END IF;
    SELECT * INTO v_a FROM public.trivia_friend_challenge_horse_answers WHERE challenge_id = p_challenge_id FOR UPDATE;
    IF NOT FOUND OR v_a.outcome IS NOT NULL THEN RETURN jsonb_build_object('state', 'done'); END IF;

    -- The challenger cancelled first, or the challenge already closed.
    IF v_c.status <> 'open' THEN
        UPDATE public.trivia_friend_challenge_horse_answers
           SET outcome = 'lapsed', outcome_reason = 'challenge_' || v_c.status, resolved_at = v_t
         WHERE challenge_id = p_challenge_id;
        RETURN jsonb_build_object('state', 'lapsed');
    END IF;
    -- Never answered in time: it simply expires, as an unanswered invitation does.
    IF v_c.expires_at <= v_t AND (v_a.answer_at IS NULL OR v_a.answer_at >= v_c.expires_at) THEN
        UPDATE public.trivia_friend_challenges SET status = 'expired', updated_at = v_t
         WHERE id = p_challenge_id AND status = 'open';
        UPDATE public.trivia_friend_challenge_horse_answers
           SET outcome = 'lapsed', outcome_reason = 'never_answered', resolved_at = v_t
         WHERE challenge_id = p_challenge_id;
        RETURN jsonb_build_object('state', 'lapsed');
    END IF;
    IF v_a.answer_at IS NULL OR v_a.answer_at > v_t OR v_a.answer_at >= v_c.expires_at THEN
        RETURN jsonb_build_object('state', 'pending');
    END IF;

    SELECT c.rules_version_id INTO v_rules_version
      FROM public.trivia_rules_current AS c WHERE c.rules_key = 'pvp.standard' FOR SHARE OF c;
    v_rules := public.trivia_rules_get(v_rules_version);
    v_window := COALESCE((v_rules -> 'rules' ->> 'match_window_seconds')::integer, 0);
    SELECT * INTO v_cfg FROM public.trivia_pvp_engine_config WHERE id = 1 FOR SHARE;

    -- When the horse answered. A person's acceptance starts the match at once,
    -- whether or not the challenger is watching. A challenger who is watching
    -- reads within seconds, so the match starts as they see it; a challenger who
    -- was away finds a match that has been running since the horse answered.
    -- Never earlier than leaves the clocks sound (5 minutes still to play).
    IF v_t - v_a.answer_at <= interval '60 seconds' THEN
        v_bind_at := v_t;
    ELSIF v_window >= 600 AND v_t - v_a.answer_at <= make_interval(secs => v_window - 300) THEN
        v_bind_at := v_a.answer_at;
        -- The challenger has played since then, so they are here: start now.
        IF EXISTS (SELECT 1 FROM public.trivia_pvp_matches m
                    WHERE (m.player1_id = v_c.challenger_id OR m.player2_id = v_c.challenger_id)
                      AND m.created_at >= v_a.answer_at)
           OR EXISTS (SELECT 1 FROM public.trivia_pvp_queue q
                       WHERE q.user_id = v_c.challenger_id AND q.created_at >= v_a.answer_at) THEN
            v_bind_at := v_t;
        END IF;
    ELSE
        -- Nobody read it while it could still be played: the horse looks again later.
        v_retry := true;
        v_reason := 'answer_unseen';
    END IF;

    IF NOT v_retry THEN
        IF v_c.challenger_id < v_a.horse_id THEN
            PERFORM public.trivia_pvp__user_lock(v_c.challenger_id);
            PERFORM public.trivia_pvp__user_lock(v_a.horse_id);
        ELSE
            PERFORM public.trivia_pvp__user_lock(v_a.horse_id);
            PERFORM public.trivia_pvp__user_lock(v_c.challenger_id);
        END IF;

        IF v_rules_version IS NULL OR v_cfg.id IS NULL OR NOT v_cfg.joins_enabled OR NOT v_cfg.horses_enabled THEN
            v_retry := true; v_reason := 'pvp_paused';
        ELSIF EXISTS (SELECT 1 FROM public.trivia_pvp_active_seats WHERE user_id = v_c.challenger_id) THEN
            v_retry := true; v_reason := 'challenger_already_in_match';
        ELSIF EXISTS (SELECT 1 FROM public.trivia_pvp_active_seats WHERE user_id = v_a.horse_id) THEN
            v_retry := true; v_reason := 'horse_in_match';
        ELSIF (SELECT count(*) FROM public.trivia_pvp_matches WHERE engine_version = 'pvp-v2'
                 AND match_kind = 'human_horse' AND status IN ('pending', 'active', 'settling')) >= v_cfg.horse_concurrency_ceiling THEN
            v_retry := true; v_reason := 'horse_ceiling';
        END IF;
    END IF;

    IF NOT v_retry THEN
        SELECT jsonb_build_object('tier', coalesce(p.skill_tier, 'Newcomer'),
                                  'secret_key_id', (SELECT key_id FROM public.trivia_pvp__active_secret()))
          INTO v_plan
          FROM public.trivia_pvp_horse_personas h JOIN public.profiles p ON p.id = h.horse_id
         WHERE h.horse_id = v_a.horse_id AND h.active AND p.is_horse
           AND coalesce(p.horse_status, 'available') = 'available'
         FOR UPDATE OF h;
        SELECT COALESCE(p.diamonds, 0)::bigint, COALESCE(p.is_horse, false) INTO v_bal, v_challenger_horse
          FROM public.profiles p WHERE p.id = v_c.challenger_id;
        IF v_plan IS NULL THEN
            v_reason := 'horse_unavailable';
        ELSIF v_bal IS NULL OR v_challenger_horse THEN
            v_reason := 'challenger_profile_not_found';
        ELSIF v_bal < v_c.stake_amount THEN
            v_reason := 'challenger_insufficient_diamonds';
        END IF;
        IF v_reason IS NOT NULL THEN
            UPDATE public.trivia_friend_challenge_horse_answers
               SET outcome = 'lapsed', outcome_reason = v_reason, attempts = attempts + 1, resolved_at = v_t
             WHERE challenge_id = p_challenge_id;
            RETURN jsonb_build_object('state', 'lapsed');
        END IF;

        BEGIN
            PERFORM public.trivia_pvp__bucket_lock(v_c.stake_amount, v_rules_version);
            -- As with a person's acceptance: the challenger's open public search ends,
            -- so they cannot be paired with anyone else as well.
            FOR v_existing IN
                SELECT q.id, q.lease_expires_at FROM public.trivia_pvp_queue AS q
                 WHERE q.user_id = v_c.challenger_id AND q.status = 'waiting'
                 ORDER BY q.id FOR UPDATE OF q
            LOOP
                PERFORM public.trivia_pvp__end_ticket(v_existing.id,
                    CASE WHEN v_existing.lease_expires_at <= v_t THEN 'lease_expired' ELSE 'cancelled' END, v_t);
            END LOOP;

            v_wait := public.trivia_pvp__draw_wait_seconds();
            PERFORM set_config('trivia_pvp.v2_authority', 'ticket:' || v_c.challenger_id::text, true);
            INSERT INTO public.trivia_pvp_queue (
                user_id, stake_amount, status, expires_at, created_at, engine_version, client_nonce, rules_version_id,
                joined_at, heartbeat_at, lease_expires_at, horse_wait_seconds, horse_eligible_at, updated_at
            ) VALUES (
                v_c.challenger_id, v_c.stake_amount, 'waiting',
                v_bind_at + make_interval(secs => GREATEST(v_cfg.max_search_seconds, v_wait + 30)), v_bind_at,
                'pvp-v2', gen_random_uuid(), v_rules_version, v_bind_at, v_bind_at,
                v_bind_at + make_interval(secs => v_cfg.lease_seconds), v_wait,
                v_bind_at + make_interval(secs => v_wait), v_bind_at
            ) RETURNING id INTO v_ticket;

            v_match_id := gen_random_uuid();
            PERFORM set_config('trivia_pvp.v2_authority', v_match_id::text, true);
            v_bind := public.trivia_pvp__bind_match(v_match_id, 'human_horse', v_c.challenger_id, v_a.horse_id,
                v_ticket, NULL, v_c.stake_amount, v_rules_version, v_bind_at, v_plan);
            UPDATE public.trivia_pvp_queue
               SET status = 'matched', match_id = v_match_id, matched_at = v_bind_at, match_kind = 'horse',
                   ended_at = v_bind_at, end_reason = 'matched', updated_at = GREATEST(updated_at, v_bind_at)
             WHERE id = v_ticket;
            PERFORM public.trivia_pvp__log(v_match_id, v_ticket, v_c.challenger_id, 'system', 'match_created',
                jsonb_build_object('kind', 'human_horse', 'source', 'friend_challenge', 'challenge_id', v_c.id,
                    'challenge_code', v_c.challenge_code, 'side', 1, 'stake', v_c.stake_amount,
                    'rules_version_id', v_rules_version, 'waited_ms', 0, 'roster_hash', v_bind ->> 'roster_hash'),
                v_bind_at);
            PERFORM public.trivia_pvp__log(v_match_id, NULL, NULL, 'system', 'match_active',
                jsonb_build_object('source', 'friend_challenge', 'challenge_id', v_c.id,
                    'sessions', v_bind -> 'sessions', 'deadline_at', v_bind -> 'deadline_at'),
                v_bind_at);
            PERFORM set_config('trivia_pvp.v2_authority', '', true);

            UPDATE public.trivia_friend_challenges
               SET status = 'accepted', match_id = v_match_id, updated_at = v_bind_at
             WHERE id = v_c.id;
            UPDATE public.trivia_friend_challenge_horse_answers
               SET outcome = 'accepted', outcome_reason = NULL, attempts = attempts + 1, bound_at = v_bind_at,
                   match_id = v_match_id, resolved_at = v_t
             WHERE challenge_id = p_challenge_id;
        EXCEPTION WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
            PERFORM set_config('trivia_pvp.v2_authority', '', true);
            IF v_sqlstate = 'P5002' THEN
                v_retry := true; v_reason := 'treasury_unavailable';
            ELSE
                UPDATE public.trivia_friend_challenge_horse_answers
                   SET outcome = 'lapsed', attempts = attempts + 1, resolved_at = v_t,
                       outcome_reason = CASE WHEN v_sqlstate = 'P5001' THEN 'challenger_insufficient_diamonds'
                                             ELSE 'match_create_failed:' || v_sqlstate END
                 WHERE challenge_id = p_challenge_id;
                RETURN jsonb_build_object('state', 'lapsed');
            END IF;
        END;
    END IF;

    IF v_retry THEN
        -- Like a person whose acceptance was refused, the horse tries again a
        -- little later, at most three more times, and only while it is open.
        UPDATE public.trivia_friend_challenge_horse_answers
           SET answer_at = v_t + make_interval(secs => public.trivia_friend_challenge__horse_delay_seconds('retry')),
               attempts = attempts + 1, outcome_reason = v_reason
         WHERE challenge_id = p_challenge_id
         RETURNING * INTO v_a;
        IF v_a.attempts >= 4 OR v_a.answer_at >= v_c.expires_at THEN
            UPDATE public.trivia_friend_challenge_horse_answers
               SET outcome = 'lapsed', resolved_at = v_t
             WHERE challenge_id = p_challenge_id;
            RETURN jsonb_build_object('state', 'lapsed');
        END IF;
        RETURN jsonb_build_object('state', 'retry');
    END IF;

    IF p_notify THEN
        -- The same invalidation a person's acceptance sends: wake the challenger.
        BEGIN
            PERFORM realtime.send(jsonb_build_object('type', 'state_change', 'entityId', v_match_id, 'state', 'accepted',
                        'action', 'accept', 'challengeCode', v_c.challenge_code, 'matchId', v_match_id),
                    'match_update', 'trivia:pvp:user:' || v_c.challenger_id::text, false);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'friend challenge acceptance invalidation unavailable (%)', SQLSTATE;
        END;
    END IF;
    RETURN jsonb_build_object('state', 'accepted', 'challengeId', v_c.id, 'challengeCode', v_c.challenge_code,
        'challengerId', v_c.challenger_id, 'matchId', v_match_id);
END $$;

-- Every reader of a challenge calls this first: the API before it lists, shows,
-- creates, accepts or cancels, and the hourly stale sweep. Scoped to one
-- challenger, one code, or (the sweep) every due answer. The result names the
-- matches it bound, for the caller's own acceptance broadcast; it is never part
-- of any player-facing payload.
CREATE FUNCTION public.trivia_friend_challenge_horse_answers_due_v1(
    p_challenger_id uuid DEFAULT NULL, p_challenge_code text DEFAULT NULL,
    p_limit integer DEFAULT 25, p_notify boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions' AS $$
DECLARE
    v_id uuid;
    v_res jsonb;
    v_bound jsonb := '[]'::jsonb;
    v_counts jsonb := '{}'::jsonb;
    v_code text := NULLIF(upper(btrim(COALESCE(p_challenge_code, ''))), '');
BEGIN
    FOR v_id IN
        SELECT a.challenge_id
          FROM public.trivia_friend_challenge_horse_answers a
          JOIN public.trivia_friend_challenges c ON c.id = a.challenge_id
         WHERE a.outcome IS NULL
           AND (p_challenger_id IS NULL OR c.challenger_id = p_challenger_id)
           AND (v_code IS NULL OR c.challenge_code = v_code)
           AND (c.status <> 'open' OR c.expires_at <= clock_timestamp()
                OR (a.answer_at <= clock_timestamp() AND a.answer_at < c.expires_at))
         ORDER BY a.answer_at NULLS FIRST, a.challenge_id
         LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
    LOOP
        BEGIN
            v_res := public.trivia_friend_challenge__horse_answer(v_id, COALESCE(p_notify, false));
        EXCEPTION WHEN OTHERS THEN
            v_res := jsonb_build_object('state', 'failed');
            RAISE WARNING 'friend challenge horse answer % failed (%)', v_id, SQLSTATE;
        END;
        v_counts := v_counts || jsonb_build_object(v_res ->> 'state',
            COALESCE((v_counts ->> (v_res ->> 'state'))::integer, 0) + 1);
        IF v_res ->> 'state' = 'accepted' THEN
            v_bound := v_bound || jsonb_build_array(v_res - 'state');
        END IF;
    END LOOP;
    RETURN jsonb_build_object('success', true, 'bound', v_bound, 'counts', v_counts);
END $$;

REVOKE ALL ON FUNCTION public.trivia_friend_challenge__horse_u01() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trivia_friend_challenge__horse_delay_seconds(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trivia_friend_challenge__horse_draw(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trivia_friend_challenge__horse_answer(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trivia_friend_challenge_horse_answers_due_v1(uuid, text, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trivia_friend_challenge_horse_answers_due_v1(uuid, text, integer, boolean) TO service_role;
CREATE OR REPLACE FUNCTION public.trivia_friend_challenge_create_v1(p_user_id uuid, p_stake_amount integer, p_expires_minutes integer DEFAULT 30, p_challenged_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_stake integer := COALESCE(p_stake_amount, 25);
    v_ttl integer := LEAST(GREATEST(COALESCE(p_expires_minutes, 30), 5), 1440);
    v_open_count integer := 0;
    v_code text;
    v_attempt integer := 0;
    v_row public.trivia_friend_challenges%ROWTYPE;
    v_display_name text;
    v_challenged_name text;
    v_challenged_horse boolean := false;
BEGIN
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
    END IF;
    IF v_stake NOT IN (10, 25, 50, 100) THEN
        RETURN jsonb_build_object('success', false, 'error', 'invalid_stake_amount');
    END IF;
    IF p_challenged_user_id IS NOT NULL THEN
        IF p_challenged_user_id = p_user_id THEN
            RETURN jsonb_build_object('success', false, 'error', 'cannot_challenge_self');
        END IF;
        -- Any player can be challenged, horses included (CLAUDE.md 10.5): the
        -- target is looked up the same way whoever it is, and nothing in the
        -- response says which kind of player it is.
        SELECT COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), ''), NULLIF(btrim(p.full_name), ''), 'Player'),
               COALESCE(p.is_horse, false)
          INTO v_challenged_name, v_challenged_horse
          FROM public.profiles p
         WHERE p.id = p_challenged_user_id;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'challenged_user_not_found');
        END IF;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('trivia_friend_challenge:' || p_user_id::text));

    UPDATE public.trivia_friend_challenges
       SET status = 'expired', updated_at = now()
     WHERE challenger_id = p_user_id
       AND status = 'open'
       AND expires_at <= now();

    SELECT count(*)::integer INTO v_open_count
      FROM public.trivia_friend_challenges
     WHERE challenger_id = p_user_id
       AND status = 'open'
       AND expires_at > now();

    IF v_open_count >= 5 THEN
        RETURN jsonb_build_object('success', false, 'error', 'too_many_open_challenges', 'maxOpen', 5);
    END IF;

    LOOP
        v_attempt := v_attempt + 1;
        v_code := upper(substr(md5(gen_random_uuid()::text || ':' || clock_timestamp()::text || ':' || v_attempt::text), 1, 8));
        BEGIN
            INSERT INTO public.trivia_friend_challenges (
                challenge_code, challenger_id, challenged_user_id, stake_amount, status, expires_at
            ) VALUES (
                v_code, p_user_id, p_challenged_user_id, v_stake, 'open', now() + make_interval(mins => v_ttl)
            )
            RETURNING * INTO v_row;
            EXIT;
        EXCEPTION
            WHEN unique_violation THEN
                IF v_attempt >= 8 THEN
                    RETURN jsonb_build_object('success', false, 'error', 'code_generation_failed');
                END IF;
            WHEN foreign_key_violation THEN
                RETURN jsonb_build_object('success', false, 'error', 'challenged_user_not_found');
        END;
    END LOOP;

    -- A horse answers an invitation the way a person does: later, and not
    -- always. The answer is drawn now and kept server-side only; it is acted on
    -- when anything next reads the challenge after the drawn instant.
    IF v_challenged_horse THEN
        PERFORM public.trivia_friend_challenge__horse_draw(v_row.id, p_challenged_user_id, v_row.created_at);
    END IF;

    SELECT COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), ''), NULLIF(btrim(p.full_name), ''), 'Player')
      INTO v_display_name
      FROM public.profiles p
     WHERE p.id = p_user_id;

    RETURN jsonb_build_object(
        'success', true,
        'challenge', jsonb_build_object(
            'id', v_row.id,
            'challengeCode', v_row.challenge_code,
            'stakeAmount', v_row.stake_amount,
            'status', v_row.status,
            'matchId', v_row.match_id,
            'expiresAt', v_row.expires_at,
            'createdAt', v_row.created_at,
            'challengerDisplayName', COALESCE(v_display_name, 'Player'),
            'challengedDisplayName', v_challenged_name,
            'isTargeted', (v_row.challenged_user_id IS NOT NULL),
            'isOwner', true,
            'canAccept', false
        )
    );
END;
$function$;
-- The hourly stale sweep is a reader too. Edited in place on the installed body
-- (shared with the solo-settlement and abandoned-match work), anchored on its
-- first statement, so nothing else in it changes.
DO $sweep$
DECLARE d text; n text;
BEGIN
    d := pg_get_functiondef('public.trivia_expire_stale_sessions_v1(integer)'::regprocedure);
    n := replace(d, E'BEGIN\n    -- A seat in a live PvP match belongs to the match engine.',
           E'BEGIN\n'
        || E'    -- A challenged horse answers when something reads the challenge after its\n'
        || E'    -- drawn instant; this hourly sweep is one such reader (ledger 186).\n'
        || E'    BEGIN\n'
        || E'        PERFORM public.trivia_friend_challenge_horse_answers_due_v1(NULL, NULL, 25, true);\n'
        || E'    EXCEPTION WHEN OTHERS THEN\n'
        || E'        RAISE WARNING ''friend challenge horse answers skipped (%)'', SQLSTATE;\n'
        || E'    END;\n'
        || E'    -- A seat in a live PvP match belongs to the match engine.');
    IF n = d THEN RAISE EXCEPTION 'anchor missing: stale sweep'; END IF;
    EXECUTE n;
END
$sweep$;

DO $post$
BEGIN
    IF md5(pg_get_functiondef('public.trivia_friend_challenge_create_v1(uuid, integer, integer, uuid)'::regprocedure))
       IS DISTINCT FROM '41cea68edfaf0891379728e027862a29'
       OR md5(pg_get_functiondef('public.trivia_expire_stale_sessions_v1(integer)'::regprocedure))
       IS DISTINCT FROM '722af5c25373319eb67869b071c43573'
       OR md5(pg_get_functiondef('public.trivia_friend_challenge__horse_answer(uuid, boolean)'::regprocedure))
       IS DISTINCT FROM '883acf5b14f9d9638072185f82d5fccf' THEN
        RAISE EXCEPTION 'post-check failed: an installed body is not the rehearsed one';
    END IF;
    IF EXISTS (SELECT 1 FROM (VALUES ('anon'), ('authenticated')) AS g(role)
                WHERE has_table_privilege(g.role, 'public.trivia_friend_challenge_horse_answers', 'SELECT')
                   OR has_function_privilege(g.role, 'public.trivia_friend_challenge_horse_answers_due_v1(uuid, text, integer, boolean)', 'EXECUTE')
                   OR has_function_privilege(g.role, 'public.trivia_friend_challenge__horse_answer(uuid, boolean)', 'EXECUTE')) THEN
        RAISE EXCEPTION 'post-check failed: a browser role can reach the horse answer';
    END IF;
END
$post$;