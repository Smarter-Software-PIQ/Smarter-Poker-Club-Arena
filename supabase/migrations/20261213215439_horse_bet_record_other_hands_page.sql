-- 20261213215439_horse_bet_record_other_hands_page.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Horse option omahaBettorRecordCoversRaisesAndEveryHand (default OFF; PLO lead-20 worker plo-horsebettor 2026-12-13;
-- docs/horse-option-authority.d/omahaBettorRecordCoversRaisesAndEveryHand.md). The per-bettor bet record of the decision
-- workers is memory only and is rebuilt at every engine boot from the hands of the last 72 hours that a person was dealt
-- into. With the option on, a worker also loads, one game at a time, the PLO4 / PLO5 cash hands of that same window the
-- boot read does not load, so a bettor's record is the record of every hand he played in the window.
--
-- 1. fn_horse_bet_record_other_hands_page(p_game, p_from, p_through, p_before_at, p_before_id, p_limit): one keyset
--    page, NEWEST first, of ONE game's cash one-board hands created in (p_from, p_through] that reached the turn and
--    that the boot read does not load. Public fields only: the action log in a compact form, the board, the showdown
--    list and the holdings revealed at that showdown. Read-only (STABLE), service_role only, at most 1,000 rows a call.
--    Measured 2026-12-13 on production (read-only): 1,700 bytes a row on average; the largest 72-hour window of the
--    last nine days holds about 7,800 PLO4 and 2,500 PLO5 such hands.
-- 2. idx_hand_history_other_plo45_cash_turn_created: the partial index that page reads. Without it one page walks
--    idx_hand_history_created over every hand of every game (measured: 23,900 rows visited and 3.4 s for 1,000 PLO4
--    rows). The index holds only the rows the function can return (about 2,000 a day). It is built CONCURRENTLY, before
--    the transaction, exactly as idx_hand_history_human_plo45_cash_created was (20261127172908): no writer waits.
--
-- No table changes, no money, no player-facing behaviour. Nothing calls the function while the option is off.
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).
--
-- @live-proof: (SELECT bool_and(i.indisvalid AND i.indisready) AND count(*) = 1 FROM pg_index i WHERE i.indexrelid = to_regclass('public.idx_hand_history_other_plo45_cash_turn_created'))
-- @live-proof: (SELECT has_function_privilege('service_role', 'public.fn_horse_bet_record_other_hands_page(text, timestamp with time zone, timestamp with time zone, timestamp with time zone, uuid, integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_horse_bet_record_other_hands_page(text, timestamp with time zone, timestamp with time zone, timestamp with time zone, uuid, integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_horse_bet_record_other_hands_page(text, timestamp with time zone, timestamp with time zone, timestamp with time zone, uuid, integer)', 'EXECUTE'))
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hand_history_other_plo45_cash_turn_created
 ON public.hand_history USING btree (game_variant, created_at DESC, id DESC)
 WHERE ((NOT has_human) AND (game_variant = ANY (ARRAY['plo4'::text, 'plo5'::text])) AND (tournament_id IS NULL) AND (bomb_pot IS NULL) AND (community_cards2 IS NULL) AND (cardinality(community_cards) >= 4));

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_horse_bet_record_other_hands_page(
  p_game text, p_from timestamptz, p_through timestamptz, p_before_at timestamptz, p_before_id uuid, p_limit integer)
RETURNS TABLE (id uuid, created_at timestamptz, table_id uuid, hand_number integer, public_memory_domain jsonb,
               community_cards text[], showdown jsonb, hole_cards jsonb, seats jsonb, actions jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT h.id, h.created_at, h.table_id, h.hand_number, h.public_memory_domain, h.community_cards,
    (SELECT jsonb_agg(jsonb_build_object('user_id', s->>'user_id', 'mucked', coalesce((s->>'mucked')::boolean, false)))
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END) s
      WHERE s->>'user_id' IS NOT NULL) AS showdown,
    h.hole_cards,
    (SELECT jsonb_object_agg(p->>'seat', p->>'userId')
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.players) = 'array' THEN h.players ELSE '[]'::jsonb END) p
      WHERE p->>'seat' IS NOT NULL AND p->>'userId' IS NOT NULL) AS seats,
    (SELECT jsonb_agg(jsonb_build_array(a->'seat', a->>'action', a->'amount', a->>'stage', a->>'origin',
                                        a->'publicNode'->'pot', a->'publicNode'->'toCall') ORDER BY o)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.actions) = 'array' THEN h.actions ELSE '[]'::jsonb END)
            WITH ORDINALITY t(a, o)) AS actions
  FROM public.hand_history h
  WHERE NOT h.has_human
    AND h.game_variant = p_game
    AND h.game_variant = ANY (ARRAY['plo4'::text, 'plo5'::text])
    AND h.tournament_id IS NULL
    AND h.bomb_pot IS NULL
    AND h.community_cards2 IS NULL
    AND cardinality(h.community_cards) >= 4
    AND h.created_at > p_from
    AND h.created_at <= p_through
    AND (p_before_at IS NULL OR (h.created_at, h.id) < (p_before_at, p_before_id))
  ORDER BY h.created_at DESC, h.id DESC
  LIMIT least(greatest(coalesce(p_limit, 0), 0), 1000);
$$;

REVOKE ALL ON FUNCTION public.fn_horse_bet_record_other_hands_page(text, timestamptz, timestamptz, timestamptz, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_bet_record_other_hands_page(text, timestamptz, timestamptz, timestamptz, uuid, integer)
  TO service_role;

-- @probe-for: public.fn_horse_bet_record_other_hands_page
DO $probe$
BEGIN
  PERFORM * FROM public.fn_horse_bet_record_other_hands_page(
    'plo4', clock_timestamp() + interval '100 years', clock_timestamp() + interval '100 years' + interval '1 hour', NULL, NULL, 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
