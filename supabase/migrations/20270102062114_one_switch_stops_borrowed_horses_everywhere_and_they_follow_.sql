-- The owner stays in charge of borrowed Horses: one switch stops them, they follow who runs the club, and the limit cannot
-- be started again by turning them off and on (owner order, Dan, 2027-01-02).
--
-- WHAT HAPPENED BEFORE, measured on PostgreSQL with Horses seated in several clubs:
--   The stage row moved back to 'certification'. From that moment no bank lent a chip. But nobody was asked to leave and
--   every setting still said on. Each club was only stopped when the engine's floor next asked for arrivals, a club at a
--   time, and a floor that was down or held stopped nobody. The owner was then told the reason was his club, and his panel
--   disappeared while Horses were still holding his chips.
--   A club given to a new owner kept lending the new owner's bank, on the word of somebody who had left. So did a club
--   whose co-owner had turned Horses on and then lost the role.
--   THE LIMIT STARTED AGAIN WITH EVERY OFF AND ON. With a limit of 500, a player winning from Horses on purpose and anybody
--   able to press the switch twice could take 500 from the bank as often as they liked. A co-owner could also raise the
--   number the owner had chosen.
-- WHY. The stage was a fact other functions read, and nothing acted when it changed. The setting kept who changed it last
-- and never asked whether he still runs the club. Losses were counted from the moment of the last On.
-- WHAT CHANGES.
--   1. The row does the whole job. Moved to a stage that leaves a club out, or removed, it turns that club's Horses off and
--      asks every one to leave, in the same transaction. Each finishes its hand and takes its whole wallet to that club's bank.
--      A table that is busy at that instant is asked again by the floor's next look, as with every other off.
--   2. Moving it back turns nobody on. An owner who wants Horses again turns them on himself: after an emergency no bank
--      lends a chip until the person whose bank it is says so. His two limits are still there.
--   3. Horses stand on the word of the person who turned them on. They stop when he is no longer the owner or a co-owner,
--      and when the club has a new owner, who may turn them on again at once. Every way a bank pays a Horse, and every chair,
--      asks the same function, so no chip is lent from the moment the role changes.
--   4. LOSSES COUNT FOR SEVEN DAYS, whatever is switched, lowered, raised or handed over in between. The limit is the most the
--      bank can be down to its Horses in any seven days: chips out now, plus what they lost in the last seven days less
--      what they won. Winning still never lifts it above the number.
--   5. Only the owner raises it past what the owner allowed. A co-owner may turn Horses on and off and lower it. Where no owner
--      has chosen a number yet, a co-owner's stands. Each change records what had been lost in the seven days before it.
-- FOR EVENTS LATER: the limit reads only lent, returned and closed_at of a visit, so a visit that is for an event counts in
-- full until it closes; and every stop goes through club_horses_stop.
-- THE EMERGENCY ITSELF: scripts/ops/club-horses-emergency.mjs writes the migration. docs/ops/club-horses-emergency-off.md.
-- @club-horses-db
-- @standalone-clubs: this is the standalone club's own feature; a union club's Horses are run as before.
-- @replaces-md5: smarter_private.club_horse_figures(uuid)=b4a413c12d666fb7a5764ea325b103c2
-- @replaces-md5: smarter_private.club_horses_refusal(uuid)=793ddc163fc945d74fb72c9511d3dc95
-- @replaces-md5: smarter_private.club_horses_stop(uuid,text)=1ecfc482a3b71f5bdea1ac598992a6fe
-- @replaces-md5: smarter_private.club_horses_state(uuid)=f912389d7af26ff4c608e060bda81072
-- @replaces-md5: public.fn_club_horses_set(uuid,boolean,integer,numeric)=0df03370e4a8766fd8af6a5cd369b1cd
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horse_figures(uuid)'::regprocedure)) = '830d8868368ac3887aece3b35f0629c3'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horses_refusal(uuid)'::regprocedure)) = '6e6f7ecc46f14dea90edce114a585acd'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horses_stop(uuid,text)'::regprocedure)) = '428eef638750f1a8538d9c61d1747482'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horses_state(uuid)'::regprocedure)) = '2a90004dafd16fa16083b996d8a0cb12'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_horses_set(uuid,boolean,integer,numeric)'::regprocedure)) = 'ecc642627d223a1ef0e8dbea664453dd'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horses_word_broken(uuid)'::regprocedure)) = '06a44924afad2f272e06e0c6425c400a'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horses_club_refusal(uuid)'::regprocedure)) = '2c9165e7545083522fb85fbddef0f19c'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_horse_stage_moved()'::regprocedure)) = 'a4307907a2b335462839f0e722260f58'
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'smarter_private.club_horse_stage'::regclass AND t.tgname = 'club_horse_stage_moved' AND t.tgenabled <> 'D')
-- @live-proof: NOT has_function_privilege('anon','public.fn_club_horses_set(uuid,boolean,integer,numeric)','EXECUTE') AND has_function_privilege('authenticated','public.fn_club_horses_set(uuid,boolean,integer,numeric)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.club_horse_figures(uuid)'::regprocedure)) IS DISTINCT FROM 'b4a413c12d666fb7a5764ea325b103c2' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: smarter_private.club_horse_figures(uuid)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.club_horses_refusal(uuid)'::regprocedure)) IS DISTINCT FROM '793ddc163fc945d74fb72c9511d3dc95' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: smarter_private.club_horses_refusal(uuid)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.club_horses_stop(uuid,text)'::regprocedure)) IS DISTINCT FROM '1ecfc482a3b71f5bdea1ac598992a6fe' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: smarter_private.club_horses_stop(uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.club_horses_state(uuid)'::regprocedure)) IS DISTINCT FROM 'f912389d7af26ff4c608e060bda81072' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: smarter_private.club_horses_state(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_horses_set(uuid,boolean,integer,numeric)'::regprocedure)) IS DISTINCT FROM '0df03370e4a8766fd8af6a5cd369b1cd' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_club_horses_set(uuid,boolean,integer,numeric)';
  END IF;
