-- Wave 5 Supabase CPU, Generic-Plan Sargability & HOT-Update Optimization (2026-12-22)
-- IRREVERSIBLE: no
--
-- Root-cause optimizations installed zero-downtime without reducing any feature,
-- speed, reliability, or financial/monitoring safeguard:
--   1. public.profiles sargable username, email, and is_horse indexes:
--      - `public.profiles` (9,014 rows, 2,647 pages) accumulated 3,051,330 sequential
--        scans (26.08B rows scanned) because:
--          a) 20260508 dropped `idx_profiles_username` leaving only expression indexes
--             on `lower(username)`, which PostgreSQL cannot match against PostgREST
--             parameterized `WHERE username = $1`;
--          b) `public.profiles` had zero index on `email` or `lower(email)`;
--          c) `public.profiles` had zero index on `is_horse` or `(id::text) INCLUDE (is_horse)`
--             for `fn_ca_horse_exposure_watch`, `fn_ca_horse_exposure_hands`, and
--             parameterized `WHERE is_horse = $1` reads.
--   2. public.poker_news generic-plan sargable composite indexes:
--      - `public.poker_news` (5,034 rows, 616 pages) accumulated 169,860 sequential
--        scans (844.9M rows scanned) because existing partial indexes `WHERE is_published`
--        cannot be proven by PostgreSQL generic prepared plans when PostgREST binds
--        `WHERE is_published = $1`, and `source_name` lacked composite indexes with
--        `(is_published, published_at DESC)` and `(scraped_at DESC)`.
--   3. public.accounting_conversations full covering index:
--      - `SELECT conversation_id, scope_id, recipient_id, sender_id, issuer_type,
--         issuer_id, last_discussion_at FROM accounting_conversations WHERE
--         conversation_id = ANY($1)` executed 604,191 times while existing
--        `idx_accounting_conversations_conv_parties_cover` only included
--        `(sender_id, recipient_id)`, forcing heap fetches on every call.
--   4. smarter_private.free_buy_ticket_redemptions tournament-leading partial index:
--      - `smarter_private.free_buy_ticket_redemptions` (108,346 rows, 1,318 pages)
--        accumulated 8,899 sequential scans (696.5M rows scanned) because
--        `free_buy_ticket_one_live_per_event` leads with `user_id` while tournament
--        completion queries `WHERE tournament_id = NEW.id AND returned_at IS NULL`.
--   5. Metadata-only `fillfactor = 80` on low-HOT high-index-fanout tables:
--      - `public.ca_promo_play_through_grants` (710,904 updates at 0.5% HOT, 5 indexes)
--      - `public.ca_promo_principal_custody` (62,308 updates at 0.0% HOT, 2 indexes)
--      - `public.club_members` (184,691 updates at 0.8% HOT, 9 indexes)
--      - `public.trivia_questions` (138,989 updates at 20.2% HOT, 10 indexes)
--      - `public.training_question_cache` (60,041 updates at 16.0% HOT, 10 indexes;
--        merges with existing `autovacuum_freeze_max_age=153000000`).
--
-- @nullable: profiles.username
-- @nullable: profiles.email
-- @live-proof: (SELECT count(*) = 11 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_profiles_username', 'idx_profiles_email', 'idx_profiles_email_lower', 'idx_profiles_is_horse_id', 'idx_profiles_id_text_is_horse', 'idx_poker_news_pub_published_at', 'idx_poker_news_pub_cat_published_at', 'idx_poker_news_pub_views_published_at', 'idx_poker_news_source_pub_published_at', 'idx_poker_news_source_scraped_at', 'idx_accounting_conversations_conv_full_cover')) AND (SELECT count(*) = 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'smarter_private' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname = 'idx_free_buy_redemptions_live_tourn') AND (SELECT count(*) = 5 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('ca_promo_play_through_grants', 'ca_promo_principal_custody', 'club_members', 'trivia_questions', 'training_question_cache') AND c.reloptions @> ARRAY['fillfactor=80']) AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.training_question_cache'::regclass AND c.reloptions @> ARRAY['fillfactor=80', 'autovacuum_freeze_max_age=153000000'])

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_username
  ON public.profiles (username)
  WHERE username IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_email
  ON public.profiles (email)
  WHERE email IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_email_lower
  ON public.profiles (lower(email))
  WHERE email IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_is_horse_id
  ON public.profiles (is_horse, id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_profiles_id_text_is_horse
  ON public.profiles ((id::text))
  INCLUDE (is_horse);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_pub_published_at
  ON public.poker_news (is_published, published_at DESC NULLS LAST);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_pub_cat_published_at
  ON public.poker_news (is_published, category, published_at DESC NULLS LAST);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_pub_views_published_at
  ON public.poker_news (is_published, views DESC NULLS LAST, published_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_source_pub_published_at
  ON public.poker_news (source_name, is_published, published_at DESC NULLS LAST);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_source_scraped_at
  ON public.poker_news (source_name, scraped_at DESC NULLS LAST);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_conv_full_cover
  ON public.accounting_conversations (conversation_id)
  INCLUDE (scope_id, recipient_id, sender_id, issuer_type, issuer_id, last_discussion_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_free_buy_redemptions_live_tourn
  ON smarter_private.free_buy_ticket_redemptions (tournament_id)
  INCLUDE (registration_id, user_id)
  WHERE returned_at IS NULL;

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_wave5_indexes$
DECLARE
  v_public_valid integer;
  v_private_valid integer;
BEGIN
  SELECT count(*) INTO v_public_valid
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND i.indisvalid
    AND i.indisready
    AND i.indislive
    AND c.relname IN (
      'idx_profiles_username',
      'idx_profiles_email',
      'idx_profiles_email_lower',
      'idx_profiles_is_horse_id',
      'idx_profiles_id_text_is_horse',
      'idx_poker_news_pub_published_at',
      'idx_poker_news_pub_cat_published_at',
      'idx_poker_news_pub_views_published_at',
      'idx_poker_news_source_pub_published_at',
      'idx_poker_news_source_scraped_at',
      'idx_accounting_conversations_conv_full_cover'
    );
  IF v_public_valid <> 11 THEN
    RAISE EXCEPTION 'WAVE5_PUBLIC_INDEX_POSTCONDITION: expected 11 valid public indexes, found %', v_public_valid
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO v_private_valid
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'smarter_private'
    AND i.indisvalid
    AND i.indisready
    AND i.indislive
    AND c.relname = 'idx_free_buy_redemptions_live_tourn';
  IF v_private_valid <> 1 THEN
    RAISE EXCEPTION 'WAVE5_PRIVATE_INDEX_POSTCONDITION: expected 1 valid smarter_private index, found %', v_private_valid
      USING ERRCODE = '55000';
  END IF;
END;
$verify_wave5_indexes$;

ALTER TABLE public.ca_promo_play_through_grants SET (fillfactor = 80);
ALTER TABLE public.ca_promo_principal_custody SET (fillfactor = 80);
ALTER TABLE public.club_members SET (fillfactor = 80);
ALTER TABLE public.trivia_questions SET (fillfactor = 80);
ALTER TABLE public.training_question_cache SET (fillfactor = 80);

COMMIT;
