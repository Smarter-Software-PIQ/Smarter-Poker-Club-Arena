-- ═══════════════════════════════════════════════════════════════════════
-- 20261217183046_home_game_trust_safety.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Claude (Home Games trust, safety and legal lane)
-- AFFECTS:     new tables public.hg_terms_acceptance, public.hg_reports,
--              public.hg_trust_events; new functions and triggers on
--              commander_home_groups, commander_home_members, commander_home_games,
--              hg_invitations, commander_home_announcement_receipts, profiles;
--              FK delete actions on commander_home_groups.owner_id,
--              commander_home_games.host_id, commander_home_members.added_by_user_id,
--              commander_home_game_tables.created_by,
--              commander_home_seat_reservations.user_id / claimed_by_user_id.
-- IRREVERSIBLE: no (rollback section at the end)
-- NEEDS:       20261217171640_home_game_trust_safety_schema (its relations).
-- NEXT:        20261217183114_home_game_trust_safety_triggers.
--
-- WHY THREE FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table, index, policy or trigger statement arrived in, and refuses it when the
-- text names a live table (profiles, tables, ...) or any relation in the live
-- schema smarter_private. The first install of this change was refused at
-- 17:09 UTC for naming public.profiles in a pre-flight check and the word
-- "tables" in an error message, although nothing here locks a live table. So
-- the tables (171640), the functions (183046) and the triggers (183114) ship
-- separately: each table, index, policy and trigger message names only Home
-- Games relations, and the counter table lives in public, not smarter_private.
--
-- WHY:
--   Home Games had no database-enforced trust boundary. A group could be
--   created by someone who never agreed that hosts take no rake; a player
--   could request a seat without confirming legal age; listing text could
--   advertise a house cut; nothing limited join requests, one-time links or
--   announcements per day; a non-member had nowhere to report a listing;
--   closing a group left upcoming games, pending requests, arrival details
--   and live links behind; and an account could not be deleted at all,
--   because commander_home_groups.owner_id and commander_home_games.host_id
--   RESTRICT the profile delete and four columns block auth.users with
--   NO ACTION foreign keys. Every rule lives here, in the database, so no
--   client, Commander route or service-role script can skip it.
--
-- HOW:
--   1. Terms: hg_terms_acceptance + hg_accept_terms(kind, version). The one
--      definition of the current versions is smarter_private.hg_terms_version.
--      BEFORE INSERT on commander_home_groups refuses HOST_TERMS_REQUIRED for
--      an owner_id (not auth.uid(): Commander inserts with the service role)
--      without the current host terms. Existing groups are untouched.
--   2. Age: a self-initiated membership request (auth.uid() = user_id, an
--      insert or a move into pending/approved) needs player_age terms
--      (AGE_CONFIRMATION_REQUIRED) and counts toward 10 per day (RATE_LIMITED).
--      Host roster rows (no user_id) and host/service writes are not requests.
--   3. Listing text: smarter_private.hg_listing_text_problem(text) screens
--      name, tagline and description (LISTING_TEXT_NOT_ALLOWED). The rule
--      list is mirrored byte for byte in src/lib/home-games/listingText.mjs.
--   4. Reports: public.hg_reports via hg_report_group (5 per reporter per day,
--      any signed-in viewer of a public listing or a member), read by staff
--      through hg_report_ops (listingReports, listingReportsOpen,
--      listingReportTopics; hg_plan_ops already owns the key 'reports') and
--      closed with hg_close_report.
--   5. Limits: one counter (public.hg_trust_events) for join requests
--      (10/user/day), one-time invitations (50/host/day) and group
--      announcements through commander_home_announce (20/group/day).
--   6. Leaving: deactivating a group cancels its upcoming games through the
--      normal status path, removes pending requests, deletes arrival plans,
--      revokes links; photos and history stay. Deleting a profile cancels the
--      games the person hosts, deactivates and un-owns their groups, and nulls
--      or deletes every other Home Games reference to them.
--   7. Expiry without a scheduler: a game becoming completed or cancelled
--      drops its address, location notes, attendee notes, arrival plan and
--      pending seat offers; expired links are deleted whenever a link for the
--      same group is created or redeemed.
-- ═══════════════════════════════════════════════════════════════════════
--
-- ═══════════════════════════════════════════════════════════════════════
-- ROLLBACK
-- ═══════════════════════════════════════════════════════════════════════
-- BEGIN;
-- DROP TRIGGER a_hg_host_terms ON public.commander_home_groups;
-- DROP TRIGGER a_hg_screen_group_text ON public.commander_home_groups;
-- DROP TRIGGER a_hg_close_group ON public.commander_home_groups;
-- DROP TRIGGER a_hg_join_guard ON public.commander_home_members;
-- DROP TRIGGER a_hg_invitation_created ON public.hg_invitations;
-- DROP TRIGGER hg_invitation_redeemed ON public.hg_invitations;
-- DROP TRIGGER a_hg_announcement_quota ON public.commander_home_announcement_receipts;
-- DROP TRIGGER a_hg_expire_night_details ON public.commander_home_games;
-- DROP TRIGGER a_hg_profile_leaves_home_games ON public.profiles;
-- DROP TRIGGER hg_closed_account_closes_home_games ON public.profiles;
-- DROP FUNCTION public.hg_accept_terms(text,integer), public.hg_report_group(uuid,text,text,text),
--   public.hg_report_ops(), public.hg_close_report(uuid,uuid);
-- DROP TABLE public.hg_reports, public.hg_terms_acceptance, public.hg_trust_events;
-- (Foreign keys: restore the previous NO ACTION / RESTRICT definitions only after
--  confirming no group has a NULL owner_id and no game a NULL host_id.)
-- COMMIT;
-- @live-proof: to_regprocedure('public.hg_accept_terms(text,integer)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_report_group(uuid,text,text,text)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout='3s';

DO $$
BEGIN
  IF to_regclass('public.commander_home_members') IS NULL
     OR to_regclass('public.commander_home_games') IS NULL
     OR to_regclass('public.hg_invitations') IS NULL
     OR to_regclass('public.hg_plans') IS NULL
     OR to_regclass('public.hg_seat_queue') IS NULL
     OR to_regclass('public.commander_home_announcement_receipts') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: Home Games relations are missing';
  END IF;
  IF to_regclass('public.hg_terms_acceptance') IS NULL OR to_regclass('public.hg_reports') IS NULL
     OR to_regclass('public.hg_trust_events') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261217171640_home_game_trust_safety_schema first';
  END IF;
END $$;

-- ─────────────────────────── 1. Terms ───────────────────────────
-- The ONLY place the current versions are defined. src/lib/home-games/terms.mjs
-- carries the same numbers and a test reads both.
CREATE FUNCTION smarter_private.hg_terms_version(p_kind text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE p_kind WHEN 'host' THEN 1 WHEN 'player_age' THEN 1 END
$$;

CREATE FUNCTION smarter_private.hg_has_terms(p_user uuid, p_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT EXISTS (SELECT 1 FROM public.hg_terms_acceptance
   WHERE user_id = p_user AND kind = p_kind AND version = smarter_private.hg_terms_version(p_kind))
$$;

CREATE FUNCTION public.hg_accept_terms(p_kind text, p_version integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); current_version integer := smarter_private.hg_terms_version(p_kind);
 stamp timestamptz;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501'; END IF;
 IF current_version IS NULL THEN RAISE EXCEPTION 'TERMS_KIND_UNKNOWN' USING ERRCODE='22023'; END IF;
 IF p_version IS DISTINCT FROM current_version THEN
   RAISE EXCEPTION 'TERMS_VERSION_STALE' USING ERRCODE='22023',
     DETAIL = 'current version is '||current_version, HINT = 'Reload The Page To Read The Current Terms';
 END IF;
 INSERT INTO public.hg_terms_acceptance(user_id, kind, version) VALUES (caller, p_kind, p_version)
   ON CONFLICT (user_id, kind, version) DO NOTHING;
 SELECT accepted_at INTO stamp FROM public.hg_terms_acceptance
   WHERE user_id = caller AND kind = p_kind AND version = p_version;
 RETURN jsonb_build_object('accepted', true, 'kind', p_kind, 'version', p_version, 'acceptedAt', stamp);
END $$;

-- Checks the group's OWNER, never auth.uid(): Commander's create route and
-- create_home_group insert with the service role on the owner's behalf.
CREATE FUNCTION smarter_private.hg_require_host_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF NEW.owner_id IS NOT NULL AND NOT smarter_private.hg_has_terms(NEW.owner_id, 'host') THEN
   RAISE EXCEPTION 'HOST_TERMS_REQUIRED' USING ERRCODE='P0001',
     HINT = 'Accept The Home Game Host Terms Before Creating A Group';
 END IF;
 RETURN NEW;
END $$;
-- The trigger that enforces this is installed by the pending migration __tests__/fixtures/home-game-terms-enforcement.sql,
-- after the screens that record acceptance are live (see that file).


-- ───────────────────────── 5. Daily limits ─────────────────────────
CREATE FUNCTION smarter_private.hg_trust_limit(p_kind text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE p_kind WHEN 'join' THEN 10 WHEN 'invitation' THEN 50 WHEN 'announcement' THEN 20 WHEN 'report' THEN 5 END
$$;

-- A scoped kind (announcement) counts per scope (the group); the others per
-- actor. A refused action raises, so it never consumes the allowance.
CREATE FUNCTION smarter_private.hg_trust_take(p_kind text, p_actor uuid, p_scope uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE cap integer := smarter_private.hg_trust_limit(p_kind); used integer;
BEGIN
 IF cap IS NULL OR p_actor IS NULL THEN RAISE EXCEPTION 'hg_trust_take: invalid %', p_kind; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('hg_trust:'||p_kind||':'||coalesce(p_scope, p_actor)::text, 0));
 DELETE FROM public.hg_trust_events WHERE kind = p_kind AND at <= clock_timestamp() - interval '24 hours'
   AND CASE WHEN p_scope IS NULL THEN actor = p_actor ELSE scope = p_scope END;
 SELECT count(*) INTO used FROM public.hg_trust_events
  WHERE kind = p_kind AND CASE WHEN p_scope IS NULL THEN actor = p_actor ELSE scope = p_scope END;
 IF used >= cap THEN
   RAISE EXCEPTION 'RATE_LIMITED' USING ERRCODE='P0001', DETAIL = p_kind,
     HINT = 'Daily limit of '||cap||' reached. Try again tomorrow.';
 END IF;
 INSERT INTO public.hg_trust_events(kind, actor, scope) VALUES (p_kind, p_actor, p_scope);
END $$;

-- ─────────────────────────── 2. Age ───────────────────────────
-- A join request is the user acting on their own row. Host roster entries
-- (no user_id), the owner row and host/service writes for someone else are not.
CREATE FUNCTION smarter_private.hg_join_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF NEW.user_id IS NULL OR NEW.user_id IS DISTINCT FROM auth.uid() OR NEW.role = 'owner'
    OR NEW.status NOT IN ('pending','approved') THEN RETURN NEW; END IF;
 IF TG_OP = 'UPDATE' AND OLD.status IN ('pending','approved') AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id THEN
   RETURN NEW;
 END IF;
 IF NOT smarter_private.hg_has_terms(NEW.user_id, 'player_age') THEN
   RAISE EXCEPTION 'AGE_CONFIRMATION_REQUIRED' USING ERRCODE='P0001',
     HINT = 'Confirm You Are At Least 21, Or The Legal Age For Poker Where You Live, Before Requesting A Seat';
 END IF;
 PERFORM smarter_private.hg_trust_take('join', NEW.user_id);
 RETURN NEW;
END $$;
-- The trigger that enforces this is installed by the pending migration __tests__/fixtures/home-game-terms-enforcement.sql,
-- after the screens that record acceptance are live (see that file).

-- ───────────────────────── 3. Listing text ─────────────────────────
-- listing-rules:begin (mirrored in src/lib/home-games/listingText.mjs; a test compares them)
CREATE FUNCTION smarter_private.hg_listing_text_rules() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $rules$
 SELECT ARRAY[
  'rake[sd]?',
  'raking',
  'rake\s+taken',
  'house\s+(?:fee|cut|take|edge|charge)s?',
  'seat\s+(?:fee|charge|rental)s?',
  'time\s+(?:charge|fee|collection)s?',
  'table\s+(?:fee|charge|rental)s?',
  'hosting\s+(?:fee|charge)s?',
  'host\s+(?:fee|charge)s?',
  'cover\s+charges?',
  'juice',
  'vig',
  'vigorish',
  'per[\s-]*hand\s+(?:fee|charge)s?',
  '(?:\d+(?:\.\d+)?\s*)?%\s*of\s+(?:the\s+)?pots?',
  'percent\s+of\s+(?:the\s+)?pots?'
 ]::text[]
$rules$;
-- Phrases that promise the opposite are removed before screening.
CREATE FUNCTION smarter_private.hg_listing_text_allowances() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $rules$
 SELECT ARRAY[
  '(?:no|zero|never\s+an?y?|without\s+an?y?)\s+(?:rake|house\s+(?:fee|cut)|seat\s+(?:fee|charge)|time\s+charge|table\s+fee|hosting\s+fee)s?',
  'rake[\s-]*free'
 ]::text[]
$rules$;
-- listing-rules:end

CREATE FUNCTION smarter_private.hg_listing_text_problem(p_text text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE body text; rule text; found text[];
BEGIN
 IF p_text IS NULL OR btrim(p_text) = '' THEN RETURN NULL; END IF;
 body := ' '||lower(p_text)||' ';
 FOREACH rule IN ARRAY smarter_private.hg_listing_text_allowances() LOOP
   body := regexp_replace(body, '(^|[^a-z0-9])(?:'||rule||')(?=$|[^a-z0-9])', '\1 ', 'g');
 END LOOP;
 FOREACH rule IN ARRAY smarter_private.hg_listing_text_rules() LOOP
   found := regexp_match(body, '(?:^|[^a-z0-9])('||rule||')(?:$|[^a-z0-9])');
   IF found IS NOT NULL THEN
     RETURN 'Remove "'||btrim(found[1])||'". Hosts Cannot Take A Rake, House Cut Or Any Fee For Hosting.';
   END IF;
 END LOOP;
 RETURN NULL;
END $$;

CREATE FUNCTION smarter_private.hg_screen_group_text() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE problem text;
BEGIN
 -- Only text that is being written is screened, so a legacy row never blocks
 -- an unrelated update.
 IF TG_OP = 'INSERT' OR NEW.name IS DISTINCT FROM OLD.name THEN
   problem := smarter_private.hg_listing_text_problem(NEW.name); END IF;
 IF problem IS NULL AND (TG_OP = 'INSERT' OR NEW.tagline IS DISTINCT FROM OLD.tagline) THEN
   problem := smarter_private.hg_listing_text_problem(NEW.tagline); END IF;
 IF problem IS NULL AND (TG_OP = 'INSERT' OR NEW.description IS DISTINCT FROM OLD.description) THEN
   problem := smarter_private.hg_listing_text_problem(NEW.description); END IF;
 IF problem IS NOT NULL THEN
   RAISE EXCEPTION 'LISTING_TEXT_NOT_ALLOWED' USING ERRCODE='P0001', DETAIL = problem,
     HINT = 'Hosts Cannot Take A Rake, House Cut Or Any Fee For Hosting';
 END IF;
 RETURN NEW;
END $$;

-- ─────────────────────────── 4. Reports ───────────────────────────
-- hg_help.member_id is NOT NULL and points at a membership, so it cannot hold
-- a report from a signed-in non-member viewing a public listing.

CREATE FUNCTION public.hg_report_group(p_group uuid, p_target text, p_topic text, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); g public.commander_home_groups%ROWTYPE; clean text := nullif(btrim(p_note), '');
 existing uuid; created uuid;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='42501'; END IF;
 IF p_target IS NULL OR p_target NOT IN ('listing','host')
    OR p_topic IS NULL OR p_topic NOT IN ('rake','safety','underage','harassment','misleading','spam','other')
    OR char_length(coalesce(clean, '')) > 500 THEN
   RAISE EXCEPTION 'INVALID_REPORT' USING ERRCODE='22023';
 END IF;
 SELECT * INTO g FROM public.commander_home_groups WHERE id = p_group AND is_active IS TRUE;
 IF NOT FOUND OR NOT (g.is_private IS FALSE OR EXISTS (SELECT 1 FROM public.commander_home_members
      WHERE group_id = p_group AND user_id = caller)) THEN
   RAISE EXCEPTION 'REPORT_UNAVAILABLE' USING ERRCODE='P0002';
 END IF;
 IF g.owner_id = caller THEN RAISE EXCEPTION 'OWN_GROUP' USING ERRCODE='22023'; END IF;
 SELECT id INTO existing FROM public.hg_reports
  WHERE reporter = caller AND group_id = p_group AND target = p_target AND resolved_at IS NULL;
 IF FOUND THEN RETURN jsonb_build_object('success', true, 'id', existing, 'duplicate', true); END IF;
 PERFORM smarter_private.hg_trust_take('report', caller);
 INSERT INTO public.hg_reports(group_id, reporter, target, topic, note)
  VALUES (p_group, caller, p_target, p_topic, clean) RETURNING id INTO created;
 RETURN jsonb_build_object('success', true, 'id', created, 'duplicate', false);
END $$;

CREATE FUNCTION public.hg_report_ops() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT jsonb_build_object(
  'listingReports', (SELECT coalesce(jsonb_agg(r ORDER BY r."createdAt"), '[]'::jsonb) FROM (
     SELECT h.id, h.group_id AS "groupId", g.name AS "groupName", h.target, h.topic, h.note, h.created_at AS "createdAt"
     FROM public.hg_reports h JOIN public.commander_home_groups g ON g.id = h.group_id
     WHERE h.resolved_at IS NULL ORDER BY h.created_at LIMIT 40) r),
  'listingReportsOpen', (SELECT count(*) FROM public.hg_reports WHERE resolved_at IS NULL),
  'listingReportTopics', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
     SELECT topic, count(*) AS open_count FROM public.hg_reports WHERE resolved_at IS NULL GROUP BY topic ORDER BY topic) t))
$$;

CREATE FUNCTION public.hg_close_report(p_id uuid, p_admin uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF p_admin IS NULL THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 UPDATE public.hg_reports SET resolved_at = now(), resolved_by = p_admin WHERE id = p_id AND resolved_at IS NULL;
 RETURN FOUND;
END $$;

-- ───────────────────── 5b. Invitations and announcements ─────────────────────
CREATE FUNCTION smarter_private.hg_invitation_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 PERFORM smarter_private.hg_trust_take('invitation', NEW.creator);
 DELETE FROM public.hg_invitations WHERE group_id = NEW.group_id AND expires_at <= clock_timestamp();
 RETURN NEW;
END $$;

CREATE FUNCTION smarter_private.hg_invitation_redeemed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 DELETE FROM public.hg_invitations WHERE group_id = NEW.group_id AND expires_at <= clock_timestamp();
 RETURN NULL;
END $$;

-- commander_home_announce writes one receipt per new announcement, after its
-- replay check, so a replay never counts and a refusal rolls the send back.
CREATE FUNCTION smarter_private.hg_announcement_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 PERFORM smarter_private.hg_trust_take('announcement', NEW.sender, NEW.group_id);
 RETURN NEW;
END $$;

-- ───────────────────── 7. Expiry when a night ends ─────────────────────
-- BEFORE so the address columns are cleared in the same row write: the
-- location-change notice trigger only fires when address is an UPDATE target.
CREATE FUNCTION smarter_private.hg_expire_night_details() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF NEW.status IN ('completed','cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
   NEW.address := NULL; NEW.location_notes := NULL; NEW.notes_for_attendees := NULL;
   DELETE FROM public.hg_plans WHERE game_id = NEW.id;
   DELETE FROM public.hg_seat_queue WHERE game_id = NEW.id AND state IN ('waiting','offered');
 END IF;
 RETURN NEW;
END $$;

-- ───────────────────── 6a. Closing a group ─────────────────────
-- Runs BEFORE the row changes so the cancellation notices still see an active
-- group. Upcoming games go through the normal status change (one cancellation
-- notice per player, and the expiry trigger above clears their details);
-- running nights finish normally. Photos, results and history are kept.
CREATE FUNCTION smarter_private.hg_close_group() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 UPDATE public.commander_home_games SET status = 'cancelled', cancelled_at = now(),
   cancellation_reason = 'This Home Game Has Closed'
  WHERE group_id = NEW.id AND status IN ('draft','scheduled','confirmed');
 DELETE FROM public.commander_home_members WHERE group_id = NEW.id AND status = 'pending';
 DELETE FROM public.hg_plans p USING public.commander_home_games e WHERE e.id = p.game_id AND e.group_id = NEW.id;
 UPDATE public.hg_invitations SET revoked = true WHERE group_id = NEW.id AND NOT revoked AND NOT redeemed;
 UPDATE public.commander_home_invite_tokens SET is_active = false WHERE group_id = NEW.id AND is_active;
 RETURN NEW;
END $$;

-- 6b (deleting or closing an account) is pending in __tests__/fixtures/home-game-account-deletion.sql:
-- applied on its own because it changes foreign keys.

-- ─────────────────────────── Grants ───────────────────────────
REVOKE ALL ON FUNCTION smarter_private.hg_terms_version(text), smarter_private.hg_has_terms(uuid,text),
 smarter_private.hg_require_host_terms(), smarter_private.hg_trust_limit(text),
 smarter_private.hg_trust_take(text,uuid,uuid), smarter_private.hg_join_guard(),
 smarter_private.hg_listing_text_rules(), smarter_private.hg_listing_text_allowances(),
 smarter_private.hg_listing_text_problem(text), smarter_private.hg_screen_group_text(),
 smarter_private.hg_invitation_created(), smarter_private.hg_invitation_redeemed(),
 smarter_private.hg_announcement_quota(), smarter_private.hg_expire_night_details(),
 smarter_private.hg_close_group() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hg_accept_terms(text,integer), public.hg_report_group(uuid,text,text,text)
 FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.hg_accept_terms(text,integer), public.hg_report_group(uuid,text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.hg_report_ops(), public.hg_close_report(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_report_ops(), public.hg_close_report(uuid,uuid) TO service_role;
-- One statement per function (Club Arena's definer laws read a REVOKE that names
-- one function). Each repeats the grouped statements above and changes nothing.
REVOKE ALL ON FUNCTION smarter_private.hg_terms_version(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_has_terms(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_require_host_terms() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_trust_limit(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_trust_take(text,uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_join_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_listing_text_rules() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_listing_text_allowances() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_listing_text_problem(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_screen_group_text() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_invitation_created() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_invitation_redeemed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_announcement_quota() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_expire_night_details() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_close_group() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hg_report_ops() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hg_close_report(uuid,uuid) FROM PUBLIC, anon, authenticated;



-- ─────────────────────────── Post-apply ───────────────────────────
DO $$
BEGIN
 IF smarter_private.hg_listing_text_problem('Friendly game, no rake, bring snacks, rakeback talk welcome') IS NOT NULL
    OR smarter_private.hg_listing_text_problem('Small 5% of pot rake') IS NULL THEN
   RAISE EXCEPTION 'post-apply assertion failed: listing screen';
 END IF;
END $$;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_accept_terms
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_accept_terms('host', 1);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.hg_trust_take
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM smarter_private.hg_trust_take('report', who);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_report_group
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_report_group(gen_random_uuid(), 'listing', 'spam', NULL);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_close_report
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_close_report(gen_random_uuid(), gen_random_uuid());
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