END
$before$;

-- Who owned the club when Horses were last turned on or changed (updated_by already says who did it), and the most an owner
-- of it has allowed.
ALTER TABLE smarter_private.club_horse_settings
  ADD COLUMN owner_when_set uuid,
  ADD COLUMN owner_max_chips numeric CHECK (owner_max_chips > 0);
UPDATE smarter_private.club_horse_settings s
   SET owner_when_set = c.owner_id, owner_max_chips = CASE WHEN s.updated_by = c.owner_id THEN s.max_chips END
  FROM public.clubs c WHERE c.id = s.club_id;

-- What the bank has out, what it has won or lost since Horses were last turned on (for the owner's eyes), and what counts
-- against the limit: chips out, and the last seven days' losses less their winnings, whatever was switched in between.
CREATE OR REPLACE FUNCTION smarter_private.club_horse_figures(p_club uuid)
 RETURNS TABLE(playing integer, chips_out numeric, settled numeric, at_risk numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT f.playing, f.chips_out, f.settled, f.chips_out + greatest(0, -f.seven_days)
    FROM (
      SELECT (count(*) FILTER (WHERE v.status = 'open'))::integer AS playing,
             coalesce(sum(v.lent) FILTER (WHERE v.status = 'open'), 0) AS chips_out,
             coalesce(sum(v.returned + v.late_returned - v.lent)
                      FILTER (WHERE v.status = 'closed' AND v.closed_at >= s.enabled_at), 0) AS settled,
             coalesce(sum(v.returned + v.late_returned - v.lent)
                      FILTER (WHERE v.status = 'closed' AND v.closed_at > now() - interval '7 days'), 0) AS seven_days
        FROM (SELECT p_club AS club_id) q
        LEFT JOIN smarter_private.club_horse_settings s ON s.club_id = q.club_id
        LEFT JOIN smarter_private.club_horse_visits v ON v.club_id = q.club_id
         AND (v.status = 'open' OR v.closed_at >= least(s.enabled_at, now() - interval '7 days'))
    ) f
$function$;

-- Whose word do they stand on? NULL while it holds: the person who turned them on still owns or co-owns the club, and the
-- club has the same owner. Asked only of a club that has them on.
CREATE FUNCTION smarter_private.club_horses_word_broken(p_club uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN s.owner_when_set IS DISTINCT FROM c.owner_id THEN 'owner_changed'
    WHEN s.updated_by IS NULL OR coalesce(public.fn_club_bank_role(c.id, s.updated_by), '') NOT IN ('owner', 'co_owner') THEN 'staff_changed'
  END
  FROM smarter_private.club_horse_settings s JOIN public.clubs c ON c.id = s.club_id
  WHERE s.club_id = p_club AND s.enabled
$function$;

-- NULL, or why this club cannot have Horses whoever asks. The answer fn_club_horses_set gives the person turning them on.
CREATE FUNCTION smarter_private.club_horses_club_refusal(p_club uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN c.id IS NULL OR c.lifecycle_status IS DISTINCT FROM 'active' OR coalesce(c.status, 'active') <> 'active'
      THEN 'This Club Is Not Open.'
    WHEN c.asset IS DISTINCT FROM 'chips' OR coalesce(c.is_platform, false) THEN 'Horses Here Are Run By Smarter.Poker.'
    WHEN c.union_id IS NOT NULL OR coalesce(c.is_union, false)
      OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
      OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id OR uc.union_id = c.id)
      THEN 'The Union Runs The Horses In Its Clubs.'
    WHEN NOT smarter_private.club_horses_stage_includes(c.id) THEN
      CASE WHEN EXISTS (SELECT 1 FROM smarter_private.club_horse_settings s WHERE s.club_id = c.id)
        THEN 'Smarter.Poker Has Turned Horses Off For Now.' ELSE 'Horses Are Not Open To This Club Yet.' END
    WHEN EXISTS (SELECT 1 FROM public.union_applications a WHERE a.club_id = c.id AND lower(coalesce(a.status, '')) = 'pending')
      THEN 'Your Club Has Asked To Join A Union. Horses Stay Off Until That Is Answered.'
  END
  FROM (SELECT p_club AS id) q LEFT JOIN public.clubs c ON c.id = q.id
$function$;

-- NULL, or why no Horse may be lent, seated or kept here now. Every door that pays or seats one asks this.
CREATE OR REPLACE FUNCTION smarter_private.club_horses_refusal(p_club uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT coalesce(smarter_private.club_horses_club_refusal(p_club),
    CASE WHEN smarter_private.club_horses_word_broken(p_club) IS NOT NULL
      THEN 'The Person Who Turned Horses On No Longer Runs This Club.' END)
$function$;

-- OFF MEANS OFF. No new Horse, everybody asked to leave, and any Horse without a chair goes home here and now. Past the
-- club's own setting row it waits for nothing. Returns how many are still on their way.
CREATE OR REPLACE FUNCTION smarter_private.club_horses_stop(p_club uuid, p_reason text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_left integer;
  -- The floor only says 'club': it knows a club may not have them, not why.
  v_reason text := CASE WHEN p_reason IS DISTINCT FROM 'club' THEN p_reason
    WHEN NOT smarter_private.club_horses_stage_includes(p_club) THEN 'platform'
    ELSE coalesce(CASE WHEN smarter_private.club_horses_club_refusal(p_club) IS NULL
                    THEN smarter_private.club_horses_word_broken(p_club) END, 'club') END;
BEGIN
  UPDATE smarter_private.club_horse_settings SET enabled = false, stopped_at = clock_timestamp(), stopped_reason = v_reason,
         waiting_for = NULL, waiting_at = NULL, updated_at = clock_timestamp()
   WHERE club_id = p_club AND enabled;
  BEGIN
    PERFORM smarter_private.club_horses_send_home(p_club, NULL, 1000);
    PERFORM smarter_private.club_horses_end_memberships(p_club);
  EXCEPTION WHEN SQLSTATE '55006' THEN
    NULL; -- The platform is on its break. The setting is off; the arrival door asks again when play resumes.
  END;
  SELECT count(*) INTO v_left FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club AND v.status = 'open';
  RETURN v_left;
END
$function$;

-- THE ONE SWITCH. Whatever moves the row, by whatever route, every club it now leaves out is stopped in that transaction.
-- One club's trouble never saves another from it: what fails is said, its bank already refuses, and the floor asks again.
CREATE FUNCTION smarter_private.club_horse_stage_moved()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT s.club_id FROM smarter_private.club_horse_settings s
            WHERE (s.enabled OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open'))
              AND NOT smarter_private.club_horses_stage_includes(s.club_id)
            ORDER BY s.club_id
  LOOP
    BEGIN
      PERFORM smarter_private.club_horses_stop(r.club_id, 'platform');
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'club % is stopped by the floor instead: % %', r.club_id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  RETURN NULL;
END
$function$;
CREATE TRIGGER club_horse_stage_moved AFTER UPDATE OR DELETE ON smarter_private.club_horse_stage
  FOR EACH ROW EXECUTE FUNCTION smarter_private.club_horse_stage_moved();
COMMENT ON TABLE smarter_private.club_horse_stage IS
  'Which clubs may have Horses. certification = clubs owned by a reserved certification account. every_club = every club outside a union. Moving it back to certification is the emergency off: it stops every other club in the same transaction (club_horse_stage_moved). Moving it forward turns nobody on. docs/ops/club-horses-emergency-off.md';

-- WHAT THE OWNER SEES. A club that has had Horses keeps its panel while Smarter.Poker has them off, and is told so. Horses
-- turned on by somebody who no longer runs the club read as off from that moment.
CREATE OR REPLACE FUNCTION smarter_private.club_horses_state(p_club uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'success', true,
    'available', (smarter_private.club_horses_stage_includes(p_club) OR s.club_id IS NOT NULL) AND c.union_id IS NULL,
    'refusal', smarter_private.club_horses_club_refusal(p_club),
    'enabled', coalesce(s.enabled, false) AND w.broken IS NULL, 'max_horses', s.max_horses, 'max_chips', s.max_chips,
    'enabled_at', s.enabled_at, 'stopped_at', s.stopped_at, 'stopped_reason', coalesce(w.broken, s.stopped_reason),
    'playing', f.playing, 'chips_out', f.chips_out, 'at_risk', f.at_risk,
    'lost_7_days', f.at_risk - f.chips_out, 'limit_days', 7, 'owner_max_chips', s.owner_max_chips,
    'may_raise', s.owner_max_chips IS NULL OR coalesce(public.fn_club_bank_role(c.id) = 'owner', false),
    -- Finished visits, and what the Horses still playing are up or down right now.
    'result', f.settled + coalesce((
        SELECT sum(coalesce(st.stack, 0) + coalesce(m.chip_balance, 0) - v.lent) FROM smarter_private.club_horse_visits v
          LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
          LEFT JOIN LATERAL (SELECT sum(ts.stack) AS stack FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                              WHERE ts.user_id = v.horse_id AND ts.left_at IS NULL AND t.club_id = v.club_id) st ON true
         WHERE v.club_id = p_club AND v.status = 'open'), 0),
    'bank', coalesce(c.chip_treasury, 0),
    'waiting_for', CASE WHEN s.enabled AND w.broken IS NULL AND s.waiting_at > now() - interval '5 minutes' THEN s.waiting_for END)
  FROM public.clubs c
  CROSS JOIN LATERAL smarter_private.club_horse_figures(c.id) f
  CROSS JOIN LATERAL (SELECT smarter_private.club_horses_word_broken(c.id) AS broken) w
  LEFT JOIN smarter_private.club_horse_settings s ON s.club_id = c.id
  WHERE c.id = p_club
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_horses_set(p_club_id uuid, p_enabled boolean, p_max_horses integer, p_max_chips numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_owner uuid;
  v_role text;
  v_lost numeric;
  o smarter_private.club_horse_settings%ROWTYPE;
  n smarter_private.club_horse_settings%ROWTYPE;
  v_refusal text;
  v_extra integer;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  v_role := coalesce(public.fn_club_bank_role(p_club_id), '');
  IF v_me IS NULL OR v_role NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Owner Or A Co-Owner Can Change This');
  END IF;
  IF p_enabled IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Choose On Or Off'); END IF;
  SELECT * INTO o FROM smarter_private.club_horse_settings WHERE club_id = p_club_id FOR UPDATE;
  -- Off always works, whatever the numbers say and whatever has happened to the club.
  IF p_enabled THEN
    IF p_max_horses IS NULL OR p_max_horses NOT BETWEEN 1 AND 12 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Choose From 1 To 12 Horses');
    END IF;
    IF p_max_chips IS NULL OR p_max_chips::text IN ('NaN', 'Infinity', '-Infinity') OR p_max_chips <= 0
       OR p_max_chips > 1000000000 OR p_max_chips <> round(p_max_chips, 2) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Enter The Most Chips The Bank May Risk');
    END IF;
    v_refusal := smarter_private.club_horses_club_refusal(p_club_id);
    IF v_refusal IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', v_refusal); END IF;
    IF v_role <> 'owner' AND p_max_chips > o.owner_max_chips THEN
      RETURN jsonb_build_object('success', false, 'error', format('Only The Owner Can Raise The Limit Above %s Chips',
        regexp_replace(to_char(o.owner_max_chips, 'FM999,999,999,990.00'), '\.00$', '')));
    END IF;
    SELECT c.owner_id INTO v_owner FROM public.clubs c WHERE c.id = p_club_id;
    INSERT INTO smarter_private.club_horse_settings AS s (club_id, enabled, max_horses, max_chips, enabled_at, updated_by, owner_when_set, owner_max_chips)
    VALUES (p_club_id, true, p_max_horses, p_max_chips, clock_timestamp(), v_me, v_owner, CASE WHEN v_role = 'owner' THEN p_max_chips END)
    ON CONFLICT (club_id) DO UPDATE SET enabled = true, max_horses = EXCLUDED.max_horses, max_chips = EXCLUDED.max_chips,
      enabled_at = CASE WHEN s.enabled AND s.owner_when_set IS NOT DISTINCT FROM EXCLUDED.owner_when_set THEN s.enabled_at ELSE EXCLUDED.enabled_at END,
      stopped_at = NULL, stopped_reason = NULL, waiting_for = NULL, waiting_at = NULL,
      updated_by = v_me, owner_when_set = EXCLUDED.owner_when_set,
      owner_max_chips = coalesce(EXCLUDED.owner_max_chips, s.owner_max_chips), updated_at = clock_timestamp();
    SELECT count(*) - p_max_horses INTO v_extra FROM smarter_private.club_horse_visits v
      JOIN public.table_seats s ON s.user_id = v.horse_id AND s.left_at IS NULL AND NOT coalesce(s.leave_pending, false)
      JOIN public.tables t ON t.id = s.table_id AND t.club_id = v.club_id
     WHERE v.club_id = p_club_id AND v.status = 'open';
    IF v_extra > 0 THEN PERFORM smarter_private.club_horses_send_home(p_club_id, NULL, v_extra); END IF;
  ELSIF o.club_id IS NOT NULL THEN
    PERFORM smarter_private.club_horses_stop(p_club_id, 'owner');
    UPDATE smarter_private.club_horse_settings SET updated_by = v_me WHERE club_id = p_club_id;
  END IF;
  SELECT * INTO n FROM smarter_private.club_horse_settings WHERE club_id = p_club_id;
  IF n.club_id IS NOT NULL AND (n.enabled, n.max_horses, n.max_chips) IS DISTINCT FROM (o.enabled, o.max_horses, o.max_chips) THEN
    -- Whoever reads the record later sees what had been lost when the number was changed.
    SELECT f.at_risk - f.chips_out INTO v_lost FROM smarter_private.club_horse_figures(p_club_id) f;
    INSERT INTO public.audit_trail (actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
    VALUES (v_me, public.fn_audit_actor_role(p_club_id, v_me), 'update_club_settings', 'club', p_club_id, p_club_id,
      jsonb_build_object('horses_enabled', coalesce(o.enabled, false), 'horses_max', o.max_horses, 'horses_max_chips', o.max_chips),
      jsonb_build_object('horses_enabled', n.enabled, 'horses_max', n.max_horses, 'horses_max_chips', n.max_chips,
        'horses_lost_7_days', v_lost));
  END IF;
  RETURN smarter_private.club_horses_state(p_club_id);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_horse_figures(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_word_broken(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_club_refusal(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_refusal(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_stop(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_state(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_stage_moved() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_set(uuid, boolean, integer, numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_set(uuid, boolean, integer, numeric) TO authenticated, service_role;

-- EVERY FUNCTION RUNS ONCE BEFORE THIS COMMITS, for a club and a Horse that do not exist, and is undone: nobody's row is
-- changed and no chip moves. Whole visits, with chips, run on real bodies in tests/unit/oneSwitchStopsBorrowedHorses.pg.test.ts
-- and tests/unit/horseLossesCountForSevenDays.pg.test.ts.

-- @probe-for: smarter_private.club_horse_figures
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, status, lent, returned, opened_at, closed_at) VALUES
    (c, h, gen_random_uuid(), 'closed', 200, 50, now() - interval '2 days', now() - interval '2 days'),
    (c, h, gen_random_uuid(), 'closed', 200, 0, now() - interval '8 days', now() - interval '8 days'),
    (c, h, gen_random_uuid(), 'open', 100, 0, now(), NULL);
  IF (SELECT (f.playing, f.chips_out, f.settled, f.at_risk) FROM smarter_private.club_horse_figures(c) f) IS DISTINCT FROM (1, 100::numeric, 0::numeric, 250::numeric)
    THEN RAISE EXCEPTION 'seven days of losses were not counted'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horses_word_broken
-- @probe-for: smarter_private.club_horses_club_refusal
-- @probe-for: smarter_private.club_horses_refusal
-- @probe-for: smarter_private.club_horses_state
DO $probe$
DECLARE c uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  IF smarter_private.club_horses_word_broken(c) IS NOT NULL THEN RAISE EXCEPTION 'a club that does not exist has no owner to change'; END IF;
  IF smarter_private.club_horses_club_refusal(c) IS DISTINCT FROM 'This Club Is Not Open.'
     OR smarter_private.club_horses_refusal(c) IS DISTINCT FROM 'This Club Is Not Open.' THEN RAISE EXCEPTION 'a club that does not exist was offered Horses'; END IF;
  IF smarter_private.club_horses_state(c) IS NOT NULL THEN RAISE EXCEPTION 'a state for nobody'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horses_stop
DO $probe$
DECLARE c uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, gen_random_uuid(), gen_random_uuid(), 200);
  IF smarter_private.club_horses_stop(c, 'owner') IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'a Horse still out was not counted'; END IF;
  IF (SELECT enabled FROM smarter_private.club_horse_settings WHERE club_id = c) THEN RAISE EXCEPTION 'off did not turn it off'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The one switch, on a stage row of this probe's own making where there is none. Real clubs are stopped and put back
-- inside the same undone step, so nothing of theirs is changed; a busy one is skipped, as it would be.
-- @probe-for: smarter_private.club_horse_stage_moved
DO $probe$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'smarter_private.club_horse_stage'::regclass
                  AND t.tgname = 'club_horse_stage_moved' AND t.tgenabled <> 'D') THEN RAISE EXCEPTION 'the switch is not wired'; END IF;
  INSERT INTO smarter_private.club_horse_stage (stage, moved_by) VALUES ('every_club', 'probe') ON CONFLICT (singleton) DO NOTHING;
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at)
    VALUES ('00000000-0000-4000-8000-00000000c1ab', true, 3, 500, now());
  UPDATE smarter_private.club_horse_stage SET stage = 'certification', moved_by = 'probe' WHERE singleton;
  IF (SELECT enabled OR stopped_reason IS DISTINCT FROM 'platform' FROM smarter_private.club_horse_settings
       WHERE club_id = '00000000-0000-4000-8000-00000000c1ab') THEN RAISE EXCEPTION 'the switch stopped nobody'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_horses_set
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true); PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF public.fn_club_horses_set(gen_random_uuid(), true, 3, 500) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'nobody turned Horses on'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
