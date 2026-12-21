-- ═══════════════════════════════════════════════════════════════════════════
-- 20261219152000_trivia_second_chance_awards_table.sql
-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:        2 (additive private Trivia table + RLS + explicit REVOKE ALL; no live-table DDL)
-- AUTHOR:      Antigravity (Trivia DB lane, 2026-12-19)
-- AFFECTS:     public.trivia_second_chance_awards (new RLS-protected table)
-- IRREVERSIBLE: no (rollback section below)
--
-- WHY:
--   Dedicated storage table for Smart-Gated Second Chance (Best Early Exit):
--   at most one award per settled source public Nightly tournament (`PRIMARY KEY`
--   on `source_tournament_id`), separated from function DDL per repository
--   table-then-function convention (matching 20261217234253 / 20261218142000).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
    IF to_regclass('public.trivia_tournaments') IS NULL
       OR to_regclass('public.trivia_tournament_entrants') IS NULL THEN
        RAISE EXCEPTION 'pre-flight failed: Trivia tournament base relations missing';
    END IF;
    IF to_regclass('public.trivia_second_chance_awards') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: public.trivia_second_chance_awards already exists';
    END IF;
END
$pre$;

CREATE TABLE public.trivia_second_chance_awards (
    source_tournament_id   uuid        PRIMARY KEY REFERENCES public.trivia_tournaments (id),
    user_id                uuid        NOT NULL,
    entrant_id             uuid        NOT NULL REFERENCES public.trivia_tournament_entrants (id),
    eliminated_round       integer     NOT NULL CHECK (eliminated_round IN (1, 2)),
    correct_count          integer     NOT NULL CHECK (correct_count >= 0),
    answer_time_ms         bigint,
    candidates             integer     NOT NULL CHECK (candidates >= 1),
    decided_at             timestamptz NOT NULL DEFAULT now(),
    expires_at             timestamptz NOT NULL,
    redeemed_tournament_id uuid        REFERENCES public.trivia_tournaments (id),
    redeemed_reference     text        CHECK (redeemed_reference ~ '^trivia_tourn_entry_'),
    ledger_journal_id      uuid,
    redeemed_at            timestamptz,
    CHECK (expires_at > decided_at),
    CHECK (redeemed_tournament_id IS DISTINCT FROM source_tournament_id),
    CHECK ((redeemed_tournament_id IS NULL) = (redeemed_at IS NULL)
       AND (redeemed_tournament_id IS NULL) = (ledger_journal_id IS NULL)
       AND (redeemed_tournament_id IS NULL) = (redeemed_reference IS NULL))
);

CREATE UNIQUE INDEX trivia_second_chance_awards_one_per_entry
    ON public.trivia_second_chance_awards (user_id, redeemed_tournament_id)
 WHERE redeemed_tournament_id IS NOT NULL;

CREATE INDEX trivia_second_chance_awards_open
    ON public.trivia_second_chance_awards (user_id, decided_at)
 WHERE redeemed_tournament_id IS NULL;

COMMENT ON TABLE public.trivia_second_chance_awards IS
    'Smart-gated Second Chance (Best Early Exit): one treasury-funded future Nightly entry per settled public event with >= 1 non-horse Round 1 entrant.';

ALTER TABLE public.trivia_second_chance_awards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.trivia_second_chance_awards FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
    IF to_regclass('public.trivia_second_chance_awards') IS NULL THEN
        RAISE EXCEPTION 'post-apply assertion failed: public.trivia_second_chance_awards missing';
    END IF;
    IF has_table_privilege('service_role', 'public.trivia_second_chance_awards', 'SELECT')
       OR has_table_privilege('anon', 'public.trivia_second_chance_awards', 'SELECT')
       OR has_table_privilege('authenticated', 'public.trivia_second_chance_awards', 'SELECT') THEN
        RAISE EXCEPTION 'post-apply assertion failed: trivia_second_chance_awards privileges leaked';
    END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (run as a new forward migration after dropping Second Chance functions)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- DROP TABLE public.trivia_second_chance_awards;
-- COMMIT;
