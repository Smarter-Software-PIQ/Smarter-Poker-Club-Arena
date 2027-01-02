-- An owner reads what his borrowed Horses did, and is told once when they stop (owner order, Dan, 2027-01-02).
--
-- WHAT WAS MISSING. The owner's panel shows this moment only: nobody could see what Horses had cost or won a club last week,
-- or what rake their hands had brought. And when his limit or his bank stopped them, the only sign was a line on a panel
-- he had to go and open, while his players sat alone.
-- 1. fn_club_horse_record, for the owner and co-owners: each day and each of the last eight accounting weeks. It is read from
--    the lending record, which every chip passes through, so it adds up to the ledger to the chip. A visit counts on the day
--    the Horse went home; visits still open are named apart and are in no total. Rake is beside the result and never in it.
--    It asks who was BORROWED, never who is a Horse.
-- 2. ONE NOTICE A SPELL, to the owner, in the bell, when nobody can sit down because of his limit or his bank and no Horse is
--    left playing; and when Horses were stopped by somebody other than the people who run the club. The spell ends when a
--    Horse sits down or he changes the setting. Within a day of the last notice there is no second one unless he changed the
--    setting in between. A notice that cannot be written is said and never stops a Horse, a chair or a switch.
--    Never to the certificate's own accounts.
-- It hangs on the club's own setting row, where the floor already writes what it is waiting for. No job, no clock.
-- @club-horses-db
-- @notification-audience: system=person
-- @standalone-clubs: borrowed Horses exist only in a club outside a union.
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horse_setting_tells_owner()'::regprocedure)) = 'c22ff87fb830ab9673cfb034a233becb'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horse_record(uuid,integer)'::regprocedure)) = '43d400fb6673bcff28438509ffdfd4c5'
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'smarter_private.club_horse_settings'::regclass AND t.tgname = 'club_horse_setting_tells_owner' AND t.tgenabled <> 'D')
-- @live-proof: has_function_privilege('authenticated','public.fn_club_horse_record(uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_club_horse_record(uuid,integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE smarter_private.club_horse_settings ADD COLUMN told_for text, ADD COLUMN told_at timestamptz;

CREATE FUNCTION smarter_private.club_horse_setting_tells_owner()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_why text;
  v_name text;
  v_owner uuid;
  v_bank numeric;
  v_risk numeric;
  v_title text;
  v_words text;
  v_link text := '/hub/club-arena/clubs/' || NEW.club_id::text || '/settings';
  c_chips constant text := 'FM999,999,999,990.00';
BEGIN
  -- He changed it himself, so whatever comes next is news to him.
  IF NEW.enabled AND (NOT OLD.enabled OR (NEW.max_horses, NEW.max_chips) IS DISTINCT FROM (OLD.max_horses, OLD.max_chips)) THEN
    NEW.told_for := NULL;
    NEW.told_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.enabled AND NOT NEW.enabled THEN
    v_why := CASE WHEN NEW.stopped_reason IN ('platform', 'owner_changed', 'staff_changed') THEN NEW.stopped_reason END;
  ELSIF NEW.enabled AND NEW.waiting_for IN ('limit', 'bank') THEN
    v_why := NEW.waiting_for;
    -- With Horses still playing, the limit is only doing what he asked of it.
    IF v_why IS NOT DISTINCT FROM NEW.told_for OR NEW.told_at > clock_timestamp() - interval '1 day'
       OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = NEW.club_id AND v.status = 'open') THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.enabled AND NEW.waiting_for IS NULL AND OLD.waiting_for IS NOT NULL THEN
    NEW.told_for := NULL; -- one sat down: this spell is over
  END IF;
  IF v_why IS NULL THEN RETURN NEW; END IF;

  BEGIN
    SELECT c.owner_id, left(c.name, 60), coalesce(c.chip_treasury, 0) INTO v_owner, v_name, v_bank FROM public.clubs c WHERE c.id = NEW.club_id;
    IF v_owner IS NULL OR public.fn_ca_reserved_certification_identity(v_owner) THEN RETURN NEW; END IF;
    SELECT f.at_risk INTO v_risk FROM smarter_private.club_horse_figures(NEW.club_id) f;
    SELECT t.title, t.words INTO v_title, v_words FROM (VALUES
      ('limit', 'Your Horses Reached Your Limit', 'No Horse Can Sit Down Now. Chips At Risk Are ' || regexp_replace(to_char(v_risk, c_chips), '\.00$', '')
        || ' Of Your ' || regexp_replace(to_char(NEW.max_chips, c_chips), '\.00$', '') || '. You Can Change The Limit In Club Settings.'),
      ('bank', 'The Club Bank Is Too Low For Horses', 'No Horse Can Sit Down Now. The Club Bank Has ' || regexp_replace(to_char(v_bank, c_chips), '\.00$', '')
        || ' Chips, Less Than The Next Horse Needs. Add Chips Or Open A Smaller Game.'),
      ('platform', 'Horses Are Off For Now', 'Smarter.Poker Turned Horses Off In Every Club. Any Still Playing Finish Their Hand And Bring Their Chips Back To Your Bank. When Horses Are Open Again, Turn Them On In Club Settings.'),
      ('owner_changed', 'Horses Are Off In Your Club', 'They Stopped Because The Club Has A New Owner. Turn Them On In Club Settings If You Want Them.'),
      ('staff_changed', 'Horses Are Off In Your Club', 'They Stopped Because The Person Who Turned Them On No Longer Runs The Club. Turn Them On In Club Settings If You Want Them.')
    ) t(why, title, words) WHERE t.why = v_why;
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (v_owner, 'system', v_title, v_name || ': ' || v_words, v_link, v_link,
      jsonb_build_object('kind', 'club_horses_stopped', 'why', v_why, 'club_id', NEW.club_id));
    NEW.told_for := v_why;
    NEW.told_at := clock_timestamp();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'the owner of club % was not told his Horses stopped (%): % %', NEW.club_id, v_why, SQLSTATE, SQLERRM;
  END;
  RETURN NEW;
