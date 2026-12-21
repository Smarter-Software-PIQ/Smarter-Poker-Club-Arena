-- ═══════════════════════════════════════════════════════════════════════════
-- 20261219154000_trivia_review_queue_unlocks_unreviewed_and_prioritizes_thin_categories.sql
-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:        2 (view replacement + explicit view ACL restatement; no table DDL)
-- AUTHOR:      Antigravity (Trivia DB lane, 2026-12-19)
-- AFFECTS:     public.trivia_review_queue_v1
-- IRREVERSIBLE: no (rollback section below)
--
-- WHY:
--   On production (`kuklfnapbkmacvwxktbh`), `trivia_question_eligibility_v1`
--   rejects any question whose current revision lacks a verified full review
--   (`trivia_question_reviews` row) as `no_full_review`, while
--   `trivia_review_queue_v1` filtered `WHERE q.audit_verified IS NULL`.
--   Consequently, canonical `quality_score >= 6` questions in thin categories
--   (`poker_history`, `famous_hands`, `player_profiles`, etc.) carrying legacy
--   `q.audit_verified = TRUE` with no `trivia_question_reviews` row were
--   permanently deadlocked: ineligible for play (`no_full_review`) yet invisible
--   to `trivia_review_queue_v1`. Furthermore, `trivia_review_queue_v1` assigned
--   flat `priority = 1` across all `quality_score >= 7` categories instead of
--   draining thin tournament categories first.
--
-- HOW:
--   1. Preserve exact column names, order, types, `security_invoker = true`,
--      and `service_role`-only SELECT privilege of `public.trivia_review_queue_v1`:
--      `(question_id, revision_id, category, difficulty, quality_score, created_at, priority, inconclusive_attempts)`.
--   2. Admit canonical, structurally-valid, non-quarantined `COALESCE(q.quality_score, 0) >= 6`
--      questions where `(q.audit_verified IS NULL OR q.audit_verified IS TRUE)` AND
--      no terminal review (`verdict IN ('verified', 'failed')`) exists for
--      `c.current_revision_id`, with `inconclusive_attempts < 3`.
--   3. Rank thin tournament categories (`poker_history`, `famous_hands`,
--      `player_profiles`, `gto_scenarios`, `tournament_facts`, `gto_theory`)
--      with `quality_score >= 7` at `priority = 0` ahead of `priority = 1` and `2`.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
DECLARE
    v_cols text;
