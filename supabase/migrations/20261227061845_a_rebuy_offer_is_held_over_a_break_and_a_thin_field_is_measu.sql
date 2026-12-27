-- A REBUY OFFER IS HELD OVER A BREAK, AND A THIN FIELD IS MEASURED (2026-12-27).
--
-- Owner, 2026-12-27 00:03 Chicago: Horses must rebuy in the PLO tournaments; it
-- must never happen again that re-entry is over with the players left already in
-- the money or close to it.
--
-- What was true, read from December 15-27:
--   1. A bust in the two minutes before an engine break got its 30-second offer
--      while the engine was already frozen. All 754 Horse offers made in minutes
--      :58 and :59 went unanswered and every one was eliminated, some at :00 with
--      the platform closed. The thaw moved tournament_players.rebuy_prompt_until
--      but the doors read tournament_knockout_candidates.rebuy_prompt_until, which
--      nothing moved, so a person lost the offer the same way.
--   2. A purchase that reached the door a second after its 30 seconds was refused
--      while the bust was unrecorded, yet accepted once it had been recorded.
--   3. Nothing told the engine how many places the field would pay, so a Horse
--      answered the same 70 percent draw with 200 players left or with 20.
--
-- What changes:
--   * fn_ca_rebuy_offer_held_until: an offer still open when a break was announced
--     is held until the break is over. Both knockout doors and the engine's
--     decision read ask it, for every player alike;
--   * when the break row is cleared, each held offer is given its own length again
--     from the moment play resumes, on both rows, in that same transaction;
--   * a decline made during a break closes the offer;
--   * an unrecorded bust may be answered for as long as the event sells rebuys;
--   * fn_ca_rebuy_field_depth: players left, entries, and places those entries pay.
-- Bodies are replaced by exact text, once each, or nothing is installed.
--
-- @live-proof: SELECT to_regprocedure('public.fn_ca_rebuy_offer_held_until(timestamptz)') IS NOT NULL AND to_regprocedure('public.fn_ca_rebuy_field_depth(uuid)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_return_held_rebuy_offers' AND tgrelid = 'public.engine_maintenance_break'::regclass) AND (SELECT count(*) = 4 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_eliminate_tournament_player_atomic', 'fn_claim_tournament_bounty_elimination', 'fn_open_tournament_rebuy_decisions', 'fn_decline_tournament_rebuy') AND prosrc LIKE '%fn_ca_rebuy_offer_held_until%')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_rebuy_offer_held_until(p_prompt_until timestamptz)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The offer was open when the break was announced, so its clock is stopped.
  SELECT GREATEST(COALESCE(b.break_ends_at, b.announced_at + interval '7 minutes'),
                  b.announced_at + interval '7 minutes',
                  clock_timestamp()) + interval '30 seconds'
    FROM public.engine_maintenance_break b
   WHERE b.enforce_freeze
     AND b.announced_at <= clock_timestamp()
     AND p_prompt_until > b.announced_at
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_rebuy_offer_held_until(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_rebuy_offer_held_until(timestamptz) TO service_role;
COMMENT ON FUNCTION public.fn_ca_rebuy_offer_held_until(timestamptz) IS
  'When the rebuy offer with this deadline is answerable again, or NULL when no break holds it (20261227061845).';

CREATE OR REPLACE FUNCTION public.fn_ca_rebuy_field_depth(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
           'players_left', f.players_left,
           'entries', f.entries,
           'paid_places', GREATEST(1, floor(f.entries
             * public.fn_ca_effective_payout_depth(t.payout_depth_percent, t.payout_percent) / 100.0)::integer))
    FROM public.tournaments t
   CROSS JOIN LATERAL (
     SELECT count(*) FILTER (WHERE tp.status = 'registered'
                                OR (tp.status = 'playing' AND COALESCE(tp.chips, 0) > 0))::integer AS players_left,
            (count(*) + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0))::integer AS entries
       FROM public.tournament_players tp
      WHERE tp.tournament_id = t.id) f
   WHERE t.id = p_tournament_id;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_rebuy_field_depth(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_rebuy_field_depth(uuid) TO service_role;
COMMENT ON FUNCTION public.fn_ca_rebuy_field_depth(uuid) IS
  'Players still in with chips, entries (players plus rebuys) and the places those entries pay (20261227061845).';

CREATE OR REPLACE FUNCTION public.fn_ca_return_held_rebuy_offers()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_resume timestamptz;
BEGIN
  -- The thaw may clear the row a little before play resumes; the release
  -- boundary is when purchases open.
  v_resume := GREATEST(clock_timestamp(), public.fn_active_maintenance_release_boundary());
  WITH held AS MATERIALIZED (
    SELECT c.id AS candidate_id, tp.id AS player_row,
           v_resume + LEAST(interval '30 seconds', c.rebuy_prompt_until - c.created_at) AS new_until
      FROM public.tournaments t
      JOIN public.tournament_knockout_candidates c
        ON c.tournament_id = t.id AND c.state = 'pending'
      JOIN public.tournament_players tp
        ON tp.tournament_id = c.tournament_id AND tp.user_id = c.eliminated_user_id
     WHERE t.status = 'RUNNING'
       AND c.rebuy_prompt_until > OLD.announced_at
       AND c.rebuy_prompt_until > c.created_at
       AND c.created_at <= clock_timestamp()
       AND tp.status = 'playing'
       AND NOT EXISTS (SELECT 1 FROM public.clubs k
                        WHERE k.id = t.club_id AND k.lifecycle_status = 'retired')
     ORDER BY c.id
       FOR UPDATE OF c, tp SKIP LOCKED
  ), candidates AS (
    UPDATE public.tournament_knockout_candidates c
       SET rebuy_prompt_until = h.new_until
      FROM held h WHERE c.id = h.candidate_id
  )
  UPDATE public.tournament_players tp
     SET rebuy_prompt_until = h.new_until
    FROM held h WHERE tp.id = h.player_row;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Reopening the platform is never held for this: every table waits on the row
  -- this trigger follows. The offers then keep their original deadline.
  RAISE WARNING 'held rebuy offers were not returned: % (%)', SQLERRM, SQLSTATE;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_return_held_rebuy_offers() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER zz_return_held_rebuy_offers
  AFTER DELETE ON public.engine_maintenance_break
  FOR EACH ROW WHEN (OLD.enforce_freeze)
  EXECUTE FUNCTION public.fn_ca_return_held_rebuy_offers();

DO $bodies$
DECLARE
  c record;
  v_oid oid;
  v_def text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('public.fn_eliminate_tournament_player_atomic(uuid,uuid,integer,numeric,numeric)', '006b86cad90069d0144493d2b7fe4b82',
     ARRAY[$n$AND v_candidate.rebuy_prompt_until>clock_timestamp() THEN$n$],
     ARRAY[$n$AND (v_candidate.rebuy_prompt_until>clock_timestamp()
          OR public.fn_ca_rebuy_offer_held_until(v_candidate.rebuy_prompt_until) IS NOT NULL) THEN$n$]),
    ('public.fn_claim_tournament_bounty_elimination(uuid,uuid,integer,numeric,uuid,uuid,bigint,timestamptz,uuid,jsonb,numeric,boolean)', 'fd0e8660c2baf181466a42be0d5255b8',
     ARRAY[$n$AND v_candidate.rebuy_prompt_until>clock_timestamp() THEN$n$],
     ARRAY[$n$AND (v_candidate.rebuy_prompt_until>clock_timestamp()
          OR public.fn_ca_rebuy_offer_held_until(v_candidate.rebuy_prompt_until) IS NOT NULL) THEN$n$]),
    ('public.fn_open_tournament_rebuy_decisions(uuid,uuid[])', 'ee8466550a7237fff77b32f8cadfffd1',
     ARRAY[$n$  SELECT o.user_id,o.rebuy_prompt_until,
         o.rebuy_prompt_until IS NOT NULL AND o.rebuy_prompt_until>v_now
    FROM opened o$n$],
     ARRAY[$n$  SELECT o.user_id,
         GREATEST(o.rebuy_prompt_until,
                  public.fn_ca_rebuy_offer_held_until(o.rebuy_prompt_until)),
         o.rebuy_prompt_until IS NOT NULL
           AND (o.rebuy_prompt_until>v_now
                OR public.fn_ca_rebuy_offer_held_until(o.rebuy_prompt_until) IS NOT NULL)
    FROM opened o$n$]),
    ('public.fn_decline_tournament_rebuy(uuid,uuid)', 'c2c716ea98a349c51805c2e8fb67ccaa',
     ARRAY[$n$  v_candidates uuid[];
BEGIN$n$,
           $n$     SET rebuy_prompt_until=clock_timestamp()
   WHERE tp.tournament_id=p_tournament_id$n$,
           $n$     AND tp.rebuy_prompt_until>clock_timestamp();$n$,
           $n$       SET rebuy_prompt_until=clock_timestamp()
     WHERE c.id=v_candidates[1];$n$],
     ARRAY[$n$  v_candidates uuid[];
  -- A break holds every offer open past its announcement, so a no said during
  -- one is dated at the announcement.
  v_closed_at timestamptz := COALESCE(
    (SELECT LEAST(b.announced_at,clock_timestamp())
       FROM public.engine_maintenance_break b WHERE b.enforce_freeze LIMIT 1),
    clock_timestamp());
BEGIN$n$,
           $n$     SET rebuy_prompt_until=v_closed_at
   WHERE tp.tournament_id=p_tournament_id$n$,
           $n$     AND (tp.rebuy_prompt_until>clock_timestamp()
          OR public.fn_ca_rebuy_offer_held_until(tp.rebuy_prompt_until) IS NOT NULL);$n$,
           $n$       SET rebuy_prompt_until=v_closed_at
     WHERE c.id=v_candidates[1];$n$]),
    ('public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)', 'e773067be90c9c9c928088ae076a0790',
     ARRAY[$n$       AND (v_candidate.rebuy_prompt_until IS NULL
            OR v_candidate.rebuy_prompt_until<=clock_timestamp()) THEN$n$],
     ARRAY[$n$       -- 20261227061845: an unrecorded bust is still this player's to
       -- answer; the event's own rebuy window above is the limit.
       AND v_candidate.rebuy_prompt_until IS NULL THEN$n$]),
    ('public.fn_ca_settle_bounty_rebuy_generation_v1(uuid,uuid,uuid)', '03f0c2033a1e66528a5a68c82e035fc2',
     ARRAY[$n$       OR v_candidate.rebuy_prompt_until IS NULL
       OR v_candidate.rebuy_prompt_until<=clock_timestamp() THEN$n$],
     ARRAY[$n$       OR v_candidate.rebuy_prompt_until IS NULL THEN$n$])
  ) x(signature, preimage, old_text, new_text) LOOP
    v_oid := c.signature::regprocedure;
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM c.preimage THEN
      RAISE EXCEPTION '% changed since this was written; re-read it first', c.signature;
    END IF;
    v_def := pg_get_functiondef(v_oid);
    FOR i IN 1..array_length(c.old_text, 1) LOOP
      IF (length(v_def) - length(replace(v_def, c.old_text[i], ''))) <> length(c.old_text[i]) THEN
        RAISE EXCEPTION '% does not hold expected text % exactly once', c.signature, i;
      END IF;
      v_def := replace(v_def, c.old_text[i], c.new_text[i]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END $bodies$;

-- Run every new body, reading only.
-- @probe-for: public.fn_ca_rebuy_field_depth
DO $probe$
DECLARE
  v_id uuid;
  v_depth jsonb;
  v_none uuid := gen_random_uuid();
BEGIN
  SELECT t.id INTO v_id FROM public.tournaments t
   WHERE t.status = 'RUNNING' AND t.is_rebuy LIMIT 1;
  IF v_id IS NOT NULL THEN
    v_depth := public.fn_ca_rebuy_field_depth(v_id);
    IF (v_depth ->> 'entries')::integer < (v_depth ->> 'players_left')::integer
       OR (v_depth ->> 'paid_places')::integer < 1 THEN
      RAISE EXCEPTION 'the field depth of % is wrong: %', v_id, v_depth;
    END IF;
  END IF;
  IF public.fn_ca_rebuy_field_depth(v_none) IS NOT NULL THEN
    RAISE EXCEPTION 'an unknown event has a field depth';
  END IF;
  IF public.fn_ca_rebuy_offer_held_until(timestamptz '2020-01-01') IS NOT NULL THEN
    RAISE EXCEPTION 'an offer that lapsed years ago is held';
  END IF;
  IF public.fn_eliminate_tournament_player_atomic(v_none, v_none, 2, 0, 0) ->> 'reason'
     IS DISTINCT FROM 'tournament_not_found' THEN
    RAISE EXCEPTION 'the knockout door no longer answers for an unknown event';
  END IF;
  IF (public.fn_decline_tournament_rebuy(v_none, v_none) ->> 'declined')::boolean THEN
    RAISE EXCEPTION 'a decline closed an offer that does not exist';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
