-- A player who wins far more from a club's borrowed Horses than play explains is shown to that club's owner (owner order,
-- Dan, 2027-01-02).
--
-- WHAT WAS MISSING. The chips borrowed Horses lose are one club owner's own. The platform's scans look at pairs, and since
-- 20261222 they rightly skip every pair with a Horse in it: beating a Horse is poker. So nothing would ever have shown an
-- owner that one player, alone or with a friend at the table, was taking his bank's chips steadily.
-- WHAT THIS DOES. The daily scan (fn_ca_collusion_scan, which already runs once a day) also looks at each club that borrowed
-- Horses in the last seven days. It adds up, hand by hand, what each player won from them, and asks whether that is more than
-- a strong winner (20 big blinds per 100 hands) plus three times his own swings. If so the owner sees one flag for a person to
-- look at, severity low, on the Anti-Cheat Dashboard he already has, and staff see it in their queue.
-- THE LINE, MEASURED. The same sum over every cash player on the platform, 2,227 player-days from December 29 to January 1
-- with 30 hands or more: the highest anybody reached was 2.32. 117 of those days were wins of 500 big blinds or more. So an
-- ordinary winner, a big one included, is not flagged. It also asks for 50 hands and 300 big blinds.
-- NOTHING FOLLOWS FROM A FLAG. Type 'manual' holds no prize, no VIP reward and no chip (the holds read multi_account,
-- collusion and chip dumping), so beating a Horse still costs nobody anything. The words say it may be a good run.
-- ONE FLAG AT A TIME. None while one is open, and none for seven days after one was decided, so the same hands are not
-- brought back. The owner himself is not flagged for winning from his own bank, and the certificate's club is left out.
-- It asks who was BORROWED, never who is a Horse.
-- NOBODY DECIDES HIS OWN FLAG. A co-owner or an admin plays in his own club too, and the review door let him dismiss the flag
-- about himself. It now refuses that; the owner, another reviewer or staff decide it.
-- @standalone-clubs: borrowed Horses exist only in a club outside a union. The review rule is the same for every club.
-- @replaces-md5: public.fn_ca_collusion_scan(integer)=fa74caeb2eb4e6c6f35bcd6cdf14ce36
-- @replaces-md5: public.fn_review_anti_cheat_flag(uuid,uuid,text,text)=9e7bf39ed38f1db92a9fefd68a2f6c7c
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_collusion_scan(integer)'::regprocedure)) = '587816364fdc5de30268ed60e4d446aa'
-- @live-proof: md5(pg_get_functiondef('public.fn_review_anti_cheat_flag(uuid,uuid,text,text)'::regprocedure)) = '18f2eebaf5246e418be0e7d55234a965'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horse_unusual_winners(uuid)'::regprocedure)) = 'd2fefe16eab1112495dee0d8c1a33dd4'
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.club_horse_unusual_winners(uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_review_anti_cheat_flag(uuid,uuid,text,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_collusion_scan(integer)'::regprocedure)) IS DISTINCT FROM 'fa74caeb2eb4e6c6f35bcd6cdf14ce36' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_collusion_scan(integer)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_review_anti_cheat_flag(uuid,uuid,text,text)'::regprocedure)) IS DISTINCT FROM '9e7bf39ed38f1db92a9fefd68a2f6c7c' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_review_anti_cheat_flag(uuid,uuid,text,text)';
  END IF;
END
$before$;

-- Every club that borrowed in the last seven days, or the one named. Returns how many players were flagged.
CREATE FUNCTION smarter_private.club_horse_unusual_winners(p_club uuid DEFAULT NULL)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_since timestamptz := now() - interval '7 days';
  v_flagged integer;