BEGIN
    IF to_regclass('public.trivia_review_queue_v1') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_review_queue_v1 does not exist';
    END IF;
    SELECT string_agg(a.attname || ':' || pg_catalog.format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
      INTO v_cols
      FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = 'public.trivia_review_queue_v1'::regclass
       AND a.attnum > 0
       AND NOT a.attisdropped;
    IF v_cols IS DISTINCT FROM 'question_id:uuid,revision_id:uuid,category:text,difficulty:text,quality_score:integer,created_at:timestamp with time zone,priority:integer,inconclusive_attempts:integer' THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_review_queue_v1 column contract changed: %', v_cols;
    END IF;
END
$pre$;

CREATE OR REPLACE VIEW public.trivia_review_queue_v1 WITH (security_invoker = true) AS
SELECT x.question_id,
       x.revision_id,
       x.category,
       x.difficulty,
       x.quality_score,
       x.created_at,
       x.priority,
       x.inconclusive_attempts
  FROM (
      SELECT q.id AS question_id,
             c.current_revision_id AS revision_id,
             q.category,
             q.difficulty,
             q.quality_score,
             q.created_at,
             CASE
                 WHEN q.quality_score >= 7
                      AND q.category IN (
                          'poker_history',
                          'famous_hands',
                          'player_profiles',
                          'gto_scenarios',
                          'tournament_facts',
                          'gto_theory'
                      )
                 THEN 0
                 WHEN q.quality_score >= 7 THEN 1
                 ELSE 2
             END AS priority,
             (
                 SELECT count(*)::integer
                   FROM public.trivia_question_reviews rv
                  WHERE rv.revision_id = c.current_revision_id
                    AND rv.verdict = 'inconclusive'
             ) AS inconclusive_attempts
        FROM public.trivia_questions q
        JOIN public.trivia_question_curation c ON c.question_id = q.id
        JOIN public.trivia_question_revisions r ON r.id = c.current_revision_id
       WHERE (q.audit_verified IS NULL OR q.audit_verified IS TRUE)
         AND COALESCE(q.quality_score, 0) >= 6
         AND c.canonical_question_id = q.id
         AND r.structurally_valid
         AND NOT EXISTS (
             SELECT 1
               FROM public.trivia_question_quarantine z
              WHERE z.question_id = q.id
                AND z.released_at IS NULL
         )
         AND NOT EXISTS (
             SELECT 1
               FROM public.trivia_question_reviews rv
              WHERE rv.revision_id = c.current_revision_id
                AND rv.verdict IN ('verified', 'failed')
         )
  ) x
 WHERE x.inconclusive_attempts < 3;

REVOKE ALL ON public.trivia_review_queue_v1 FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.trivia_review_queue_v1 TO service_role;

DO $post$
DECLARE
    v_cols text;
    v_opts text[];
BEGIN
    SELECT string_agg(a.attname || ':' || pg_catalog.format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
      INTO v_cols
      FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = 'public.trivia_review_queue_v1'::regclass
       AND a.attnum > 0
       AND NOT a.attisdropped;
    IF v_cols IS DISTINCT FROM 'question_id:uuid,revision_id:uuid,category:text,difficulty:text,quality_score:integer,created_at:timestamp with time zone,priority:integer,inconclusive_attempts:integer' THEN
        RAISE EXCEPTION 'post-apply assertion failed: trivia_review_queue_v1 column contract drifted: %', v_cols;
    END IF;
    SELECT reloptions INTO v_opts
      FROM pg_catalog.pg_class
     WHERE oid = 'public.trivia_review_queue_v1'::regclass;
    IF NOT (COALESCE(v_opts, '{}'::text[]) @> ARRAY['security_invoker=true']) THEN
        RAISE EXCEPTION 'post-apply assertion failed: trivia_review_queue_v1 lost security_invoker=true';
    END IF;
    IF has_table_privilege('anon', 'public.trivia_review_queue_v1', 'SELECT')
       OR has_table_privilege('authenticated', 'public.trivia_review_queue_v1', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.trivia_review_queue_v1', 'SELECT') THEN
        RAISE EXCEPTION 'post-apply assertion failed: trivia_review_queue_v1 ACL boundary invalid';
    END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (run as a new forward migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- CREATE OR REPLACE VIEW public.trivia_review_queue_v1 WITH (security_invoker = true) AS
-- SELECT x.* FROM (
--     SELECT q.id AS question_id, c.current_revision_id AS revision_id, q.category, q.difficulty,
--            q.quality_score, q.created_at,
--            CASE WHEN q.quality_score >= 7 THEN 1 ELSE 2 END AS priority,
--            (SELECT count(*)::int FROM public.trivia_question_reviews rv
--              WHERE rv.revision_id = c.current_revision_id AND rv.verdict = 'inconclusive') AS inconclusive_attempts
--       FROM public.trivia_questions q
--       JOIN public.trivia_question_curation c ON c.question_id = q.id
--       JOIN public.trivia_question_revisions r ON r.id = c.current_revision_id
--      WHERE q.audit_verified IS NULL
--        AND coalesce(q.quality_score, 0) >= 6
--        AND c.canonical_question_id = q.id
--        AND r.structurally_valid
--        AND NOT EXISTS (SELECT 1 FROM public.trivia_question_quarantine z
--                         WHERE z.question_id = q.id AND z.released_at IS NULL)
-- ) x WHERE x.inconclusive_attempts < 3;
-- REVOKE ALL ON public.trivia_review_queue_v1 FROM PUBLIC, anon, authenticated, service_role;
-- GRANT SELECT ON public.trivia_review_queue_v1 TO service_role;
-- COMMIT;