-- TIER:         2
-- AUTHOR:       Home Games (audit of 2026-12-22).
-- AFFECTS:      BEFORE INSERT on public.commander_home_members,
--               commander_home_rsvps and commander_home_groups.
-- IRREVERSIBLE: no.
-- @live-proof: to_regprocedure('public.hg_direct_member_insert()') IS NOT NULL AND to_regprocedure('public.hg_direct_rsvp_insert()') IS NOT NULL AND to_regprocedure('public.hg_direct_group_insert()') IS NOT NULL
-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_trigger WHERE tgname = 'aa_hg_direct_write' AND NOT tgisinternal AND tgenabled = 'O')
--
-- WHY: the screens join a group through join_home_group, which honors the
-- host's Approval Required setting. Row security also lets a signed-in account
-- insert its own row directly, and on that path
-- fn_enforce_home_members_self_insert looked only at is_private: for a public
-- group that requires approval it kept a client-supplied status = 'approved'.
-- Any account could approve itself into such a group and read what members
-- read. The field guards for can_host, is_regular, strikes, check-in, host
-- confirmation and group standing run on UPDATE only, so an INSERT could also
-- arrive with those already set.
--
-- HOW: one SECURITY INVOKER trigger per table, so current_user is the browser role only
-- for a direct write. The apps' own paths (SECURITY DEFINER functions and the
-- service role) are not touched. It runs first (aa_) so every later guard sees
-- the corrected row. A group the caller cannot read counts as needing approval.
--
-- ROLLBACK (new migration): DROP TRIGGER aa_hg_direct_write on the three
-- relations, then drop the three hg_direct_*_insert functions.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

CREATE FUNCTION public.hg_direct_member_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE open_ boolean;
BEGIN
 IF current_user NOT IN ('anon','authenticated') THEN RETURN NEW; END IF;
 IF public.fn_home_caller_is_group_staff(NEW.group_id) THEN RETURN NEW; END IF;
 SELECT NOT g.is_private AND NOT coalesce(g.requires_approval, true) INTO open_
   FROM public.commander_home_groups g WHERE g.id = NEW.group_id;
 NEW.role := 'member';
 NEW.status := CASE WHEN coalesce(open_, false) AND NEW.status = 'approved' THEN 'approved' ELSE 'pending' END;
 NEW.joined_at := CASE WHEN NEW.status = 'approved' THEN now() END;
 NEW.can_host := false;
 NEW.is_regular := false;
 NEW.is_roster_only := false;
 NEW.flake_strikes := 0;
 NEW.games_attended := 0;
 NEW.games_hosted := 0;
 NEW.last_attended := NULL;
 NEW.last_strike_at := NULL;
 NEW.probation_until := NULL;
 NEW.banned_at := NULL;
 NEW.banned_by := NULL;
 NEW.ban_reason := NULL;
 NEW.invited_by := NULL;
 NEW.added_by_user_id := NULL;
 NEW.host_private_note := NULL;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.hg_direct_member_insert() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_hg_direct_write BEFORE INSERT ON public.commander_home_members
 FOR EACH ROW EXECUTE FUNCTION public.hg_direct_member_insert();

CREATE FUNCTION public.hg_direct_rsvp_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 IF current_user NOT IN ('anon','authenticated') THEN RETURN NEW; END IF;
 IF EXISTS (SELECT 1 FROM public.commander_home_games g WHERE g.id = NEW.game_id
    AND (g.host_id = auth.uid() OR public.fn_home_caller_is_group_staff(g.group_id))) THEN RETURN NEW; END IF;
 NEW.is_confirmed := false;
 NEW.checked_in_at := NULL;
 NEW.checked_in_by := NULL;
 NEW.flaked := false;
 NEW.final_result_note := NULL;
 NEW.reminder_6h_sent_at := NULL;
 NEW.reminder_1h_sent_at := NULL;
 NEW.review_prompt_sent_at := NULL;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.hg_direct_rsvp_insert() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_hg_direct_write BEFORE INSERT ON public.commander_home_rsvps
 FOR EACH ROW EXECUTE FUNCTION public.hg_direct_rsvp_insert();

CREATE FUNCTION public.hg_direct_group_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 IF current_user NOT IN ('anon','authenticated') THEN RETURN NEW; END IF;
 NEW.vouch_count := 0;
 NEW.games_hosted := 0;
 NEW.member_count := 1;
 NEW.promoted_to_club_id := NULL;
 NEW.promotion_requested_at := NULL;
 NEW.promotion_approved_at := NULL;
 NEW.visibility_override_until := NULL;
 NEW.inactivity_warning_sent_at := NULL;
 NEW.inactivity_hidden_sent_at := NULL;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.hg_direct_group_insert() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER aa_hg_direct_write BEFORE INSERT ON public.commander_home_groups
 FOR EACH ROW EXECUTE FUNCTION public.hg_direct_group_insert();
COMMIT;