BEGIN
  WITH loans AS MATERIALIZED (
    SELECT v.club_id, v.horse_id, greatest(v.opened_at, v_since) AS came, coalesce(v.closed_at, now()) + interval '1 minute' AS went
      FROM smarter_private.club_horse_visits v JOIN public.clubs c ON c.id = v.club_id
     WHERE (p_club IS NULL OR v.club_id = p_club) AND (v.status = 'open' OR v.closed_at > v_since)
       AND NOT public.fn_ca_reserved_certification_identity(c.owner_id)
  ), hands AS MATERIALIZED (
    SELECT DISTINCT l.club_id, f.hand_id, f.big_blind
      FROM loans l JOIN public.ca_hand_facts f ON f.user_id = l.horse_id AND f.club_id = l.club_id AND f.played_at BETWEEN l.came AND l.went
     WHERE f.tournament_id IS NULL AND f.big_blind > 0
  ), won AS (
    -- One row a hand for everybody in it who was not on loan: what the borrowed Horses in that hand lost to him, or won.
    SELECT h.club_id, p.user_id AS player_id, h.big_blind, coalesce((
        SELECT sum(CASE WHEN t.winner_id = p.user_id THEN t.amount ELSE -t.amount END) FROM public.ca_hand_transfers t
         WHERE t.hand_id = h.hand_id AND p.user_id IN (t.winner_id, t.loser_id)
           AND EXISTS (SELECT 1 FROM loans l WHERE l.club_id = h.club_id AND l.horse_id = CASE WHEN t.winner_id = p.user_id THEN t.loser_id ELSE t.winner_id END)
      ), 0) AS chips
      FROM hands h JOIN public.ca_hand_facts p ON p.hand_id = h.hand_id
     WHERE NOT EXISTS (SELECT 1 FROM loans l WHERE l.club_id = h.club_id AND l.horse_id = p.user_id)
  ), players AS (
    SELECT w.club_id, w.player_id, count(*) AS hands, sum(w.chips) AS chips, sum(w.chips / w.big_blind) AS blinds,
           greatest(10, coalesce(stddev_samp(w.chips / w.big_blind), 0)) AS swing
      FROM won w GROUP BY w.club_id, w.player_id
  )
  INSERT INTO public.anti_cheat_flags (player_id, club_id, flag_type, severity, status, flagged_at, reason)
  SELECT p.player_id, p.club_id, 'manual', 'low', 'open', now(),
         format('Won %s Chips From Borrowed Horses Over %s Hands In 7 Days. That Is More Than A Good Run Usually Explains, And It May Still Be One. Look At The Hands Before Deciding Anything.',
           regexp_replace(to_char(p.chips, 'FM999,999,999,990.00'), '\.00$', ''), to_char(p.hands, 'FM999,999,990'))
    FROM players p JOIN public.clubs c ON c.id = p.club_id AND c.owner_id IS DISTINCT FROM p.player_id
   WHERE p.hands >= 50 AND p.blinds >= 300
     AND p.blinds - 0.2 * p.hands >= 3 * p.swing * sqrt(p.hands)
     AND NOT EXISTS (SELECT 1 FROM public.anti_cheat_flags f
                      WHERE f.club_id = p.club_id AND f.player_id = p.player_id AND f.flag_type = 'manual'
                        AND f.reason LIKE 'Won % Chips From Borrowed Horses %'
                        AND (coalesce(f.status, 'open') = 'open' OR f.reviewed_at > v_since));
  GET DIAGNOSTICS v_flagged = ROW_COUNT;
  RETURN v_flagged;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.club_horse_unusual_winners(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- One step added to each, at one place, and the whole result checked.
DO $edit$
DECLARE
  r record;
  v_text text;
  k integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_collusion_scan(integer)', '587816364fdc5de30268ed60e4d446aa',
'  RETURN jsonb_build_object(''ok'', true, ''window_days'', p_days,',
'  -- CLUBS THAT BORROW HORSES (2027-01-02): a player who wins far more from a club''s borrowed Horses than play explains is
  -- shown to that club''s owner. Its trouble never costs the scan above its answer.
  BEGIN
    PERFORM smarter_private.club_horse_unusual_winners();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING ''borrowed Horses were not looked at: % %'', SQLSTATE, SQLERRM;
  END;

  RETURN jsonb_build_object(''ok'', true, ''window_days'', p_days,'),
    ('public.fn_review_anti_cheat_flag(uuid,uuid,text,text)', '18f2eebaf5246e418be0e7d55234a965',
'  UPDATE anti_cheat_flags f
',
'  -- Nobody decides a flag about himself (2027-01-02): a co-owner or an admin plays in his own club too.
  IF EXISTS (SELECT 1 FROM anti_cheat_flags f WHERE f.id = p_flag_id AND f.player_id = auth.uid())
     AND NOT coalesce(fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object(''ok'', false, ''reason'', ''your_own_flag'', ''updated'', 0);
  END IF;

  UPDATE anti_cheat_flags f
')) e(signature, after_md5, old_text, new_text)
  LOOP
    v_text := pg_get_functiondef(r.signature::regprocedure);
    k := (length(v_text) - length(replace(v_text, r.old_text, ''))) / length(r.old_text);
    IF k IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the place to add to was found % times in %', k, r.signature; END IF;
    EXECUTE replace(v_text, r.old_text, r.new_text);
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.after_md5 THEN
      RAISE EXCEPTION 'POSTIMAGE_MISMATCH: %', r.signature;
    END IF;
  END LOOP;
END
$edit$;

-- Each runs once before this commits and is undone: for a club that does not exist, on a window of no days, and for nobody.
-- @probe-for: smarter_private.club_horse_unusual_winners
DO $probe$
BEGIN
  IF smarter_private.club_horse_unusual_winners(gen_random_uuid()) IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a winner in a club that does not exist'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_collusion_scan
DO $probe$
BEGIN
  IF public.fn_ca_collusion_scan(0) ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'the scan did not answer'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_review_anti_cheat_flag
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_review_anti_cheat_flag(gen_random_uuid(), gen_random_uuid(), 'reviewed');
    RAISE EXCEPTION 'nobody decided a flag';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