END
$function$;
CREATE TRIGGER club_horse_setting_tells_owner BEFORE UPDATE OF enabled, waiting_for, max_horses, max_chips
  ON smarter_private.club_horse_settings FOR EACH ROW EXECUTE FUNCTION smarter_private.club_horse_setting_tells_owner();

-- THE RECORD. Days and weeks are the accounting ones: Pacific, a week starting on Monday, so they line up with the club's
-- weekly statement. p_days is rounded up to whole weeks and never passes eight.
CREATE FUNCTION public.fn_club_horse_record(p_club_id uuid, p_days integer DEFAULT 56)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_zone constant text := 'America/Los_Angeles';
  v_today date := (now() AT TIME ZONE c_zone)::date;
  v_weeks integer := least(8, greatest(1, ceil(coalesce(p_days, 56) / 7.0)::integer));
  v_from date := date_trunc('week', v_today)::date - 7 * (v_weeks - 1);
  v_start timestamptz := v_from::timestamp AT TIME ZONE c_zone;
  v_answer jsonb;
BEGIN
  IF auth.uid() IS NULL OR coalesce(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Owner Or A Co-Owner Can See This');
  END IF;
  WITH gone AS (
    SELECT (v.closed_at AT TIME ZONE c_zone)::date AS day, 1 AS visits, v.lent, v.returned + v.late_returned AS returned, 0::numeric AS rake
      FROM smarter_private.club_horse_visits v
     WHERE v.club_id = p_club_id AND v.status = 'closed' AND v.closed_at >= v_start
  ), dealt AS (
    -- The hands a borrowed Horse was dealt into during its visit, each once. A hand settles a moment after it is dealt.
    SELECT DISTINCT s.rake_record_id FROM smarter_private.club_horse_visits v
      JOIN public.accounting_cash_rake_sources s ON s.club_id = v.club_id AND s.player_id = v.horse_id
       AND s.earned_at >= greatest(v.opened_at, v_start) AND s.earned_at <= coalesce(v.closed_at, now()) + interval '5 minutes'
     WHERE v.club_id = p_club_id AND (v.status = 'open' OR v.closed_at >= v_start)
  ), raked AS (
    SELECT (s.earned_at AT TIME ZONE c_zone)::date AS day, 0 AS visits, 0::numeric AS lent, 0::numeric AS returned, s.rake_credit AS rake
      FROM dealt d JOIN public.accounting_cash_rake_sources s ON s.rake_record_id = d.rake_record_id AND s.club_id = p_club_id
  ), facts AS (
    SELECT * FROM gone UNION ALL SELECT * FROM raked
  ), days AS (
    SELECT f.day, sum(f.visits) AS visits, sum(f.lent) AS lent, sum(f.returned) AS returned, sum(f.rake) AS rake FROM facts f GROUP BY f.day
  ), weeks AS (
    SELECT w.start, coalesce(sum(d.visits), 0) AS visits, coalesce(sum(d.lent), 0) AS lent, coalesce(sum(d.returned), 0) AS returned,
           coalesce(sum(d.rake), 0) AS rake
      FROM (SELECT v_from + 7 * g AS start FROM generate_series(0, v_weeks - 1) g) w
      LEFT JOIN days d ON d.day >= w.start AND d.day < w.start + 7
     GROUP BY w.start
  )
  SELECT jsonb_build_object(
    'success', true, 'club_id', p_club_id, 'timezone', c_zone, 'from', v_from, 'to', v_today,
    'totals', (SELECT jsonb_build_object('visits', sum(w.visits), 'lent', sum(w.lent), 'returned', sum(w.returned),
                 'result', sum(w.returned - w.lent), 'rake', sum(w.rake)) FROM weeks w),
    'still_out', (SELECT jsonb_build_object('visits', count(*), 'lent', coalesce(sum(v.lent), 0))
                    FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club_id AND v.status = 'open'),
    'days', coalesce((SELECT jsonb_agg(jsonb_build_object('day', d.day, 'visits', d.visits, 'lent', d.lent, 'returned', d.returned,
                 'result', d.returned - d.lent, 'rake', d.rake) ORDER BY d.day DESC) FROM days d), '[]'::jsonb),
    'weeks', (SELECT jsonb_agg(jsonb_build_object('week_start', w.start, 'week_end', w.start + 6, 'visits', w.visits, 'lent', w.lent,
                 'returned', w.returned, 'result', w.returned - w.lent, 'rake', w.rake) ORDER BY w.start DESC) FROM weeks w))
    INTO v_answer;
  RETURN v_answer;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_horse_setting_tells_owner() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horse_record(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horse_record(uuid, integer) TO authenticated, service_role;

-- Each runs once before this commits, for a club that does not exist, and is undone. Whole spells and a whole record, with
-- chips, run on real bodies in tests/unit/anOwnerReadsHisHorseRecord.pg.test.ts.
-- @probe-for: smarter_private.club_horse_setting_tells_owner
DO $probe$
DECLARE c uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  UPDATE smarter_private.club_horse_settings SET waiting_for = 'limit', waiting_at = now() WHERE club_id = c;
  UPDATE smarter_private.club_horse_settings SET enabled = false, stopped_reason = 'platform' WHERE club_id = c;
  IF EXISTS (SELECT 1 FROM public.notifications n WHERE n.type = 'system' AND n.created_at >= now() AND n.data ->> 'club_id' = c::text) THEN
    RAISE EXCEPTION 'somebody was told about a club that does not exist'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_horse_record
DO $probe$
DECLARE v_answer jsonb; v_club uuid; v_owner uuid;
BEGIN
  IF public.fn_club_horse_record(gen_random_uuid()) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger read a record'; END IF;
  -- Read as its owner, where a club has a setting: nothing is written.
  SELECT s.club_id, c.owner_id INTO v_club, v_owner FROM smarter_private.club_horse_settings s JOIN public.clubs c ON c.id = s.club_id LIMIT 1;
  IF v_club IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    v_answer := public.fn_club_horse_record(v_club);
    IF jsonb_array_length(v_answer -> 'weeks') IS DISTINCT FROM 8 THEN RAISE EXCEPTION 'the record has no eight weeks: %', v_answer; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
