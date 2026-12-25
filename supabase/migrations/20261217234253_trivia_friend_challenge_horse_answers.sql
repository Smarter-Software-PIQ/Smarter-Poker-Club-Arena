-- ═══════════════════════════════════════════════════════════════════════
-- trivia_friend_challenge_horse_answers (ledger 186)
-- ═══════════════════════════════════════════════════════════════════════
-- A friend challenge can now target a horse, and a horse answers an
-- invitation the way a person does: later, and not always. How and when it
-- answers is drawn when the challenge is created and kept here, server-side
-- only: row level security with no policy, and no grant to any browser role.
-- ═══════════════════════════════════════════════════════════════════════

DO $pre$
BEGIN
    IF to_regclass('public.trivia_friend_challenge_horse_answers') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_friend_challenge_horse_answers already exists';
    END IF;
END
$pre$;

CREATE TABLE public.trivia_friend_challenge_horse_answers (
    challenge_id uuid PRIMARY KEY REFERENCES public.trivia_friend_challenges(id) ON DELETE CASCADE,
    horse_id uuid NOT NULL,
    answers boolean NOT NULL,
    answer_at timestamptz,
    attempts smallint NOT NULL DEFAULT 0,
    outcome text,
    outcome_reason text,
    bound_at timestamptz,
    match_id uuid,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT trivia_friend_challenge_horse_answers_outcome CHECK (outcome IS NULL OR outcome IN ('accepted', 'lapsed')),
    CONSTRAINT trivia_friend_challenge_horse_answers_instant CHECK (answers = (answer_at IS NOT NULL))
);
CREATE INDEX trivia_friend_challenge_horse_answers_pending
    ON public.trivia_friend_challenge_horse_answers (answer_at) WHERE outcome IS NULL;
ALTER TABLE public.trivia_friend_challenge_horse_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trivia_friend_challenge_horse_answers FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.trivia_friend_challenge_horse_answers IS
    'How and when a challenged horse answers a Trivia friend challenge, drawn at creation. Server-side only (ledger 186).';

DO $post$
BEGIN
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.trivia_friend_challenge_horse_answers'::regclass)
       OR has_table_privilege('anon', 'public.trivia_friend_challenge_horse_answers', 'SELECT')
       OR has_table_privilege('authenticated', 'public.trivia_friend_challenge_horse_answers', 'SELECT') THEN
        RAISE EXCEPTION 'post-check failed: the horse answer table is reachable from a browser role';
    END IF;
END
$post$;