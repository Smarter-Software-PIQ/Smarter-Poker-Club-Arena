-- trivia_friend_challenge_horse_acceptance_is_announced (ledger 188): each horse
-- acceptance of a friend challenge is announced exactly once.
DO $pre$
BEGIN
    IF to_regclass('public.trivia_friend_challenge_horse_answers') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: the horse answer table is not installed';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'trivia_friend_challenge_horse_answers' AND column_name = 'announced_at')
       OR to_regprocedure('public.trivia_friend_challenge_horse_acceptances_announce_v1(uuid, text, integer)') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: the announcement objects already exist';
    END IF;
END
$pre$;

ALTER TABLE public.trivia_friend_challenge_horse_answers ADD COLUMN announced_at timestamptz;

CREATE FUNCTION public.trivia_friend_challenge_horse_acceptances_announce_v1(
    p_challenger_id uuid DEFAULT NULL, p_challenge_code text DEFAULT NULL, p_limit integer DEFAULT 25)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions' AS $$
DECLARE
    v_code text := NULLIF(upper(btrim(COALESCE(p_challenge_code, ''))), '');
    v_items jsonb;
BEGIN
    WITH due AS (
        SELECT a.challenge_id
          FROM public.trivia_friend_challenge_horse_answers a
          JOIN public.trivia_friend_challenges c ON c.id = a.challenge_id
         WHERE a.outcome = 'accepted' AND a.announced_at IS NULL
           AND (p_challenger_id IS NULL OR c.challenger_id = p_challenger_id)
           AND (v_code IS NULL OR c.challenge_code = v_code)
         ORDER BY a.resolved_at, a.challenge_id
         LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
           FOR UPDATE OF a SKIP LOCKED
    ), claimed AS (
        UPDATE public.trivia_friend_challenge_horse_answers a
           SET announced_at = clock_timestamp()
          FROM due
         WHERE a.challenge_id = due.challenge_id
     RETURNING a.challenge_id, a.match_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'challengeId', c.id, 'challengeCode', c.challenge_code, 'challengerId', c.challenger_id,
               'stakeAmount', c.stake_amount, 'matchId', claimed.match_id)
             ORDER BY c.challenge_code), '[]'::jsonb)
      INTO v_items
      FROM claimed JOIN public.trivia_friend_challenges c ON c.id = claimed.challenge_id;
    RETURN jsonb_build_object('success', true, 'items', v_items);
END $$;

REVOKE ALL ON FUNCTION public.trivia_friend_challenge_horse_acceptances_announce_v1(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trivia_friend_challenge_horse_acceptances_announce_v1(uuid, text, integer) TO service_role;

DO $post$
BEGIN
    IF md5(pg_get_functiondef('public.trivia_friend_challenge_horse_acceptances_announce_v1(uuid, text, integer)'::regprocedure))
       IS DISTINCT FROM '79e5f75f369bb0133241daf44589c0ca' THEN
        RAISE EXCEPTION 'post-check failed: the announce function is not the rehearsed body';
    END IF;
    IF has_function_privilege('anon', 'public.trivia_friend_challenge_horse_acceptances_announce_v1(uuid, text, integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_friend_challenge_horse_acceptances_announce_v1(uuid, text, integer)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: a browser role can claim an announcement';
    END IF;
END
$post$;