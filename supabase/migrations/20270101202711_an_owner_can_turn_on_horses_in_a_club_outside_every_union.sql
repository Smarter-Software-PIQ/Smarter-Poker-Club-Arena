-- An owner of a club outside every union can turn on Horses (owner order, Dan, 2027-01-01).
--
-- WHY. Horses played only in Midway clubs, so a person alone in a club of their own had nobody to play. The order
-- replaces the older line "Horses play only in Midway clubs (owner)".
-- WHAT. The owner or a co-owner turns it on with two limits: how many Horses at once (1 to 12) and the most chips the
-- club bank may risk. A Horse is borrowed from the cash roster for one visit, becomes a member, and sits with chips from
-- THAT club's bank, lent and seated in one transaction. When it leaves, its whole wallet goes back to the bank and the
-- membership ends. Winnings and losses are the club's. No chip is minted and no other club's chips are used.
-- THE LIMIT. Chips out on loan, plus what Horses have lost since it was turned on, never pass it. club_horse_may_borrow
-- answers under the lock of the club's own setting row, and both ways the bank can pay a Horse (a visit, and a rebuy the
-- wallet cannot cover) ask it. Winnings never raise it.
-- A HORSE STAYS A PLAYER (CLAUDE.md 10.5): the same buy-in door, clock, rake, rakeback, leave and cash-out. What differs
-- is who funds it and where it may sit.
-- OFF MEANS OFF. Every borrowed Horse is asked to leave through the forced departure request the engine already honours,
-- and its chips go home with its cash-out. It also happens when the club asks to join a union, when its owner closes it,
-- and when the club stops being one that may have Horses.
-- THE BANK CANNOT BE EMPTIED WHILE HORSES ARE OUT (20270101091458's door): their chips come back to it.
-- NOT INCLUDED. Lightning games (the pool deals hands away from the people in it), tournaments, Spins and Sit & Gos.
-- WHATEVER ENGINE IS RUNNING. Three places every chair passes are replaced here too, each answering from one indexed look
-- at the open visits, so nothing changes in a union club: the seat guard (only a Horse this bank has lent, only while the
-- owner has Horses on, only where a person is); the note of a person's chair (nobody left: every Horse is asked to leave;
-- only people sitting out: one Horse waits, and one cannot be dealt a hand alone); and the vacated chair (the whole wallet
-- goes to the bank in the transaction that cashed it out).
-- THE STAGE. The last statement opens the first stage, 'certification': clubs owned by a reserved certification account.
-- The lead's own migration moves it to 'every_club' after the club certificate passes its Horse case on production.
-- SUPERSEDES the older record: a Horse belongs to one assigned club (20261102141229) still holds in every union club.
-- @standalone-clubs: this is the standalone club's own feature. Every union_id test here lets a club outside a union have a borrowed Horse, or keeps the new checks away from union tables; none refuses it anything a union club gets.
-- @replaces-md5: public.fn_ca_horse_club_refusal(uuid,uuid,uuid,boolean)=77463789e69d8ee4e323e950f7c924f2
-- @replaces-md5: smarter_private.club_bank_emptying_reason(uuid)=1eb71ce926578a105203c4c9ff5ff7f0
-- @replaces-md5: public.fn_club_members_bot_follows_horse()=02033ded814911b9a5a74ecf91dfa2e9
-- @replaces-md5: public.fn_bot_flag_disagreement()=425a565cc08903b6d660def73f712fa7
-- @replaces-md5: public.fn_ca_reject_automated_user_club_row()=d2d3dfb50e8cdf6bfce78c16526da539
-- @replaces-md5: public.fn_ca_horse_split_return_now(uuid,uuid)=c036e9780e2e68ff0f3ff61c82eb4f29
-- @replaces-md5: public.fn_ca_horse_split_return_late_credit()=27fca4fa5d11de27b118ae56d54eded4
-- @replaces-md5: public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)=ba8fb886a9e5f80f729fe78531fa1980
-- @replaces-md5: public.fn_seed_horses_to_floor(uuid,numeric)=9ee5b5fe84a6866c1c7c9dbab0c9ba6b
-- @replaces-md5: public.fn_enforce_club_enters_union_empty()=4198827f6b92e241dbd88f4a54c0196e
-- @replaces-md5: public.fn_close_played_club(uuid,text,text)=d6638e209bb6b5d94e042c9b5cfa5da5
-- @replaces-md5: smarter_private.played_club_close_reason(uuid)=87157bfab47c23e59f86985125b753fd
-- @replaces-md5: public.fn_require_explicit_club_membership_source()=ea458fa4c9177544002cb8f40fdcbd73
-- @replaces-md5: public.fn_capture_club_messenger_admission()=6a7c88099dd60096544a16e39ddcbbf6
-- @replaces-md5: public.fn_ca_refuse_restricted_transfer()=65a2cb12ec806144a074efc2614563d1
-- @replaces-md5: public.fn_note_human_seat_seen()=e076918bb9c42284b47ac0670e970cf8
-- @replaces-md5: public.fn_ca_horse_roster_seat_guard()=4eded0ca95258105ccd1356770ee2062
-- @replaces-md5: public.trg_fn_close_session_when_seat_vacated()=0d2b0960664b52d4581d1b07a0fd1c8a
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_horse_club_refusal(uuid,uuid,uuid,boolean)'::regprocedure)) = '5074b67a7c72ea8040162ff6bd224952'
-- @live-proof: md5(pg_get_functiondef('smarter_private.club_bank_emptying_reason(uuid)'::regprocedure)) = '1bd25b1f485f287b0cc69e5f46f92ab3'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_members_bot_follows_horse()'::regprocedure)) = '398a777abb8b8aaba195a56a7f2aa0b0'
-- @live-proof: md5(pg_get_functiondef('public.fn_bot_flag_disagreement()'::regprocedure)) = '782d275b26f0959066ef6777852a2a44'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_reject_automated_user_club_row()'::regprocedure)) = '14c68bbf04efe0b99679595217a6a8a1'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_horse_split_return_now(uuid,uuid)'::regprocedure)) = 'd2fc17f71a53b0640d1c05e23984a8a6'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_horse_split_return_late_credit()'::regprocedure)) = 'a09a797890c5d1e654dd2c11256794bc'
-- @live-proof: md5(pg_get_functiondef('public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure)) = '858bd81598d4d274a464e7559a8b4309'
-- @live-proof: md5(pg_get_functiondef('public.fn_seed_horses_to_floor(uuid,numeric)'::regprocedure)) = '0e711045098dcca9ad15e56c05c463d8'
-- @live-proof: md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure)) = '2e3d417f8f203400a1d70686a6f7d82d'
-- @live-proof: md5(pg_get_functiondef('public.fn_close_played_club(uuid,text,text)'::regprocedure)) = '70833c6303263ec1f5ab8343c0fcf50e'
-- @live-proof: md5(pg_get_functiondef('smarter_private.played_club_close_reason(uuid)'::regprocedure)) = 'ce9c628ace7cb704e2deaffc2f25bc3b'
-- @live-proof: md5(pg_get_functiondef('public.fn_require_explicit_club_membership_source()'::regprocedure)) = '06eb487b1f2315506f39633e511597dd'
-- @live-proof: md5(pg_get_functiondef('public.fn_capture_club_messenger_admission()'::regprocedure)) = 'a7770f3c5e9c3715bf6d0d112b06134b'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_refuse_restricted_transfer()'::regprocedure)) = '67bd8deb2f00f412f4e88e0cbd094e62'
-- @live-proof: md5(pg_get_functiondef('public.fn_note_human_seat_seen()'::regprocedure)) = '4aa27918c38ba91d252633c25a8dcfdc'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure)) = '9adf6f359ea241c747d6e6090c6b1c2f'
-- @live-proof: md5(pg_get_functiondef('public.trg_fn_close_session_when_seat_vacated()'::regprocedure)) = 'feaf71bd600309f9bb1ab2e7acd15744'
-- @live-proof: to_regprocedure('public.fn_club_horses_arrive(uuid[])') IS NOT NULL AND to_regclass('smarter_private.club_horse_visits_one_open') IS NOT NULL
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_club_horses_arrive(uuid[])','EXECUTE') AND NOT has_function_privilege('anon','public.fn_club_horses_set(uuid,boolean,integer,numeric)','EXECUTE') AND has_function_privilege('authenticated','public.fn_club_horses_set(uuid,boolean,integer,numeric)','EXECUTE') AND has_function_privilege('service_role','public.fn_club_horses_arrive(uuid[])','EXECUTE')
-- @live-proof: (SELECT count(*) FROM smarter_private.club_horse_stage) = 1
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_horse_club_refusal(uuid,uuid,uuid,boolean)'::regprocedure)) IS DISTINCT FROM '77463789e69d8ee4e323e950f7c924f2' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_horse_club_refusal(uuid,uuid,uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.club_bank_emptying_reason(uuid)'::regprocedure)) IS DISTINCT FROM '1eb71ce926578a105203c4c9ff5ff7f0' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: smarter_private.club_bank_emptying_reason(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_members_bot_follows_horse()'::regprocedure)) IS DISTINCT FROM '02033ded814911b9a5a74ecf91dfa2e9' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_club_members_bot_follows_horse()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_bot_flag_disagreement()'::regprocedure)) IS DISTINCT FROM '425a565cc08903b6d660def73f712fa7' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_bot_flag_disagreement()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_reject_automated_user_club_row()'::regprocedure)) IS DISTINCT FROM 'd2d3dfb50e8cdf6bfce78c16526da539' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_reject_automated_user_club_row()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_split_return_now(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'c036e9780e2e68ff0f3ff61c82eb4f29' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_horse_split_return_now(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_split_return_late_credit()'::regprocedure)) IS DISTINCT FROM '27fca4fa5d11de27b118ae56d54eded4' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_horse_split_return_late_credit()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure)) IS DISTINCT FROM 'ba8fb886a9e5f80f729fe78531fa1980' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_seed_horses_to_floor(uuid,numeric)'::regprocedure)) IS DISTINCT FROM '9ee5b5fe84a6866c1c7c9dbab0c9ba6b' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_seed_horses_to_floor(uuid,numeric)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure)) IS DISTINCT FROM '4198827f6b92e241dbd88f4a54c0196e' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_enforce_club_enters_union_empty()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_close_played_club(uuid,text,text)'::regprocedure)) IS DISTINCT FROM 'd6638e209bb6b5d94e042c9b5cfa5da5' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_close_played_club(uuid,text,text)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.played_club_close_reason(uuid)'::regprocedure)) IS DISTINCT FROM '87157bfab47c23e59f86985125b753fd' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: smarter_private.played_club_close_reason(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_require_explicit_club_membership_source()'::regprocedure)) IS DISTINCT FROM 'ea458fa4c9177544002cb8f40fdcbd73' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_require_explicit_club_membership_source()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_capture_club_messenger_admission()'::regprocedure)) IS DISTINCT FROM '6a7c88099dd60096544a16e39ddcbbf6' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_capture_club_messenger_admission()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_refuse_restricted_transfer()'::regprocedure)) IS DISTINCT FROM '65a2cb12ec806144a074efc2614563d1' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_refuse_restricted_transfer()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_note_human_seat_seen()'::regprocedure)) IS DISTINCT FROM 'e076918bb9c42284b47ac0670e970cf8' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_note_human_seat_seen()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure)) IS DISTINCT FROM '4eded0ca95258105ccd1356770ee2062' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.fn_ca_horse_roster_seat_guard()';
  END IF;
  IF md5(pg_get_functiondef('public.trg_fn_close_session_when_seat_vacated()'::regprocedure)) IS DISTINCT FROM '0d2b0960664b52d4581d1b07a0fd1c8a' THEN
    RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: public.trg_fn_close_session_when_seat_vacated()';
  END IF;
END
$before$;

-- 1. THE STAGE. One row for the whole platform. No row, or 'certification', keeps the setting out of every real
--    club. WHAT MOVES IT: the lead's own migration to 'every_club', after the club certificate has passed the
--    Horse case on production. Nothing else reads or waits for it. The row is written at
--    the end of this file, in the transaction that installs the rules that bind a Horse at the chair.
CREATE TABLE smarter_private.club_horse_stage (
  singleton  boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  stage      text NOT NULL CHECK (stage IN ('certification', 'every_club')),
  moved_by   text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE smarter_private.club_horse_stage IS
  'Which clubs may turn on Horses. certification = clubs owned by a reserved certification account. every_club = every club outside a union. Moved by the lead''s migration after the club certificate passes its Horse case on production.';

-- 2. THE SETTING. No foreign key to public.clubs: adding one locks a live table.
CREATE TABLE smarter_private.club_horse_settings (
  club_id        uuid PRIMARY KEY,
  enabled        boolean NOT NULL DEFAULT false,
  max_horses     integer NOT NULL DEFAULT 3 CHECK (max_horses BETWEEN 1 AND 12),
  max_chips      numeric NOT NULL CHECK (max_chips > 0 AND max_chips = round(max_chips, 2)),
  enabled_at     timestamptz,
  stopped_at     timestamptz,
  stopped_reason text,
  waiting_for    text CHECK (waiting_for IN ('limit', 'bank', 'horse')),
  waiting_at     timestamptz,
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- 3. ONE ROW PER VISIT: what the bank lent and what came home. A Horse has one open visit anywhere.
CREATE TABLE smarter_private.club_horse_visits (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id       uuid NOT NULL,
  horse_id      uuid NOT NULL,
  table_id      uuid NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  lent          numeric NOT NULL CHECK (lent > 0),
  returned      numeric NOT NULL DEFAULT 0 CHECK (returned >= 0),
  late_returned numeric NOT NULL DEFAULT 0 CHECK (late_returned >= 0),
  opened_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at     timestamptz,
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX club_horse_visits_one_open ON smarter_private.club_horse_visits (horse_id) WHERE status = 'open';
CREATE INDEX club_horse_visits_open_club ON smarter_private.club_horse_visits (club_id) WHERE status = 'open';
CREATE INDEX club_horse_visits_club_horse ON smarter_private.club_horse_visits (club_id, horse_id, opened_at DESC);
ALTER TABLE smarter_private.club_horse_stage ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.club_horse_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.club_horse_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.club_horse_stage, smarter_private.club_horse_settings, smarter_private.club_horse_visits
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('club_horse_lend', 'approved', 'Horses in a club outside a union (owner 2027-01-01): club treasury to a lent Horse''s wallet, horse_funding, under the club''s own limit, settings row locked.'),
  ('club_horse_bank', 'approved', 'The whole wallet of a lent Horse back to the club treasury when its visit ends, and a late credit after it; club_bank_claim, NOWAIT on the bank row.'),
  ('club_horses_end_memberships', 'approved', 'Ends the membership of a Horse whose visit is over and whose wallet is empty; moves chips only through club_horse_bank.'),
  ('club_horses_send_home', 'approved', 'Asks lent Horses to leave through the forced departure request; moves no chips itself.'),
  ('fn_club_horses_arrive', 'approved', 'Service-only arrival door: lends one Horse and seats it through atomic_table_buyin in one transaction.')
ON CONFLICT (proname) DO NOTHING;

-- Is this Horse on loan to this club now?
CREATE FUNCTION smarter_private.club_horse_lent(p_club uuid, p_horse uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                  WHERE v.horse_id = p_horse AND v.club_id = p_club AND v.status = 'open')
$function$;

-- Was this Horse ever lent to this club? A late credit still belongs to the bank.
CREATE FUNCTION smarter_private.club_horse_was_lent(p_club uuid, p_horse uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club AND v.horse_id = p_horse)
$function$;

-- Does the stage include this club?
CREATE FUNCTION smarter_private.club_horses_stage_includes(p_club uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT coalesce((SELECT s.stage = 'every_club'
      OR public.fn_ca_reserved_certification_identity((SELECT c.owner_id FROM public.clubs c WHERE c.id = p_club))
    FROM smarter_private.club_horse_stage s), false)
$function$;

-- NULL, or why this club cannot have Horses, in words for its owner.
CREATE FUNCTION smarter_private.club_horses_refusal(p_club uuid)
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
    WHEN NOT smarter_private.club_horses_stage_includes(c.id) THEN 'Horses Are Not Open To This Club Yet.'
    WHEN EXISTS (SELECT 1 FROM public.union_applications a WHERE a.club_id = c.id AND lower(coalesce(a.status, '')) = 'pending')
      THEN 'Your Club Has Asked To Join A Union. Horses Stay Off Until That Is Answered.'
  END
  FROM (SELECT p_club AS id) q LEFT JOIN public.clubs c ON c.id = q.id
$function$;

-- What the bank has out and what it has lost since the setting was turned on. Winnings never raise the limit.
CREATE FUNCTION smarter_private.club_horse_figures(p_club uuid)
 RETURNS TABLE(playing integer, chips_out numeric, settled numeric, at_risk numeric)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT f.playing, f.chips_out, f.settled, f.chips_out + greatest(0, -f.settled)
    FROM (
      SELECT (count(*) FILTER (WHERE v.status = 'open'))::integer AS playing,
             coalesce(sum(v.lent) FILTER (WHERE v.status = 'open'), 0) AS chips_out,
             coalesce(sum(v.returned + v.late_returned - v.lent)
                      FILTER (WHERE v.status = 'closed' AND v.closed_at >= s.enabled_at), 0) AS settled
        FROM (SELECT p_club AS club_id) q
        LEFT JOIN smarter_private.club_horse_settings s ON s.club_id = q.club_id
        LEFT JOIN smarter_private.club_horse_visits v ON v.club_id = q.club_id
         AND (v.status = 'open' OR v.closed_at >= s.enabled_at)
    ) f
$function$;

-- The people at a table. active = able to be dealt in now; present = still in a chair, sitting out included.
CREATE FUNCTION smarter_private.club_horse_people(p_table uuid, OUT active integer, OUT present integer)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT (count(*) FILTER (WHERE NOT coalesce(s.is_sitting_out, false)))::integer, count(*)::integer
    FROM public.table_seats s LEFT JOIN public.profiles p ON p.id = s.user_id
   WHERE s.table_id = p_table AND s.left_at IS NULL AND s.user_id IS NOT NULL
     AND NOT coalesce(s.leave_pending, false) AND p.is_horse IS DISTINCT FROM true
$function$;

-- MAY THE BANK LEND THIS MUCH MORE? The settings row is locked first and held to the end of the transaction, so
-- two buy-ins at the same moment are counted one after the other.
CREATE FUNCTION smarter_private.club_horse_may_borrow(p_club uuid, p_amount numeric)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  s smarter_private.club_horse_settings%ROWTYPE;
  v_risk numeric;
BEGIN
  SELECT * INTO s FROM smarter_private.club_horse_settings WHERE club_id = p_club FOR UPDATE;
  IF NOT FOUND OR NOT s.enabled OR p_amount IS NULL OR p_amount <= 0
     OR smarter_private.club_horses_refusal(p_club) IS NOT NULL THEN
    RETURN false;
  END IF;
  SELECT f.at_risk INTO v_risk FROM smarter_private.club_horse_figures(p_club) f;
  RETURN v_risk + p_amount <= s.max_chips;
END
$function$;

-- LEND. Bank to wallet, the same leg and category every Horse is funded by. Refuses by exception, so the caller's
-- chair, membership and chips stand or fall together.
CREATE FUNCTION smarter_private.club_horse_lend(p_club uuid, p_horse uuid, p_table uuid, p_amount numeric)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid;
  v_bank numeric;
  v_after numeric;
  v_wallet numeric;
  v_status text;
  v_saved jsonb;
  v_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_life text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'CLUB_HORSE_AMOUNT: %', p_amount USING ERRCODE = '22023';
  END IF;
  IF NOT smarter_private.club_horse_may_borrow(p_club, p_amount) THEN
    RAISE EXCEPTION 'CLUB_HORSE_LIMIT' USING ERRCODE = 'P0001';
  END IF;
  SELECT c.owner_id, coalesce(c.chip_treasury, 0) INTO v_owner, v_bank
    FROM public.clubs c WHERE c.id = p_club FOR NO KEY UPDATE;
  IF v_bank < p_amount THEN
    RAISE EXCEPTION 'CLUB_HORSE_BANK' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent)
  VALUES (p_club, p_horse, p_table, p_amount);

  PERFORM set_config('app.club_membership_source', 'club_horse_visit', true);
  INSERT INTO public.club_members (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
  VALUES (p_club, p_horse, 'player', 'active', 'bronze', 0, 'cold', 0, v_owner)
  ON CONFLICT (club_id, user_id) DO NOTHING;
  SELECT m.membership_lifecycle_status INTO v_status FROM public.club_members m
   WHERE m.club_id = p_club AND m.user_id = p_horse FOR NO KEY UPDATE;
  IF v_status = 'departed' THEN
    PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
    UPDATE public.club_members SET membership_lifecycle_status = 'active', status = 'active', is_active = true,
           departed_at = NULL, departed_by = NULL, departure_reason = NULL, updated_at = clock_timestamp()
     WHERE club_id = p_club AND user_id = p_horse;
    PERFORM set_config('app.club_membership_lifecycle_write', v_life, true);
  END IF;
  PERFORM set_config('app.club_membership_source', v_source, true);

  v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs', 'club_members']);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  PERFORM public.fn_ca_declare_ledger('horse_funding', 'club_treasury', p_club, NULL, NULL, ARRAY['clubs']);
  UPDATE public.club_members SET chip_balance = coalesce(chip_balance, 0) + p_amount, updated_at = now()
   WHERE club_id = p_club AND user_id = p_horse RETURNING chip_balance INTO v_wallet;
  UPDATE public.clubs SET chip_treasury = coalesce(chip_treasury, 0) - p_amount, updated_at = now()
   WHERE id = p_club RETURNING chip_treasury INTO v_after;
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  IF v_wallet IS NULL OR v_after IS DISTINCT FROM v_bank - p_amount OR v_after < 0 THEN
    RAISE EXCEPTION 'CLUB_HORSE_CONSERVATION: bank % to %, lent %', v_bank, v_after, p_amount USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
  VALUES (p_club, NULL, p_horse, p_amount, 'horse_treasury_funding',
          'Lent by the club bank to a Horse for one visit', v_after);
END
$function$;

-- THE BANK PAID A REBUY SHORTFALL. Counted against the same limit, in the same transaction.
CREATE FUNCTION smarter_private.club_horse_borrowed(p_club uuid, p_horse uuid, p_amount numeric)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  UPDATE smarter_private.club_horse_visits SET lent = lent + p_amount
   WHERE club_id = p_club AND horse_id = p_horse AND status = 'open';
  IF NOT FOUND THEN RAISE EXCEPTION 'CLUB_HORSE_NOT_LENT' USING ERRCODE = '55000'; END IF;
END
$function$;

-- HOME. The whole wallet goes back to the club's bank. With a visit open and no chair left it also ends the visit; after
-- that it returns a late credit. It can be reached from a hand, so it never waits on the bank row: busy raises 55P03 and
-- the caller decides. It writes nothing else a whole club shares.
CREATE FUNCTION smarter_private.club_horse_bank(p_club uuid, p_horse uuid)
 RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_keys constant text[] := ARRAY['app.ledger_category', 'app.ledger_counterparty', 'app.ledger_counterparty_entity',
    'app.ledger_counterparty_label', 'app.ledger_settlement', 'app.ledger_idempotency_key', 'app.ledger_correlation',
    'app.ledger_autoskip_clubs', 'app.ledger_autoskip_club_members', 'app.club_membership_lifecycle_write'];
  v_saved text[] := ARRAY[]::text[];
  v_visit uuid;
  v_open boolean;
  m public.club_members%ROWTYPE;
  v_chips numeric;
  v_promo numeric;
  v_bank numeric;
  v_bank_after numeric;
  v_left numeric;
  v_key uuid := gen_random_uuid();
  i integer;
BEGIN
  SELECT * INTO m FROM public.club_members WHERE club_id = p_club AND user_id = p_horse FOR NO KEY UPDATE NOWAIT;
  IF m.user_id IS NULL THEN RETURN 0; END IF;
  SELECT v.id, v.status = 'open' INTO v_visit, v_open FROM smarter_private.club_horse_visits v
   WHERE v.club_id = p_club AND v.horse_id = p_horse ORDER BY (v.status = 'open') DESC, v.opened_at DESC LIMIT 1;
  IF v_visit IS NULL OR EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
              WHERE s.user_id = p_horse AND s.left_at IS NULL AND t.club_id = p_club) THEN RETURN 0; END IF;
  v_chips := greatest(coalesce(m.chip_balance, 0), 0);
  -- Promo chips go back to the promo bank. A record that has been closed can receive none.
  v_promo := CASE WHEN m.membership_lifecycle_status = 'departed' THEN 0 ELSE greatest(coalesce(m.promo_balance, 0), 0) END;

  IF v_chips > 0 OR v_promo > 0 THEN
    FOR i IN 1 .. array_length(c_keys, 1) LOOP
      v_saved := v_saved || coalesce(current_setting(c_keys[i], true), '');
    END LOOP;
    PERFORM set_config('app.ledger_autoskip_club_members', '', true);
    PERFORM set_config('app.ledger_settlement', '', true);
    -- The record of a Horse that has gone home is closed to everybody but the doors that say so.
    PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
    SELECT coalesce(c.chip_treasury, 0) INTO v_bank FROM public.clubs c WHERE c.id = p_club FOR NO KEY UPDATE NOWAIT;
    IF v_bank IS NULL THEN RAISE EXCEPTION 'CLUB_HORSE_CLUB_MISSING: %', p_club USING ERRCODE = '55000'; END IF;
    IF v_chips > 0 THEN
      PERFORM public.fn_ca_declare_ledger('club_bank_claim', 'club_treasury', p_club, NULL,
        'club_bank_claim:' || v_key::text, ARRAY['clubs']);
      PERFORM set_config('app.ledger_correlation', v_key::text, true);
      UPDATE public.club_members SET chip_balance = chip_balance - v_chips, updated_at = now()
       WHERE club_id = p_club AND user_id = p_horse RETURNING chip_balance INTO v_left;
      UPDATE public.clubs SET chip_treasury = coalesce(chip_treasury, 0) + v_chips, updated_at = now()
       WHERE id = p_club RETURNING chip_treasury INTO v_bank_after;
      IF v_left IS DISTINCT FROM 0 OR v_bank_after IS DISTINCT FROM v_bank + v_chips THEN
        RAISE EXCEPTION 'CLUB_HORSE_CONSERVATION: wallet left %, bank % to %, returned %', v_left, v_bank, v_bank_after, v_chips
          USING ERRCODE = '23514';
      END IF;
      INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
      VALUES (p_club, p_horse, NULL, v_chips, 'club_bank_claim',
              CASE WHEN v_open THEN 'A Horse Went Home And Brought Its Chips Back To The Club Bank'
                   ELSE 'A Horse Brought A Late Credit Back To The Club Bank' END,
              jsonb_build_object('op_id', v_key, 'operation', 'club-horse-visit', 'visit_id', v_visit, 'source', 'player_wallet',
                'destination', 'club_bank', 'bank_before', v_bank, 'bank_after', v_bank_after,
                'holder_balance_before', v_chips, 'holder_balance_after', v_left), v_bank_after);
      IF NOT v_open THEN
        UPDATE smarter_private.club_horse_visits SET late_returned = late_returned + v_chips WHERE id = v_visit;
        -- The weekly rakeback close reads this record to know that the credit it just paid has already moved on.
        INSERT INTO public.ca_horse_club_split_late_returns (club_id, horse_id, amount, op_id, bank_before, bank_after)
        VALUES (p_club, p_horse, v_chips, v_key, v_bank, v_bank_after);
      END IF;
    END IF;
    IF v_promo > 0 THEN
      PERFORM public.fn_ca_declare_ledger('promo', 'promo_wallet', p_club, NULL, '', ARRAY['clubs']);
      PERFORM set_config('app.ledger_counterparty_label', 'clubs.promo_balance', true);
      UPDATE public.club_members SET promo_balance = promo_balance - v_promo, updated_at = now()
       WHERE club_id = p_club AND user_id = p_horse;
      UPDATE public.clubs SET promo_balance = coalesce(promo_balance, 0) + v_promo, updated_at = now() WHERE id = p_club;
    END IF;
    FOR i IN 1 .. array_length(c_keys, 1) LOOP
      PERFORM set_config(c_keys[i], v_saved[i], true);
    END LOOP;
  END IF;
  IF v_open THEN
    UPDATE smarter_private.club_horse_visits SET status = 'closed', closed_at = clock_timestamp(), returned = v_chips WHERE id = v_visit;
  END IF;
  RETURN v_chips;
END
$function$;

-- A CHAIR WAS GIVEN UP, or a credit came late. Called in the transaction that did it, and only ever for the Horse whose
-- chips these are. A hand never waits on the bank: inside one, a busy bank leaves the return to the table's own next step.
-- With no patience it does not wait either: the visit stays open, its chips stay counted, and the arrival door takes them
-- home within a cycle. So no chair is ever held for the bank. Only a late credit brings patience: it asks again until that
-- has passed, then refuses its own payment whole, so no chip is left on a closed record.
CREATE FUNCTION smarter_private.club_horse_goes_home(p_club uuid, p_horse uuid, p_patience interval)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_deadline timestamptz := clock_timestamp() + p_patience;
  v_table uuid;
BEGIN
  LOOP
    BEGIN
      PERFORM smarter_private.club_horse_bank(p_club, p_horse);
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      v_table := public.fn_ca_hand_context_table();
      IF v_table IS NOT NULL THEN
        INSERT INTO public.hand_wallet_return_pending (table_id, club_id, user_id, kind)
        VALUES (v_table, p_club, p_horse, 'horse_split_late_credit') ON CONFLICT DO NOTHING;
        RETURN;
      END IF;
      IF p_patience IS NULL THEN RETURN; END IF;
      IF clock_timestamp() >= v_deadline THEN RAISE; END IF;
    END;
    PERFORM pg_sleep(0.02);
  END LOOP;
END
$function$;

-- TIDY UP. A Horse without a chair takes its chips home if its cash-out met a busy bank, and then its membership ends. Its
-- own step, asked by the arrival door and by off: ending a membership rewrites the club's member count, a row every table
-- of the club shares, and a chair can be given up inside a hand. It waits for nothing: a busy bank is asked next cycle.
CREATE FUNCTION smarter_private.club_horses_end_memberships(p_club uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_mine boolean := false;
  v_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_life text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  FOR r IN
    SELECT DISTINCT v.horse_id FROM smarter_private.club_horse_visits v
      JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id AND m.membership_lifecycle_status = 'active'
     WHERE v.club_id = p_club AND NOT EXISTS (
       SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
        WHERE s.user_id = v.horse_id AND s.left_at IS NULL AND t.club_id = v.club_id)
     ORDER BY v.horse_id
  LOOP
    IF NOT v_mine THEN
      PERFORM 1 FROM public.clubs WHERE id = p_club FOR NO KEY UPDATE SKIP LOCKED;
      IF NOT FOUND THEN RETURN; END IF;
      -- Ending a membership takes the lock every change of a club's staff takes (lock_club_cashier_hierarchy_mutation).
      IF NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club::text, 0)) THEN RETURN; END IF;
      v_mine := true;
    END IF;
    PERFORM smarter_private.club_horse_goes_home(p_club, r.horse_id, NULL);
    PERFORM set_config('app.club_membership_source', 'club_horse_visit', true);
    PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
    UPDATE public.club_members SET status = 'suspended', is_active = false, membership_lifecycle_status = 'departed',
           departed_at = clock_timestamp(), departed_by = NULL, departure_reason = 'A Horse''s Visit Ended', updated_at = clock_timestamp()
     WHERE club_id = p_club AND user_id = r.horse_id AND chip_balance = 0 AND promo_balance = 0
       AND NOT smarter_private.club_horse_lent(p_club, r.horse_id);
    PERFORM set_config('app.club_membership_source', v_source, true);
    PERFORM set_config('app.club_membership_lifecycle_write', v_life, true);
  END LOOP;
END
$function$;

-- ASK HORSES TO LEAVE, the way the engine asks for a player: a durable request, forced so no hands-owed rule holds
-- it, and the chair marked. The engine finishes the hand, cashes the Horse out and the chips go home with it.
CREATE FUNCTION smarter_private.club_horses_send_home(p_club uuid, p_table uuid, p_count integer)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_n integer := 0;
BEGIN
  FOR r IN
    SELECT q.table_id, q.seat_id FROM (
      SELECT s.table_id, s.id AS seat_id, v.opened_at FROM smarter_private.club_horse_visits v
        JOIN public.table_seats s ON s.user_id = v.horse_id AND s.left_at IS NULL
        JOIN public.tables t ON t.id = s.table_id AND t.club_id = v.club_id AND t.tournament_id IS NULL
       WHERE v.club_id = p_club AND v.status = 'open' AND NOT coalesce(s.leave_pending, false)
         AND (p_table IS NULL OR s.table_id = p_table)
       ORDER BY v.opened_at DESC LIMIT p_count) q
     ORDER BY q.table_id, q.seat_id
  LOOP
    -- The table before the seat, as every leave door takes them, and waiting for neither: a table or a chair somebody is
    -- already moving is left to them, and the arrival door asks again within a cycle.
    PERFORM 1 FROM public.tables WHERE id = r.table_id FOR NO KEY UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    PERFORM 1 FROM public.table_seats WHERE id = r.seat_id AND left_at IS NULL FOR NO KEY UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.seat_departure_requests (occupancy_id, user_id, table_id, seat_number, leave_mode)
    SELECT s.occupancy_id, s.user_id, s.table_id, s.seat_number, 'forced' FROM public.table_seats s WHERE s.id = r.seat_id
    ON CONFLICT (occupancy_id) DO UPDATE SET leave_mode = 'forced';
    UPDATE public.table_seats SET status = 'sitting_out', is_sitting_out = true, leave_pending = true WHERE id = r.seat_id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END
$function$;

-- NO HORSE-ONLY GAME. Whenever a person leaves, asks to leave or sits out, the table is looked at in that same
-- transaction: nobody left, every Horse goes; only people sitting out, one Horse waits for them, and one cannot be
-- dealt a hand alone. The caller already holds the table row, and the chairs are taken SKIP LOCKED, so a person's own leave
-- never waits for a Horse; and whatever goes wrong here is undone and said, never passed on to the person. The arrival
-- door looks at the same table again within a cycle.
CREATE FUNCTION smarter_private.club_horses_follow_people(p_table uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid;
  v_active integer;
  v_present integer;
  v_horses integer;
BEGIN
  SELECT t.club_id INTO v_club FROM public.tables t WHERE t.id = p_table AND t.tournament_id IS NULL;
  IF v_club IS NULL OR NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = v_club AND v.status = 'open') THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.tables WHERE id = p_table FOR NO KEY UPDATE;
  SELECT p.active, p.present INTO v_active, v_present FROM smarter_private.club_horse_people(p_table) p;
  IF v_active > 0 THEN RETURN; END IF;
  SELECT count(*) INTO v_horses FROM smarter_private.club_horse_visits v
    JOIN public.table_seats s ON s.user_id = v.horse_id AND s.left_at IS NULL AND s.table_id = p_table
   WHERE v.club_id = v_club AND v.status = 'open' AND NOT coalesce(s.leave_pending, false);
  v_horses := v_horses - CASE WHEN v_present > 0 THEN 1 ELSE 0 END;
  IF v_horses > 0 THEN PERFORM smarter_private.club_horses_send_home(v_club, p_table, v_horses); END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'club Horses at table % were not asked to leave: % %', p_table, SQLSTATE, SQLERRM;
END
$function$;

-- OFF MEANS OFF. No new Horse, everybody asked to leave, and any Horse without a chair goes home here and now. Past the
-- club's own setting row it waits for nothing. Returns how many are still on their way.
CREATE FUNCTION smarter_private.club_horses_stop(p_club uuid, p_reason text)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_left integer;
BEGIN
  UPDATE smarter_private.club_horse_settings SET enabled = false, stopped_at = clock_timestamp(), stopped_reason = p_reason,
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

-- THE CHAIR. Every chair a Horse takes in a club outside a union passes here, whatever door or engine sent it.
CREATE FUNCTION smarter_private.club_horse_seat_check(p_table uuid, p_horse uuid, p_moving boolean)
 RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid;
BEGIN
  SELECT c.id INTO v_club FROM public.tables t JOIN public.clubs c ON c.id = t.club_id
   WHERE t.id = p_table AND t.union_id IS NULL AND c.union_id IS NULL AND NOT coalesce(c.is_union, false)
     AND NOT public.fn_ca_house_board_allows_automation(c.id);
  IF v_club IS NULL THEN RETURN; END IF;
  IF NOT smarter_private.club_horse_lent(v_club, p_horse) THEN
    RAISE EXCEPTION 'CLUB_HORSE_NOT_LENT: this club did not borrow this Horse' USING ERRCODE = '42501';
  END IF;
  IF current_setting('app.money_path', true) = 'fn_horse_seat_from_treasury' THEN
    RAISE EXCEPTION 'CLUB_HORSE_OWN_DOOR: a lent Horse buys in with the chips it was lent' USING ERRCODE = '42501';
  END IF;
  IF NOT p_moving AND (smarter_private.club_horses_refusal(v_club) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_settings s WHERE s.club_id = v_club AND s.enabled)) THEN
    RAISE EXCEPTION 'CLUB_HORSES_OFF' USING ERRCODE = '42501';
  END IF;
  IF (SELECT p.active FROM smarter_private.club_horse_people(p_table) p) = 0 THEN
    RAISE EXCEPTION 'CLUB_HORSE_NEEDS_A_PERSON: nobody is at this table' USING ERRCODE = '42501';
  END IF;
END
$function$;

-- WHAT THE OWNER SEES.
CREATE FUNCTION smarter_private.club_horses_state(p_club uuid)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'success', true, 'available', smarter_private.club_horses_stage_includes(p_club) AND c.union_id IS NULL,
    'refusal', smarter_private.club_horses_refusal(p_club),
    'enabled', coalesce(s.enabled, false), 'max_horses', s.max_horses, 'max_chips', s.max_chips,
    'enabled_at', s.enabled_at, 'stopped_at', s.stopped_at, 'stopped_reason', s.stopped_reason,
    'playing', f.playing, 'chips_out', f.chips_out, 'at_risk', f.at_risk,
    -- Finished visits, and what the Horses still playing are up or down right now.
    'result', f.settled + coalesce((
        SELECT sum(coalesce(st.stack, 0) + coalesce(m.chip_balance, 0) - v.lent) FROM smarter_private.club_horse_visits v
          LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
          LEFT JOIN LATERAL (SELECT sum(ts.stack) AS stack FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                              WHERE ts.user_id = v.horse_id AND ts.left_at IS NULL AND t.club_id = v.club_id) st ON true
         WHERE v.club_id = p_club AND v.status = 'open'), 0),
    'bank', coalesce(c.chip_treasury, 0),
    'waiting_for', CASE WHEN s.enabled AND s.waiting_at > now() - interval '5 minutes' THEN s.waiting_for END)
  FROM public.clubs c
  CROSS JOIN LATERAL smarter_private.club_horse_figures(c.id) f
  LEFT JOIN smarter_private.club_horse_settings s ON s.club_id = c.id
  WHERE c.id = p_club
$function$;

CREATE FUNCTION public.fn_club_horses_state(p_club_id uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR coalesce(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'available', false, 'error', 'Only The Owner Or A Co-Owner Can See This');
  END IF;
  RETURN smarter_private.club_horses_state(p_club_id);
END
$function$;

CREATE FUNCTION public.fn_club_horses_set(p_club_id uuid, p_enabled boolean, p_max_horses integer, p_max_chips numeric)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  o smarter_private.club_horse_settings%ROWTYPE;
  n smarter_private.club_horse_settings%ROWTYPE;
  v_refusal text;
  v_extra integer;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL OR coalesce(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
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
    v_refusal := smarter_private.club_horses_refusal(p_club_id);
    IF v_refusal IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', v_refusal); END IF;
    INSERT INTO smarter_private.club_horse_settings AS s (club_id, enabled, max_horses, max_chips, enabled_at, updated_by)
    VALUES (p_club_id, true, p_max_horses, p_max_chips, clock_timestamp(), v_me)
    ON CONFLICT (club_id) DO UPDATE SET enabled = true, max_horses = EXCLUDED.max_horses, max_chips = EXCLUDED.max_chips,
      enabled_at = CASE WHEN s.enabled THEN s.enabled_at ELSE EXCLUDED.enabled_at END,
      stopped_at = NULL, stopped_reason = NULL, waiting_for = NULL, waiting_at = NULL,
      updated_by = v_me, updated_at = clock_timestamp();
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
    INSERT INTO public.audit_trail (actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
    VALUES (v_me, public.fn_audit_actor_role(p_club_id, v_me), 'update_club_settings', 'club', p_club_id, p_club_id,
      jsonb_build_object('horses_enabled', coalesce(o.enabled, false), 'horses_max', o.max_horses, 'horses_max_chips', o.max_chips),
      jsonb_build_object('horses_enabled', n.enabled, 'horses_max', n.max_horses, 'horses_max_chips', n.max_chips));
  END IF;
  RETURN smarter_private.club_horses_state(p_club_id);
END
$function$;

-- ARRIVALS, asked for by the engine's Horse floor. One Horse per club per call, to a table where a person is waiting
-- or playing, at a person's pace; the same call gives chairs back when people need them. Horse choice: p_candidates
-- in the engine's order (on duty, not playing), or the cash roster when none are named; always idle, with nothing
-- booked, and a Horse that has been to this club before first.
CREATE FUNCTION public.fn_club_horses_arrive(p_candidates uuid[] DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' SET lock_timeout TO '100ms'
AS $function$
DECLARE
  v_start timestamptz := clock_timestamp();
  s record;
  t record;
  h record;
  v_people record;
  v_taken integer;
  v_held integer;
  v_waiting integer;
  v_open integer;
  v_last timestamptz;
  v_amount numeric;
  v_seat integer;
  v_scope text;
  v_need text;
  v_done boolean;
  v_err text;
  v_seated jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_club_horses_arrive is service-only' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen()
     OR NOT pg_try_advisory_xact_lock(hashtextextended('club-horses-arrive', 0)) THEN
    RETURN jsonb_build_object('seated', v_seated, 'refused', v_refused, 'held', true);
  END IF;

  FOR s IN SELECT x.club_id, x.enabled, x.max_horses, smarter_private.club_horses_refusal(x.club_id) AS refusal
             FROM smarter_private.club_horse_settings x
            WHERE x.enabled OR EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                    LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
                   WHERE v.club_id = x.club_id AND (v.status = 'open' OR m.membership_lifecycle_status = 'active'))
            ORDER BY x.enabled, random()
  LOOP
    -- What this call touches is held to its end, so the call is short. The order is drawn afresh each time, so a club it
    -- did not reach is reached soon.
    EXIT WHEN clock_timestamp() > v_start + interval '400 milliseconds';
    BEGIN
      IF NOT s.enabled OR s.refusal IS NOT NULL THEN
        PERFORM smarter_private.club_horses_stop(s.club_id, CASE WHEN s.enabled THEN 'club' ELSE 'owner' END);
        CONTINUE;
      END IF;
      PERFORM smarter_private.club_horses_end_memberships(s.club_id);
      -- A table whose people have gone, or only sit out: whatever was busy when they left is asked again here.
      FOR t IN SELECT DISTINCT ts.table_id AS id FROM smarter_private.club_horse_visits v
                 JOIN public.table_seats ts ON ts.user_id = v.horse_id AND ts.left_at IS NULL AND NOT coalesce(ts.leave_pending, false)
                WHERE v.club_id = s.club_id AND v.status = 'open' ORDER BY 1 LOOP
        IF (SELECT p.active FROM smarter_private.club_horse_people(t.id) p) = 0 THEN
          PERFORM 1 FROM public.tables WHERE id = t.id FOR NO KEY UPDATE SKIP LOCKED;
          IF FOUND THEN PERFORM smarter_private.club_horses_follow_people(t.id); END IF;
        END IF;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'error', left(SQLERRM, 200));
      CONTINUE;
    END;
    v_done := false;
    v_need := NULL;
    FOR t IN
      SELECT tb.id, tb.cluster_id, tb.max_players, tb.max_buy_in, tb.big_blind FROM public.tables tb
        LEFT JOIN public.cash_games g ON g.id = tb.cluster_id
       WHERE tb.club_id = s.club_id AND tb.union_id IS NULL AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins, false)
         AND NOT coalesce(tb.is_deleted, false) AND NOT coalesce(tb.is_template, false) AND NOT coalesce(tb.is_private, false)
         AND NOT coalesce(tb.buy_in_authorization, false) AND tb.status IN ('waiting', 'running', 'active')
         AND coalesce(tb.lifecycle, 'live') NOT IN ('closed', 'closing', 'breaking')
         -- A Lightning pool deals hands at tables its people are not at, so it could deal one to Horses alone.
         AND NOT coalesce(g.lightning_enabled, false)
         AND public.fn_horse_cash_game_allowed(tb.game_variant, tb.small_blind, tb.big_blind, tb.tournament_id)
         AND EXISTS (SELECT 1 FROM public.table_seats ts LEFT JOIN public.profiles p ON p.id = ts.user_id
                      WHERE ts.table_id = tb.id AND ts.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
       ORDER BY (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL), tb.id
    LOOP
      -- Read first, with no lock: a table nothing is done to is never held.
      SELECT p.active, p.present INTO v_people FROM smarter_private.club_horse_people(t.id) p;
      SELECT count(*) INTO v_taken FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL;
      SELECT count(*) FILTER (WHERE w.status = 'notified'), count(*) INTO v_held, v_waiting
        FROM public.table_waitlist w LEFT JOIN public.profiles p ON p.id = w.user_id
       WHERE w.table_id = t.id AND p.is_horse IS DISTINCT FROM true
         AND (w.status = 'waiting' OR (w.status = 'notified' AND coalesce(w.hold_expires_at, w.notified_at + interval '60 seconds') > now()));
      IF t.cluster_id IS NOT NULL THEN
        v_waiting := v_waiting + (SELECT count(*) FROM public.cash_game_waitlist q LEFT JOIN public.profiles p ON p.id = q.user_id
                                   WHERE q.game_id = t.cluster_id AND q.status = 'waiting' AND p.is_horse IS DISTINCT FROM true);
      END IF;
      -- A CHAIR FOR A PERSON. One chair stays open wherever the table has three or more, and a waiting person always
      -- has one coming: the newest Horse gives its own up when its hand ends.
      IF (v_waiting > 0 OR coalesce(t.max_players, 9) > 2) AND v_taken + v_held >= coalesce(t.max_players, 9) THEN
        IF NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL AND ts.leave_pending) THEN
          PERFORM smarter_private.club_horses_send_home(s.club_id, t.id, 1);
        END IF;
        CONTINUE;
      END IF;
      CONTINUE WHEN v_done OR v_people.active = 0 OR v_waiting > 0
        OR (coalesce(t.max_players, 9) > 2 AND v_taken + v_held + 1 >= t.max_players);
      SELECT count(*) INTO v_open FROM smarter_private.club_horse_visits v WHERE v.club_id = s.club_id AND v.status = 'open';
      CONTINUE WHEN v_open >= s.max_horses;
      -- PACE. The first Horse 40 to 90 seconds after the person sat; each next one 2 to 4 minutes after the last.
      SELECT max(v.opened_at) INTO v_last FROM smarter_private.club_horse_visits v WHERE v.table_id = t.id;
      CONTINUE WHEN (SELECT min(ts.joined_at) FROM public.table_seats ts LEFT JOIN public.profiles p ON p.id = ts.user_id
                      WHERE ts.table_id = t.id AND ts.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
                    > clock_timestamp() - make_interval(secs => 40 + (hashtextextended(t.id::text, 7) & 2147483647) % 51);
      CONTINUE WHEN v_last > clock_timestamp() - make_interval(secs => 120 + (hashtextextended(t.id::text || v_last::text, 7) & 2147483647) % 121);
      -- Every Horse brings the table's most, as it does everywhere else.
      v_amount := round(coalesce(nullif(t.max_buy_in, 0), t.big_blind * 200), 2);
      IF NOT smarter_private.club_horse_may_borrow(s.club_id, v_amount) THEN v_need := 'limit'; CONTINUE; END IF;
      IF (SELECT coalesce(c.chip_treasury, 0) FROM public.clubs c WHERE c.id = s.club_id) < v_amount THEN v_need := 'bank'; CONTINUE; END IF;
      v_need := 'horse';
      v_scope := public.fn_cash_game_scope_of_table(t.id);
      FOR h IN
        SELECT r.horse_id FROM public.ca_horse_active_roster r
          JOIN public.profiles p ON p.id = r.horse_id AND p.is_horse AND coalesce(p.status, 'active') = 'active'
           AND coalesce(p.horse_status, 'available') <> 'disabled'
          JOIN public.ca_horse_fleet_register f ON f.horse_id = r.horse_id AND f.retired_at IS NULL
         WHERE (p_candidates IS NULL OR r.horse_id = ANY (p_candidates))
           AND NOT EXISTS (SELECT 1 FROM public.table_seats x WHERE x.user_id = r.horse_id AND x.left_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp JOIN public.tournaments tr ON tr.id = tp.tournament_id
                            WHERE tp.user_id = r.horse_id AND tp.status IN ('registered', 'playing')
                              AND upper(coalesce(tr.status::text, '')) NOT IN ('COMPLETING', 'COMPLETED', 'CANCELLED'))
           AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.status = 'open')
           AND NOT EXISTS (SELECT 1 FROM public.cash_rejoin_constraints k WHERE k.player_id = r.horse_id AND k.game_scope = v_scope AND k.expires_at > now())
         ORDER BY EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.horse_id = r.horse_id AND v.club_id = s.club_id) DESC,
                  array_position(p_candidates, r.horse_id),
                  md5(r.horse_id::text || s.club_id::text || current_date::text)
         LIMIT 3
      LOOP
        SELECT g INTO v_seat FROM generate_series(1, coalesce(t.max_players, 9)) g
         WHERE NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.seat_number = g AND ts.left_at IS NULL)
         ORDER BY md5(g::text || h.horse_id::text) LIMIT 1;
        EXIT WHEN v_seat IS NULL;
        -- The chair lock every buyer takes, then the table, then the setting and the bank. Somebody else there: next time.
        v_need := NULL;
        EXIT WHEN NOT pg_try_advisory_xact_lock(hashtextextended('table_seat:' || t.id::text, 0));
        PERFORM 1 FROM public.tables WHERE id = t.id FOR NO KEY UPDATE SKIP LOCKED;
        EXIT WHEN NOT FOUND;
        v_need := 'horse';
        -- LENT AND SEATED TOGETHER, OR NOT AT ALL.
        BEGIN
          PERFORM smarter_private.club_horse_lend(s.club_id, h.horse_id, t.id, v_amount);
          PERFORM public.atomic_table_buyin(h.horse_id, t.id, v_seat, v_amount, false, s.club_id, gen_random_uuid());
          v_done := true;
          v_need := NULL;
          v_seated := v_seated || jsonb_build_object('club_id', s.club_id, 'table_id', t.id, 'cluster_id', t.cluster_id,
            'horse_id', h.horse_id, 'seat_number', v_seat, 'buy_in', v_amount);
          EXIT;
        EXCEPTION WHEN OTHERS THEN
          v_err := SQLERRM;
          v_refused := v_refused || jsonb_build_object('club_id', s.club_id, 'table_id', t.id, 'horse_id', h.horse_id, 'error', left(v_err, 200));
          -- Chips the bank is holding for open Diamond Spins rounds are not the bank's to lend.
          IF v_err ~ 'Reserved For Open Game Rounds' THEN v_need := 'bank'; EXIT; END IF;
          -- A pace or a busy lock is the table's answer, not this Horse's: nobody else is tried this time.
          IF v_err ~ 'paced|busy|CLUB_HORSE_|lock timeout' THEN v_need := NULL; EXIT; END IF;
        END;
      END LOOP;
    END LOOP;
    IF v_done OR v_need IS NOT NULL THEN
      UPDATE smarter_private.club_horse_settings SET waiting_for = v_need, waiting_at = CASE WHEN v_need IS NOT NULL THEN clock_timestamp() END
       WHERE club_id = s.club_id AND (waiting_for IS DISTINCT FROM v_need OR v_need IS NOT NULL);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('seated', v_seated, 'refused', v_refused);
END
$function$;

-- A CLUB ASKS TO JOIN A UNION: its Horses go home first, by themselves.
CREATE FUNCTION smarter_private.club_horses_stop_on_application()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF lower(coalesce(NEW.status, '')) = 'pending' AND NEW.club_id IS NOT NULL THEN
    PERFORM smarter_private.club_horses_stop(NEW.club_id, 'union');
  END IF;
  RETURN NULL;
END
$function$;
CREATE TRIGGER club_horses_stop_on_application AFTER INSERT OR UPDATE OF status ON public.union_applications
  FOR EACH ROW EXECUTE FUNCTION smarter_private.club_horses_stop_on_application();

CREATE OR REPLACE FUNCTION public.fn_ca_horse_club_refusal(p_horse uuid, p_host uuid, p_wallet uuid, p_membership boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_phase text := public.fn_ca_horse_split_phase(); v_home uuid;
BEGIN
  IF v_phase = 'inactive' THEN RETURN NULL; END IF;
  -- The platform arena is not a club; its entitlement rules govern it (20261102191900).
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_host AND coalesce(c.is_platform, false)) THEN RETURN NULL; END IF;
  IF v_phase IN ('draining','executing') THEN
    -- The operation itself writes memberships (departures) under its own flag.
    IF coalesce(current_setting('app.horse_club_split_operation', true), '') <> '' THEN RETURN NULL; END IF;
    RETURN 'HORSE_CLUB_SPLIT_IN_PROGRESS: Horses Are Paused While Their Clubs Are Reassigned';
  END IF;
  -- A CLUB OUTSIDE EVERY UNION BORROWS HORSES (owner order, 2027-01-01): while it is on loan, a Horse is a member
  -- of that club too, and plays there only with that club's chips.
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_host AND c.union_id IS NULL AND NOT coalesce(c.is_union, false)) THEN
    IF smarter_private.club_horse_lent(p_host, p_horse) AND (p_wallet IS NULL OR p_wallet = p_host) THEN RETURN NULL; END IF;
  END IF;
  v_home := public.fn_ca_horse_assigned_club(p_horse);
  IF v_home IS NULL THEN
    RETURN 'HORSE_HAS_NO_ASSIGNED_CLUB: This Horse Is Not On The Club Manifest';
  END IF;
  IF p_host = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN
    RETURN 'HORSE_NOT_ADMITTED_TO_KINGS_CLUB: Kings Club Has No Horses';
  END IF;
  IF p_membership THEN
    IF p_host IS DISTINCT FROM v_home THEN
      RETURN 'HORSE_ONE_CLUB_ONLY: A Horse Belongs Only To Its Assigned Club';
    END IF;
  ELSIF p_host IS DISTINCT FROM v_home
     AND NOT EXISTS (SELECT 1 FROM public.clubs u
                       JOIN public.union_clubs uc ON uc.union_id = u.union_id AND uc.club_id = v_home
                      WHERE u.id = p_host AND coalesce(u.is_union, false)) THEN
    RETURN 'HORSE_ONE_CLUB_ONLY: A Horse Plays Only In Its Assigned Club Or Its Union';
  END IF;
  IF p_wallet IS NOT NULL AND p_wallet IS DISTINCT FROM v_home THEN
    RETURN 'HORSE_ONE_CLUB_ONLY: A Horse Is Funded Only From Its Assigned Club';
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.club_bank_emptying_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_reason text;
  b jsonb;
  v_others numeric;
  v_rakeback numeric;
  v_commission numeric;
BEGIN
  -- Chips out with the club's Horses come back to this bank, so it is not empty while they are out (owner order, 2027-01-01).
  IF EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
              WHERE v.club_id = p_club_id AND (v.status = 'open' OR m.chip_balance > 0 OR m.promo_balance > 0)) THEN
    RETURN 'Your Horses Still Have Chips From The Bank. Turn Horses Off, Then Try Again In A Minute.';
  END IF;
  IF public.fn_club_settlement_frozen(p_club_id) THEN
    RETURN 'This Week''s Accounting Is Being Closed. Try Again When It Is Done.';
  END IF;
  -- Nobody else may hold or be owed anything here: the same questions as closing the club.
  v_reason := smarter_private.played_club_close_reason(p_club_id);
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;
  -- And everything a union join counts that is not the club's own.
  b := public.fn_club_union_join_blockers(p_club_id);
  v_others := (b->>'total')::numeric - (b->>'club_treasury')::numeric - (b->>'club_promo')::numeric
            - (b->>'bbj_pool')::numeric - (b->>'spins_pool')::numeric - (b->>'insurance_bank')::numeric
            + (b->>'old_wallet_insurance')::numeric;
  IF (b->>'hands_settling')::int > 0 OR v_others <> (b->>'other_stores')::numeric + (b->>'old_wallet_insurance')::numeric THEN
    RETURN b->'steps'->>0;
  END IF;
  IF v_others <> 0 THEN
    RETURN format('%s Chips Are In An Old Club Wallet That This Page Cannot Empty. Ask Support To Move Them First.',
                  to_char(v_others, 'FM999,999,999,990.00'));
  END IF;
  -- What the club owes and has not paid. It is paid from this bank, so an empty bank could never pay it.
  SELECT COALESCE(sum(r.rakeback_amount), 0) INTO v_rakeback
    FROM public.rakeback_periods r
   WHERE r.club_id = p_club_id AND COALESCE(r.status, 'pending') NOT IN ('paid', 'closed') AND r.rakeback_amount > 0;
  SELECT COALESCE(sum(a.amount), 0) INTO v_commission
    FROM public.agent_commissions_unsettled a WHERE a.club_id = p_club_id;
  IF v_rakeback > 0 OR v_commission > 0 THEN
    RETURN format('You Still Owe %s. They Are Paid After The Week Closes On Monday. Empty The Bank After That.',
      concat_ws(' And ',
        CASE WHEN v_rakeback > 0 THEN to_char(v_rakeback, 'FM999,999,999,990.00') || ' Chips In Rakeback To Your Players' END,
        CASE WHEN v_commission > 0 THEN to_char(v_commission, 'FM999,999,999,990.00') || ' Chips In Commission To Your Agents' END));
  END IF;
  -- A week with rake in it is not over until its own close has run, whatever it turns out to owe.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT s.earned_at AS at FROM public.accounting_cash_rake_sources s
       WHERE s.club_id = p_club_id AND s.coordinator_union_id IS NULL
      UNION ALL
      SELECT r.recognized_at FROM public.accounting_tournament_fee_sources s
        JOIN public.accounting_tournament_recognized_sources r ON r.source_id = s.id AND r.disposition = 'earned'
       WHERE s.club_id = p_club_id AND s.coordinator_union_id IS NULL
    ) rake
     WHERE public.fn_ca_launch_accounting_accepts(p_club_id, rake.at)
       AND NOT EXISTS (SELECT 1 FROM public.accounting_routed_settlement_runs w
                        WHERE w.standalone_club_id = p_club_id AND w.completed_at IS NOT NULL
                          AND rake.at >= w.period_start AND rake.at < w.period_end)) THEN
    RETURN 'This Club Took Rake In A Week That Is Not Paid Out Yet. It Closes On Monday. Empty The Bank After That.';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_members_bot_follows_horse()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.is_bot := coalesce(
    (SELECT p.is_horse FROM public.profiles p WHERE p.id = NEW.user_id),
    false)
    -- A Horse a club outside a union has borrowed (owner order, 2027-01-01) is that club's own member. The flag marks the
    -- platform's Horses in the platform's clubs, and club_members_bot_house_only allows it nowhere else.
    AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = NEW.club_id AND v.horse_id = NEW.user_id);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_bot_flag_disagreement()
 RETURNS TABLE(memberships bigint, chips_held numeric, horses_mislabelled_human bigint, humans_mislabelled_bot bigint, note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT count(*) FILTER (WHERE coalesce(p.is_horse,false) <> coalesce(cm.is_bot,false)),
         round(coalesce(sum(cm.chip_balance) FILTER (
           WHERE coalesce(p.is_horse,false) <> coalesce(cm.is_bot,false)), 0)::numeric, 2),
         count(*) FILTER (WHERE coalesce(p.is_horse,false) AND NOT coalesce(cm.is_bot,false)),
         count(*) FILTER (WHERE NOT coalesce(p.is_horse,false) AND coalesce(cm.is_bot,false)),
         'profiles.is_horse is authoritative. Any segmentation using club_members.is_bot '
         || 'miscounts by this many memberships.'
  FROM public.club_members cm
  JOIN public.profiles p ON p.id = cm.user_id
  -- A borrowed Horse's membership carries no flag, by design (fn_club_members_bot_follows_horse).
  WHERE NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = cm.club_id AND v.horse_id = cm.user_id);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_reject_automated_user_club_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_id uuid;
  v_user_id uuid;
  v_automated boolean := false;
  v_is_horse boolean := false;
  v_refusal text;
  v_tournament_seat boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'club_members' THEN
    v_club_id := NEW.club_id;
    v_user_id := NEW.user_id;
    v_automated := COALESCE(NEW.is_bot, false);
  ELSIF TG_TABLE_NAME = 'agents' THEN
    v_club_id := NEW.club_id;
    v_user_id := NEW.user_id;
  ELSIF TG_TABLE_NAME = 'table_seats' THEN
    -- A historical/departed seat remains immutable evidence. Only a live seat
    -- can put an automated player back onto a user-created club table.
    IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;
    SELECT t.club_id, t.tournament_id IS NOT NULL INTO v_club_id, v_tournament_seat FROM public.tables t WHERE t.id = NEW.table_id;
    v_user_id := NEW.user_id;
  ELSIF TG_TABLE_NAME = 'tournament_players' THEN
    SELECT t.club_id INTO v_club_id
      FROM public.tournaments t WHERE t.id = NEW.tournament_id;
    v_user_id := NEW.user_id;
  ELSE
    RAISE EXCEPTION 'Unsupported Automated-Club Guard Table: %', TG_TABLE_NAME;
  END IF;

  v_is_horse := COALESCE(
    (SELECT p.is_horse FROM public.profiles p WHERE p.id = v_user_id), false
  );
  v_automated := v_automated OR v_is_horse;

  -- A Horse this club has borrowed (owner order, 2027-01-01) may hold its membership and a cash chair here. Nothing
  -- else: no agent record and no tournament entry. Asked only where the answer was always no.
  IF v_automated AND NOT public.fn_ca_house_board_allows_automation(v_club_id) THEN
    IF v_is_horse AND TG_TABLE_NAME IN ('club_members', 'table_seats') AND NOT v_tournament_seat THEN
      v_automated := NOT smarter_private.club_horse_lent(v_club_id, v_user_id);
    END IF;
  ELSE
    v_automated := false;
  END IF;
  IF v_automated THEN
    RAISE EXCEPTION 'AUTOMATED_PLAYER_HOUSE_BOARD_ONLY: Automated Players Cannot Enter A User-Created Club'
      USING ERRCODE = '42501';
  END IF;

  -- HORSES BELONG TO ONE ASSIGNED CLUB (20261102141229). Agents rows follow
  -- their membership; a departed membership update (lifecycle) is judged by
  -- fn_guard_membership_lifecycle_write instead.
  -- A tournament seat belongs to an entry that was admitted when it was made;
  -- the event seats, moves and re-seats it in any phase (20261102191900).
  IF v_is_horse AND TG_TABLE_NAME <> 'agents' AND NOT v_tournament_seat THEN
    v_refusal := public.fn_ca_horse_club_refusal(
      v_user_id, v_club_id,
      CASE WHEN TG_TABLE_NAME = 'tournament_players' THEN NEW.club_id END,
      TG_TABLE_NAME = 'club_members');
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_return_now(p_club uuid, p_user uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_op constant uuid := '5b11c1b0-2026-1102-0000-000000000001';
  c_keys constant text[] := ARRAY['app.ledger_category', 'app.ledger_counterparty',
    'app.ledger_counterparty_entity', 'app.ledger_counterparty_label', 'app.ledger_settlement',
    'app.ledger_idempotency_key', 'app.ledger_correlation', 'app.ledger_autoskip_clubs',
    'app.ledger_autoskip_club_members'];
  v_amount numeric;
  v_status text;
  v_saved text[] := ARRAY[]::text[];
  v_key uuid;
  v_bank_before numeric;
  v_bank_after numeric;
  v_after numeric;
  i integer;
BEGIN
  -- A Horse a club borrowed (owner order, 2027-01-01) has its own way home; this is also how the table's next step
  -- finishes a return that met a busy bank inside a hand.
  IF EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = p_club AND v.horse_id = p_user) THEN
    RETURN smarter_private.club_horse_bank(p_club, p_user);
  END IF;
  SELECT coalesce(m.chip_balance, 0), m.membership_lifecycle_status INTO v_amount, v_status
    FROM public.club_members m WHERE m.club_id = p_club AND m.user_id = p_user FOR NO KEY UPDATE NOWAIT;
  IF NOT FOUND OR v_amount <= 0 OR v_status IS DISTINCT FROM 'departed' THEN
    RETURN 0;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_horse_club_split_receipts d
                  WHERE d.operation_id = c_op AND d.kind = 'departed'
                    AND d.horse_id = p_user AND d.club_id = p_club)
     OR public.fn_ca_horse_assigned_club(p_user) IS NOT DISTINCT FROM p_club THEN
    RETURN 0;
  END IF;

  FOR i IN 1 .. array_length(c_keys, 1) LOOP
    v_saved := v_saved || coalesce(current_setting(c_keys[i], true), '');
  END LOOP;

  v_key := md5('horse-split-late-return:' || p_club::text || ':' || p_user::text || ':'
               || txid_current()::text || ':' || clock_timestamp()::text || ':' || v_amount::text)::uuid;
  SELECT coalesce(c.chip_treasury, 0) INTO v_bank_before FROM public.clubs c WHERE c.id = p_club FOR NO KEY UPDATE NOWAIT;
  IF v_bank_before IS NULL THEN RAISE EXCEPTION 'horse_split_late_return_club_missing %', p_club; END IF;
  PERFORM public.fn_ca_declare_ledger('club_bank_claim', 'club_treasury', p_club, NULL,
    'club_bank_claim:' || v_key::text, ARRAY['clubs']);
  PERFORM set_config('app.ledger_correlation', v_key::text, true);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  UPDATE public.club_members SET chip_balance = coalesce(chip_balance, 0) - v_amount, updated_at = now()
   WHERE club_id = p_club AND user_id = p_user RETURNING chip_balance INTO v_after;
  IF v_after IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'horse_split_late_return_balance_moved % % %', p_club, p_user, v_after;
  END IF;
  UPDATE public.clubs SET chip_treasury = coalesce(chip_treasury, 0) + v_amount, updated_at = now()
   WHERE id = p_club RETURNING chip_treasury INTO v_bank_after;
  PERFORM set_config('app.ledger_autoskip_clubs', '', true);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  INSERT INTO public.chip_transactions(club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
  VALUES (p_club, p_user, NULL, v_amount, 'club_bank_claim',
          'Horse Club Split: Late Prize Returned To The Club Bank (Dan, 2026-11-03)',
          jsonb_build_object('op_id', v_key, 'operation', 'horse-club-split-20261102', 'operation_id', c_op,
            'leg', 'late_return', 'actor', 'horse_club_split_late_return',
            'source', 'player_wallet', 'destination', 'club_bank',
            'bank_before', v_bank_before, 'bank_after', v_bank_after,
            'holder_balance_before', v_amount, 'holder_balance_after', v_after),
          v_bank_after);
  INSERT INTO public.ca_horse_club_split_late_returns(club_id, horse_id, amount, op_id, bank_before, bank_after)
  VALUES (p_club, p_user, v_amount, v_key, v_bank_before, v_bank_after);

  FOR i IN 1 .. array_length(c_keys, 1) LOOP
    PERFORM set_config(c_keys[i], v_saved[i], true);
  END LOOP;
  RETURN v_amount;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_return_late_credit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_deadline timestamptz := clock_timestamp() + interval '200 milliseconds';
  v_table uuid;
  v_state text;
  v_message text;
  v_busy boolean;
BEGIN
  IF coalesce(NEW.chip_balance, 0) <= 0 OR NEW.membership_lifecycle_status IS DISTINCT FROM 'departed' THEN
    RETURN NULL;
  END IF;
  -- A BORROWED HORSE'S LATE CREDIT REACHES THE BANK WITH THE CREDIT OR NOT AT ALL (owner order, 2027-01-01). Outside
  -- a hand it waits a few seconds for the bank, then the payment is refused whole and its payer asks again.
  IF EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = NEW.club_id AND v.horse_id = NEW.user_id) THEN
    PERFORM smarter_private.club_horse_goes_home(NEW.club_id, NEW.user_id, interval '5 seconds');
    RETURN NULL;
  END IF;
  -- A HAND NEVER WAITS ON THE CLUB BANK (20261118161644). The return takes the
  -- bank NOWAIT. Inside a hand a busy bank stores it for the table's own
  -- post-commit continuation (fn_ca_bank_pending_wallet_returns): it is banked
  -- by the next pass and never strands. Outside a hand it retries for the
  -- 200 ms it always waited, then keeps its designed fallback.
  LOOP
    v_busy := false;
    BEGIN
      PERFORM public.fn_ca_horse_split_return_now(NEW.club_id, NEW.user_id);
      RETURN NULL;
    EXCEPTION
      WHEN lock_not_available THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
        v_busy := true;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    END;
    EXIT WHEN NOT v_busy;
    v_table := public.fn_ca_hand_context_table();
    IF v_table IS NOT NULL THEN
      INSERT INTO public.hand_wallet_return_pending (table_id, club_id, user_id, kind)
      VALUES (v_table, NEW.club_id, NEW.user_id, 'horse_split_late_credit')
      ON CONFLICT DO NOTHING;
      RETURN NULL;
    END IF;
    EXIT WHEN clock_timestamp() >= v_deadline;
    PERFORM pg_sleep(0.02);
  END LOOP;
  -- Everything the return wrote rolled back with its subtransaction: the
  -- credit stays on the record and fn_ca_horse_club_split_late_claims
  -- returns it later (the 2026-11-03 design, unchanged outside a hand).
  BEGIN
    INSERT INTO public.financial_alerts(severity, source, message, context)
    VALUES ('warning', 'horse_split.late_return_deferred',
            'A late prize on a split-departed horse record stayed on the record; the split late claim returns it after its events finish.',
            jsonb_build_object('club_id', NEW.club_id, 'horse_id', NEW.user_id, 'amount', NEW.chip_balance,
                               'sqlstate', v_state, 'error', v_message));
  EXCEPTION WHEN OTHERS THEN
    NULL; -- a note that cannot be written never blocks the payment it describes
  END;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(p_table_id uuid, p_user_id uuid, p_amount numeric, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_original_ledger uuid;
  v_club_id uuid;
  v_fund_club uuid;
  v_treasury numeric;
  v_new_stack numeric;
  v_wallet numeric;
  v_from_wallet numeric := 0;
  v_from_treasury numeric := 0;
  v_wallet_after numeric;
  v_prior public.chip_ledger;
  v_skip text := COALESCE(current_setting('app.ledger_autoskip_clubs', true), '');
  v_cat text;
  v_cp text;
  v_cpe text;
BEGIN
  IF p_table_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'table, user and positive amount required'
    );
  END IF;

  SELECT club_id
    INTO v_club_id
    FROM public.tables
   WHERE id = p_table_id;
  IF v_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'table has no club');
  END IF;

  -- THE CLUB THE SEAT REPRESENTS PAYS (lane E, 2026-09-11). A union table's
  -- tables.club_id is the union row, which holds no treasury; the seat was
  -- bought from a member club's wallet (table_seats.club_id) and that club is
  -- the one whose wallet and treasury reload it - the same club the cash-out
  -- credits.
  SELECT ts.club_id
    INTO v_fund_club
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   ORDER BY ts.joined_at DESC
   LIMIT 1;
  v_fund_club := COALESCE(v_fund_club, v_club_id);

  IF NOT public.fn_actor_can_manage_club_treasury(v_fund_club) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'not authorized to fund from club treasury'
    );
  END IF;

  IF p_op_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('horse_fund:' || p_op_id::text, 0)
    );
    -- A keyed call is answered once, whichever account paid it. The public
    -- door answers replays from its immutable receipt before it reaches this
    -- body; this is the money core's own second line.
    SELECT *
      INTO v_prior
      FROM public.chip_ledger
     WHERE idempotency_key = 'horse_fund:' || p_op_id::text;
    IF FOUND OR EXISTS (
      SELECT 1 FROM public.cash_participant_funding_receipts r
       WHERE r.operation_kind = 'addon'
         AND r.operation_key = 'horse_fund_wallet:' || p_op_id::text
    ) THEN
      IF v_prior.id IS NOT NULL AND (
         v_prior.table_id IS DISTINCT FROM p_table_id
         OR v_prior.club_id IS DISTINCT FROM v_fund_club
         OR COALESCE((v_prior.metadata->>'requested_amount')::numeric, v_prior.amount)
              IS DISTINCT FROM p_amount
         OR v_prior.metadata->>'user_id' IS DISTINCT FROM p_user_id::text
         OR v_prior.category IS DISTINCT FROM 'horse_funding'
         OR v_prior.from_type IS DISTINCT FROM 'club_treasury'
         OR v_prior.to_type IS DISTINCT FROM 'table_stack') THEN
        RAISE EXCEPTION 'Horse funding identity reused with different payload'
          USING ERRCODE = '22023';
      END IF;
      SELECT ts.stack INTO v_new_stack
        FROM public.table_seats ts
       WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
       LIMIT 1;
      RETURN jsonb_build_object(
        'success', true,
        'replayed', true,
        'op_id', p_op_id,
        'table_id', p_table_id,
        'user_id', p_user_id,
        'club_id', v_club_id,
        'treasury_club_id', v_fund_club,
        'amount', p_amount,
        'new_stack', COALESCE((v_prior.metadata->>'new_stack')::numeric, v_new_stack),
        'treasury_after', v_prior.metadata->'treasury_after'
      );
    END IF;
  END IF;

  /* A HORSE REBUYS FROM ITS OWN WALLET FIRST (2026-10-02). Its buy-in already
     left its club wallet and every cash-out lands back in that wallet, so the
     wallet is its roll - the same one horseRebuyAmount sizes this rebuy from.
     Until today every rebuy was paid by the club treasury instead, so the
     treasury paid for each bust and the winnings it funded cashed out to the
     horse's wallet: Deep Stack Society paid 104,403.00 in 879 rebuys in 24 h
     while its 416 horses held 5,491,527.72 in their wallets, and its treasury
     reached zero within a day. The wallet part goes through the same add-on
     door a human uses (CLAUDE.md 10.5); only a shortfall the wallet cannot
     cover is drawn from the treasury, as before. */
  SELECT GREATEST(COALESCE(cm.chip_balance, 0), 0)
    INTO v_wallet
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.club_id = v_fund_club;
  v_from_wallet := LEAST(COALESCE(v_wallet, 0), p_amount);
  v_from_treasury := p_amount - v_from_wallet;

  -- Lock order is unchanged: the treasury row before the seat, and only when
  -- the treasury actually pays.
  -- A BORROWED HORSE REBUYS INSIDE THE OWNER'S LIMIT (owner order, 2027-01-01). The club's setting row is locked
  -- before its bank, as the lending door locks them. Past the limit the bank has nothing more for this Horse.
  IF v_from_treasury > 0 AND EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = v_fund_club AND v.horse_id = p_user_id AND v.status = 'open')
     AND NOT smarter_private.club_horse_may_borrow(v_fund_club, v_from_treasury) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'insufficient club treasury',
      'reason', 'club_horse_limit',
      'needed', v_from_treasury,
      'wallet', v_from_wallet,
      'treasury_club_id', v_fund_club
    );
  END IF;

  IF v_from_treasury > 0 THEN
    SELECT COALESCE(chip_treasury, 0)
      INTO v_treasury
      FROM public.clubs
     WHERE id = v_fund_club
     FOR UPDATE; -- @lifecycle-exclusive-lock: the bank that pays this rebuy, as before
    IF v_treasury IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club not found');
    END IF;
    IF v_treasury < v_from_treasury THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'insufficient club treasury',
        'treasury', v_treasury,
        'needed', v_from_treasury,
        'wallet', v_from_wallet,
        'treasury_club_id', v_fund_club
      );
    END IF;
  END IF;

  PERFORM 1
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   FOR UPDATE; -- @lifecycle-exclusive-lock: the chair being paid, as before
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'no active seat for user at table'
    );
  END IF;

  /* ONE PURCHASE AT A TIME ACROSS EVERY RELOAD DOOR (20261129045324): never
     buy over an unresolved table_pending_addons row or a pending Lightning
     top-up intent on this seat (incident b1d02d32). Return deferred=true so
     the caller preserves the seat without double-funding or standing it up. */
  IF EXISTS (
    SELECT 1
      FROM public.table_pending_addons a
     WHERE a.table_id = p_table_id
       AND a.user_id = p_user_id
       AND a.resolved_at IS NULL
  ) OR EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.table_id = p_table_id
       AND i.user_id = p_user_id
       AND i.status = 'pending'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'pending_addon_in_flight'
    );
  END IF;

  /* DO NOT MUTATE A LIGHTNING ANCHOR STACK WHILE IN A LIVE HAND (2026-12-03):
     trg_table_seats_lightning_anchor_guard raises SQLSTATE PLT01
     (LIGHTNING_HAND_IN_PROGRESS) when atomic_table_addon or the treasury
     UPDATE writes table_seats.stack while this seat is in a live Lightning
     hand. Defer cleanly here so the outer door releases its purchase claim
     and wallets.ts avoids 3x retries and DB.horse_treasury_rebuy_unknown. */
  IF smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, p_user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'lightning_hand_in_progress'
    );
  END IF;

  IF v_from_wallet > 0 THEN
    v_cat := COALESCE(current_setting('app.ledger_category', true), '');
    v_cp := COALESCE(current_setting('app.ledger_counterparty', true), '');
    v_cpe := COALESCE(current_setting('app.ledger_counterparty_entity', true), '');
    -- The human add-on door: club wallet -> seat, its ledger leg, its wallet
    -- journal, the chip-continuity baseline and its funding receipt.
    v_wallet_after := public.atomic_table_addon_before_maintenance_announcement_gate(
      p_user_id, p_table_id, v_from_wallet, true,
      CASE WHEN p_op_id IS NULL THEN NULL ELSE 'horse_fund_wallet:' || p_op_id::text END
    );
    PERFORM set_config('app.ledger_category', v_cat, true);
    PERFORM set_config('app.ledger_counterparty', v_cp, true);
    PERFORM set_config('app.ledger_counterparty_entity', v_cpe, true);
  END IF;

  IF v_from_treasury > 0 THEN
    UPDATE public.table_seats
       SET stack = COALESCE(stack, 0) + v_from_treasury
     WHERE table_id = p_table_id
       AND user_id = p_user_id
       AND left_at IS NULL;

    PERFORM public.fn_cash_session_add_baseline(p_user_id, p_table_id, v_from_treasury);

    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs
       SET chip_treasury = COALESCE(chip_treasury, 0) - v_from_treasury,
           updated_at = NOW()
     WHERE id = v_fund_club;
    PERFORM set_config('app.ledger_autoskip_clubs', v_skip, true);
    IF EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = v_fund_club AND v.horse_id = p_user_id AND v.status = 'open') THEN
      PERFORM smarter_private.club_horse_borrowed(v_fund_club, p_user_id, v_from_treasury);
    END IF;
  END IF;

  SELECT ts.stack
    INTO v_new_stack
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL;

  IF v_from_treasury > 0 THEN
    INSERT INTO public.chip_transactions (
      id,
      club_id,
      from_user_id,
      to_user_id,
      amount,
      transaction_type,
      notes,
      balance_after,
      created_at
    ) VALUES (
      gen_random_uuid(),
      v_fund_club,
      NULL,
      p_user_id,
      v_from_treasury,
      'horse_treasury_funding',
      CASE WHEN v_from_wallet > 0
           THEN 'Horse rebuy shortfall funded from club treasury (wallet paid '
                || v_from_wallet::text || ')'
           ELSE 'Horse buy-in/rebuy funded from club treasury' END,
      v_treasury - v_from_treasury,
      NOW()
    );

    BEGIN
      INSERT INTO public.chip_ledger (
        performed_by,
        from_type,
        from_entity_id,
        to_type,
        to_entity_id,
        amount,
        category,
        club_id,
        table_id,
        description,
        idempotency_key,
        metadata
      ) VALUES (
        COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
        'club_treasury',
        v_fund_club,
        'table_stack',
        p_table_id,
        v_from_treasury,
        'horse_funding',
        v_fund_club,
        p_table_id,
        'Buy-in/rebuy shortfall funded from club treasury (fn_horse_fund_from_treasury) for '
          || p_user_id::text,
        CASE
          WHEN p_op_id IS NULL THEN NULL
          ELSE 'horse_fund:' || p_op_id::text
        END,
        jsonb_build_object(
          'user_id', p_user_id,
          'op_id', p_op_id,
          'door', 'fn_horse_fund_from_treasury',
          'table_club_id', v_club_id,
          'new_stack', v_new_stack,
          'treasury_after', v_treasury - v_from_treasury,
          'requested_amount', p_amount,
          'wallet_amount', v_from_wallet
        )
      ) RETURNING id INTO v_original_ledger;
      PERFORM public.fn_cash_record_original_funding('horse_funding',p_op_id::text,p_user_id,p_table_id,
        v_original_ledger,NULL,v_fund_club,v_from_treasury,v_treasury-v_from_treasury,NULL);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure aborts the entire chip movement. Bare RAISE preserves
      -- the original SQLSTATE, DETAIL, HINT and context for the caller's retry.
      RAISE;
    END;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'new_stack', v_new_stack,
    'treasury_after', CASE WHEN v_from_treasury > 0 THEN v_treasury - v_from_treasury END,
    'op_id', p_op_id,
    'table_id', p_table_id,
    'user_id', p_user_id,
    'club_id', v_club_id,
    'treasury_club_id', v_fund_club,
    'amount', p_amount,
    'wallet_amount', v_from_wallet,
    'treasury_amount', v_from_treasury,
    'wallet_after', v_wallet_after
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_seed_horses_to_floor(p_club_id uuid, p_floor numeric)
 RETURNS TABLE(horses_funded integer, chips_moved numeric, treasury_after numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_needed numeric;
    v_count  integer;
    v_bank   numeric;
    v_run    uuid;
    v_batch  jsonb;
BEGIN
    IF p_floor IS NULL OR p_floor <= 0 OR p_floor <> round(p_floor, 2) THEN
        RAISE EXCEPTION 'floor must be positive whole cents, got %', p_floor;
    END IF;
    IF EXISTS (SELECT 1 FROM smarter_private.club_horse_settings h WHERE h.club_id = p_club_id) THEN
        RAISE EXCEPTION 'CLUB_HORSE_OWN_DOOR: this club lends to its Horses one visit at a time, inside its owner''s limit';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('ca-horse-top-up'));

    -- ONE SNAPSHOT (2026-10-15): the club, then every horse wallet this call
    -- reads, locked before the first read.
    PERFORM 1 FROM public.clubs WHERE id = p_club_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'club % not found', p_club_id;
    END IF;
    SELECT r.id INTO v_run FROM smarter_private.horse_top_up_runs r WHERE r.club_id = p_club_id AND r.status = 'open';

    IF v_run IS NULL THEN
        PERFORM 1 FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse
         ORDER BY cm.user_id
           FOR NO KEY UPDATE OF cm;
        SELECT coalesce(chip_treasury, 0) INTO v_bank FROM public.clubs WHERE id = p_club_id;
        SELECT count(*), coalesce(sum(p_floor - cm.chip_balance), 0) INTO v_count, v_needed
          FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse AND cm.chip_balance < p_floor
           AND coalesce(cm.membership_lifecycle_status, 'active') = 'active';
        IF v_count = 0 THEN
            UPDATE public.operational_alert_events e SET status = 'resolved', last_received_at = clock_timestamp(),
               payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'no horse in the club is short')
             WHERE e.source = 'horse-top-up' AND e.status = 'firing' AND e.payload ->> 'club_id' = p_club_id::text;
            RETURN QUERY SELECT 0, 0::numeric, v_bank;
            RETURN;
        END IF;
        -- The bank covers the whole request or none of it is planned.
        IF v_bank < v_needed THEN
            RAISE EXCEPTION 'treasury % cannot cover % for % horses (floor %) - mint first', v_bank, v_needed, v_count, p_floor;
        END IF;
        INSERT INTO smarter_private.horse_top_up_runs (club_id, floor, horses_planned, chips_planned)
        VALUES (p_club_id, p_floor, v_count, v_needed) RETURNING id INTO v_run;
        INSERT INTO smarter_private.horse_top_up_items (run_id, user_id, amount)
        SELECT v_run, cm.user_id, p_floor - cm.chip_balance
          FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
         WHERE cm.club_id = p_club_id AND p.is_horse AND cm.chip_balance < p_floor
           AND coalesce(cm.membership_lifecycle_status, 'active') = 'active';
    END IF;

    v_batch := public.fn_horse_top_up_batch(v_run);
    RAISE NOTICE 'horse top-up run %: %', v_run, v_batch;
    -- What THIS call moved. The rest of the run is paid every five minutes.
    RETURN QUERY SELECT (v_batch ->> 'horses')::integer, (v_batch ->> 'chips')::numeric,
                        (SELECT c.chip_treasury FROM public.clubs c WHERE c.id = p_club_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_enforce_club_enters_union_empty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
BEGIN
  IF NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;

  -- A row that names the same club in the same union is a membership already accepted:
  -- a rate change, or the World Hub writing the same pair again after half a join.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.club_id IS NOT DISTINCT FROM OLD.club_id AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id THEN
      RETURN NEW;
    END IF;
  ELSE
    -- Held until this commits, so the membership cannot end while it is taken as read.
    PERFORM 1 FROM public.union_clubs uc
     WHERE uc.club_id = NEW.club_id AND uc.union_id = NEW.union_id FOR SHARE;
    IF FOUND THEN
      RETURN NEW;
    END IF;
  END IF;

  -- THE CLUB'S OWN LANE, BEFORE ANY ROW. The next step of a join cancels the games nobody has
  -- entered. Each cancellation took one event's lane and the second was refused inside the first
  -- (CANCELLATION_EVENT_AUTHORITY_INCOMPLETE), so a club with two waiting games could not join.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(NEW.club_id);

  -- Match the mint's row lock before checking the balances the union receives.
  -- @lifecycle-exclusive-lock: nothing may reach the club's balances between this check and the join.
  PERFORM 1 FROM public.clubs WHERE id = NEW.club_id FOR UPDATE;

  -- ONE WEEK, ONE BOOK. The rakeback book holds one row per player per week and
  -- refuses a week whose rake was recorded under two books, and that refusal stops
  -- the union's whole close. A club that took rake on its own this week joins
  -- once the week has turned.
  IF smarter_private.club_rake_recorded(NEW.club_id, NULL, public.fn_union_week_start(now()), 'infinity') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club has taken rake of its own this week and cannot join a union until the week turns.',
      HINT    = 'The accounting week turns Monday at 12:00 AM Pacific. Join after that, before the club deals a raked game.';
  END IF;

  -- CHIPS OUT WITH THE CLUB'S HORSES ARE THE CLUB'S OWN (owner order, 2027-01-01). Asking to join sent them home; the
  -- join waits for the last of them to bring its chips back to the bank.
  IF EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
               LEFT JOIN public.club_members m ON m.club_id = v.club_id AND m.user_id = v.horse_id
              WHERE v.club_id = NEW.club_id AND (v.status = 'open' OR m.chip_balance > 0 OR m.promo_balance > 0)) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This Club''s Horses Are Still Out With Its Chips.',
      HINT    = 'They Finish Their Hand And Bring Them Back To The Club Bank. Turn Horses Off In Club Settings, Then Try Again In A Minute.';
  END IF;

  b := public.fn_club_union_join_blockers(NEW.club_id);

  IF (b->>'is_empty')::boolean THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This Club Still Holds Chips And Cannot Join A Union Yet.',
    DETAIL  = format('It Must Hold None. It Holds %s.', to_char((b->>'total')::numeric, 'FM999,999,999,990.00')),
    HINT    = (SELECT string_agg(format('%s. %s', s.n, s.step), ' ' ORDER BY s.n)
                 FROM jsonb_array_elements_text(b->'steps') WITH ORDINALITY s(step, n));
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_close_played_club(p_club_id uuid, p_confirm_name text, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  c public.clubs%ROWTYPE;
  v_reason text;
  v_op uuid := gen_random_uuid();
  v_before numeric;
  v_bank numeric;
  v_wallet numeric;
  v_pool public.bbj_pools%ROWTYPE;
  v_jackpot numeric;
  v_spins numeric;
  v_after numeric;
  v_event uuid;
  v_events integer := 0;
  v_saved jsonb;
  v_result jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_club_id IS NULL OR NULLIF(btrim(COALESCE(p_confirm_name, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Confirm The Club Name');
  END IF;
  IF length(COALESCE(p_reason, '')) > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Reason Is Too Long');
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Platform Is On A Short Break. Try Again In A Few Minutes.');
  END IF;

  -- THE CLUB'S HORSES GO HOME FIRST (owner order, 2027-01-01), by themselves, when its owner asks to close it. Asked
  -- before any club lock, in the order their own cash-outs take.
  IF EXISTS (SELECT 1 FROM public.clubs o WHERE o.id = p_club_id AND o.owner_id = v_me
              AND btrim(o.name) = btrim(p_confirm_name) AND o.lifecycle_status = 'active')
     AND smarter_private.club_horses_stop(p_club_id, 'closing') > 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your Horses Are Finishing Their Hand And Bringing The Chips Back. Try Again In A Minute.');
  END IF;

  -- The order every club-wide money door takes: lane, cashier, spawns, club.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  PERFORM 1 FROM public.tournament_schedule_spawns sp
    JOIN public.tournament_schedules s ON s.id = sp.schedule_id
   WHERE s.club_id = p_club_id ORDER BY sp.id FOR UPDATE OF sp;
  -- @lifecycle-exclusive-lock: a player joining, sitting or registering now waits here and then meets a closed club.
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
  END IF;
  IF c.owner_id IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner Can Close This Club');
  END IF;
  IF btrim(p_confirm_name) IS DISTINCT FROM btrim(c.name) THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Club Name Confirmation Does Not Match');
  END IF;
  IF c.lifecycle_status = 'retired' THEN
    RETURN jsonb_build_object('success', true, 'already_retired', true, 'club_id', c.id, 'retired_at', c.retired_at);
  END IF;
  PERFORM 1 FROM public.club_members WHERE club_id = c.id ORDER BY user_id FOR UPDATE;
  PERFORM 1 FROM public.agents WHERE club_id = c.id ORDER BY id FOR UPDATE;
  v_reason := smarter_private.played_club_close_reason(c.id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_reason);
  END IF;
  v_before := (public.fn_club_retirement_impact(c.id) ->> 'wallet_chips')::numeric;

  -- Stop everything that makes new games, then cancel the ones nobody entered.
  UPDATE public.tournament_schedules SET active = false, updated_at = now() WHERE club_id = c.id AND active;
  UPDATE public.wheel_configs SET enabled = false, updated_at = now(), updated_by = v_me
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.diamond_game_configs SET enabled = false, updated_at = now(), updated_by = v_me
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.clubs SET spins_enabled = false, bbj_enabled = false, bbj_rake_enabled = false, updated_at = now()
   WHERE id = c.id;
  UPDATE public.spin_bonus_pools SET is_active = false, deactivated_at = now(), updated_at = now()
   WHERE club_id = c.id AND is_active;
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  UPDATE public.cash_games SET enabled = false, state = 'dormant', closed_at = COALESCE(closed_at, now()),
         closed_by = v_me, updated_at = now()
   WHERE club_id = c.id AND (enabled OR state <> 'dormant');
  FOR v_event IN
    SELECT t.id FROM public.tournaments t
     WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     ORDER BY t.id
  LOOP
    v_result := public.atomic_cancel_tournament(v_event, v_me);
    IF v_result ->> 'ok' IS DISTINCT FROM 'true' OR v_result ->> 'fully_settled' IS DISTINCT FROM 'true'
       OR v_result ->> 'status' IS DISTINCT FROM 'CANCELLED' THEN
      RAISE EXCEPTION 'CLOSE_CLUB: event % did not cancel: %', v_event, v_result USING ERRCODE = '55000';
    END IF;
    v_events := v_events + 1;
  END LOOP;
  UPDATE public.tables SET status = 'closed', current_players = 0, updated_at = now()
   WHERE club_id = c.id AND lower(COALESCE(status, '')) NOT IN ('closed', 'deleted');
  UPDATE public.managed_game_schedules ms SET status = 'cancelled', completed_at = now(),
         result = jsonb_build_object('ok', false, 'reason', 'club_closed')
   WHERE ms.status IN ('scheduled', 'executing')
     AND ((ms.game_kind = 'table' AND EXISTS (SELECT 1 FROM public.tables t WHERE t.id = ms.game_id AND t.club_id = c.id))
       OR (ms.game_kind = 'tournament' AND EXISTS (SELECT 1 FROM public.tournaments t WHERE t.id = ms.game_id AND t.club_id = c.id)));

  -- The Spins seed goes back to the bank through its own door, and the jackpot
  -- follows it. What play added to either stays the club's own until here.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = c.id) THEN
    PERFORM public.fn_spin_deactivate(c.id, v_me);
  END IF;
  SELECT * INTO v_pool FROM public.bbj_pools
   WHERE club_id = c.id AND union_id IS NULL AND COALESCE(status, 'active') <> 'retired' FOR UPDATE;
  IF v_pool.id IS NOT NULL THEN
    v_jackpot := COALESCE(v_pool.main_balance, 0) + COALESCE(v_pool.backup_balance, 0) + COALESCE(v_pool.promo_balance, 0);
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
    IF v_jackpot > 0 THEN
      PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool.id, NULL, NULL, ARRAY['bbj_pools']);
      PERFORM set_config('app.ledger_counterparty_label', 'bbj_pools.main_balance', true);
      v_after := public.fn_spin_move_owner_wallet(c.id, 'club', 'chip_treasury', v_jackpot);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'CLOSE_CLUB: the jackpot did not return to the bank' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner closed the club', v_after,
              jsonb_build_object('reason', 'played_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id,
                                 'bbj_main', COALESCE(v_pool.main_balance, 0), 'bbj_backup', COALESCE(v_pool.backup_balance, 0),
                                 'bbj_promo', COALESCE(v_pool.promo_balance, 0)));
    END IF;
    UPDATE public.bbj_pools SET main_balance = 0, backup_balance = 0, promo_balance = 0, status = 'retired', updated_at = now()
     WHERE id = v_pool.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  -- The welcome package is finished with here, so the door below is told it is done.
  UPDATE public.club_welcome_package_items SET retired_at = now(), reset_operation_id = v_op
   WHERE club_id = c.id AND retired_at IS NULL;
  IF EXISTS (SELECT 1 FROM public.club_welcome_package_receipts WHERE club_id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.club_welcome_reset_receipts r
                      WHERE r.club_id = c.id AND COALESCE((r.result ->> 'ok')::boolean, false)) THEN
    INSERT INTO public.club_welcome_reset_receipts (club_id, operation_id, actor_id, result)
    VALUES (c.id, v_op, v_me, jsonb_build_object('ok', true, 'replayed', false, 'club_id', c.id,
      'package_version', 'welcome-v1', 'operation_id', v_op, 'opening_grant_unwound', false,
      'reason', 'played_club_closed', 'completed_at', transaction_timestamp()));
  END IF;

  -- Everything left is the club's own. It leaves circulation, to the cent.
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-spins:' || c.id, NULL);
  SELECT COALESCE(sum(balance), 0) INTO v_spins FROM public.spin_bonus_pools WHERE club_id = c.id;
  IF v_spins <> 0 THEN
    UPDATE public.spin_bonus_pools SET balance = 0, seeded_amount = 0, updated_at = now() WHERE club_id = c.id;
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-wallet:' || c.id, NULL);
  SELECT COALESCE(sum(chip_balance), 0) INTO v_wallet FROM public.club_wallets WHERE club_id = c.id;
  IF v_wallet <> 0 THEN
    UPDATE public.club_wallets SET chip_balance = 0 WHERE club_id = c.id AND chip_balance <> 0;
  END IF;
  SELECT COALESCE(chip_treasury, 0) + COALESCE(chip_pool, 0) + COALESCE(promo_balance, 0) + COALESCE(insurance_balance, 0)
    INTO v_bank FROM public.clubs WHERE id = c.id;
  IF v_bank + v_spins + v_wallet IS DISTINCT FROM v_before OR v_bank < 0 THEN
    RAISE EXCEPTION 'CLOSE_CLUB: chips do not reconcile: had %, bank %, Spins %, wallet %', v_before, v_bank, v_spins, v_wallet
      USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-bank:' || c.id, NULL);
  IF COALESCE(c.chip_pool, 0) <> 0 THEN
    PERFORM set_config('app.bypass_wallet_guard', 'on', true);
  END IF;
  UPDATE public.clubs SET chip_treasury = 0, chip_pool = 0, promo_balance = 0, insurance_balance = 0, updated_at = now()
   WHERE id = c.id;
  PERFORM set_config('app.bypass_wallet_guard', '', true);
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  v_result := public.fn_retire_settled_club(c.id, c.name, COALESCE(NULLIF(btrim(p_reason), ''), 'Closed By Its Owner'));
  IF v_result ->> 'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'CLOSE_CLUB: the club door refused: %', v_result USING ERRCODE = '55000';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);
  RETURN v_result || jsonb_build_object('chips_retired', v_before, 'events_cancelled', v_events);
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.played_club_close_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c public.clubs%ROWTYPE;
  n bigint;
  v numeric;
BEGIN
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND OR c.lifecycle_status IS DISTINCT FROM 'active' THEN
    RETURN 'This Club Is Already Closed.';
  END IF;
  IF c.union_id IS NOT NULL OR COALESCE(c.is_union, false) OR COALESCE(c.is_platform, false)
     OR c.asset IS DISTINCT FROM 'chips'
     OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
     OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id OR uc.union_id = c.id) THEN
    RETURN 'Leave The Union Before Closing This Club.';
  END IF;

  -- A borrowed Horse is not in the way: closing sends it home first (fn_close_played_club).
  SELECT count(*) INTO n FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
   WHERE t.club_id = c.id AND s.left_at IS NULL AND NOT smarter_private.club_horse_lent(c.id, s.user_id);
  IF n > 0 THEN
    RETURN format('%s %s Still Seated. Close Their Tables First.', n, CASE n WHEN 1 THEN 'Player Is' ELSE 'Players Are' END);
  END IF;
  SELECT count(DISTINCT t.id) INTO n FROM public.tournaments t
    LEFT JOIN public.tournament_players p ON p.tournament_id = t.id
   WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     AND (p.id IS NOT NULL OR t.started_at IS NOT NULL
       OR upper(COALESCE(t.status::text, '')) IN ('RUNNING', 'BREAK', 'COMPLETING'));
  IF n > 0 THEN
    RETURN format('%s %s Players In. Finish Or Cancel %s First.', n,
      CASE n WHEN 1 THEN 'Tournament Has' ELSE 'Tournaments Have' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  IF EXISTS (SELECT 1 FROM public.hand_bank_obligation_pending o JOIN public.tables t ON t.id = o.table_id
                 WHERE t.club_id = c.id)
     OR EXISTS (SELECT 1 FROM public.cash_rake_pending o JOIN public.tables t ON t.id = o.table_id
                 WHERE t.club_id = c.id)
     OR EXISTS (SELECT 1 FROM public.hand_wallet_return_pending w WHERE w.club_id = c.id) THEN
    RETURN 'The Last Hand Is Still Being Settled. Try Again In A Minute.';
  END IF;

  SELECT count(*) INTO n FROM public.cashout_requests r
   WHERE r.club_id = c.id AND (r.status = 'pending' OR (r.status = 'approved' AND r.completed_at IS NULL));
  IF n > 0 THEN
    RETURN format('%s Cash %s Waiting. Approve Or Decline %s First.', n,
      CASE n WHEN 1 THEN 'Out Is' ELSE 'Outs Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  SELECT count(*) INTO n FROM public.chip_requests r WHERE r.club_id = c.id AND r.status = 'pending';
  IF n > 0 THEN
    RETURN format('%s Chip %s Waiting. Answer %s First.', n,
      CASE n WHEN 1 THEN 'Request Is' ELSE 'Requests Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  SELECT (SELECT COALESCE(sum(abs(COALESCE(m.credit_used, 0))), 0) FROM public.club_members m WHERE m.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(a.credit_used, 0))), 0) FROM public.agents a WHERE a.club_id = c.id) INTO v;
  IF v <> 0 OR EXISTS (SELECT 1 FROM public.credit_invoices i JOIN public.agents a ON a.id = i.agent_id
                        WHERE a.club_id = c.id AND lower(COALESCE(i.status::text, '')) IN ('pending', 'partial', 'overdue', 'disputed')) THEN
    RETURN 'Settle Every Open Credit Line First.';
  END IF;
  SELECT (SELECT COALESCE(sum(abs(COALESCE(m.chip_balance, 0)) + abs(COALESCE(m.held_chips, 0))
                            + abs(COALESCE(m.locked_chips, 0)) + abs(COALESCE(m.promo_balance, 0))), 0)
            FROM public.club_members m WHERE m.club_id = c.id AND NOT smarter_private.club_horse_lent(c.id, m.user_id))
       + (SELECT COALESCE(sum(abs(COALESCE(a.agent_wallet_balance, 0)) + abs(COALESCE(a.promo_wallet_balance, 0))), 0)
            FROM public.agents a WHERE a.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(h.amount, 0))), 0) FROM public.chip_escrow_holds h
           WHERE h.club_id = c.id AND h.status = 'held')
       + (SELECT COALESCE(sum(abs(COALESCE(e.amount, 0))), 0) FROM public.chip_escrow e
            JOIN public.cashout_requests r ON r.id = e.cashout_request_id
           WHERE r.club_id = c.id AND e.released_at IS NULL) INTO v;
  IF v <> 0 THEN
    RETURN format('Players, Agents Or You Still Hold %s Chips Here. Claim Them Back To The Club Bank First.',
      to_char(v, 'FM999,999,999,990.00'));
  END IF;
  SELECT count(*) INTO n FROM public.tournament_tickets k WHERE k.club_id = c.id AND k.status = 'issued';
  IF n > 0 THEN
    RETURN format('%s Tournament %s Still Unused. Cancel %s First.', n,
      CASE n WHEN 1 THEN 'Ticket Is' ELSE 'Tickets Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_diamond_wallets d WHERE d.club_id = c.id AND COALESCE(d.balance, 0) <> 0)
     OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = c.id AND COALESCE(m.diamonds, 0) <> 0) THEN
    RETURN 'Move Or Redeem The Diamonds Held In This Club First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.promo_vault_inventory i WHERE i.club_id = c.id AND COALESCE(i.quantity, 0) <> 0) THEN
    RETURN 'Give Out Or Return The Items In The Promo Vault First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.diamond_game_pools g WHERE g.host_id = c.id AND COALESCE(g.reserved_chips, 0) <> 0) THEN
    RETURN 'A Diamond Game Round Is Still Open. Try Again When It Ends.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_opening_setups o WHERE o.club_id = c.id AND COALESCE(o.leaderboard_seed_remaining, 0) <> 0) THEN
    RETURN 'Pay Out The Leaderboard Prize Money First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.settlement_periods s WHERE s.club_id = c.id
              AND lower(COALESCE(s.status::text, '')) IN ('open', 'processing', 'disputed')) THEN
    RETURN 'This Week''s Accounting Is Being Closed. Try Again When It Is Done.';
  END IF;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_require_explicit_club_membership_source()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_source text:=coalesce(current_setting('app.club_membership_source',true),''); admission jsonb;
BEGIN
 IF v_source='historical_rakeback_wallet' THEN
  admission:=smarter_private.historical_rakeback_wallet_admission(nullif(current_setting('app.historical_rakeback_period',true),'')::uuid,
   nullif(current_setting('app.historical_rakeback_certificate',true),'')::bigint,nullif(current_setting('app.historical_rakeback_start',true),'')::timestamptz,nullif(current_setting('app.historical_rakeback_end',true),'')::timestamptz);
  IF NEW.club_id IS DISTINCT FROM(admission->>'club_id')::uuid OR NEW.user_id IS DISTINCT FROM(admission->>'user_id')::uuid
  OR NEW.role IS DISTINCT FROM 'player' OR NEW.status IS DISTINCT FROM 'suspended' OR NEW.is_active IS DISTINCT FROM false
  OR NEW.membership_lifecycle_status IS DISTINCT FROM 'departed' OR NEW.departed_at IS NULL
  OR NEW.departure_reason IS DISTINCT FROM 'historical_rakeback:'||(admission->>'period_id')||':'||(admission->>'certificate_id')
  OR NEW.chip_balance IS DISTINCT FROM 0::numeric OR NEW.promo_balance IS DISTINCT FROM 0::numeric
  OR NEW.held_chips IS DISTINCT FROM 0::numeric OR NEW.locked_chips IS DISTINCT FROM 0
  OR NEW.credit_limit IS DISTINCT FROM 0::numeric OR NEW.credit_used IS DISTINCT FROM 0::numeric
  OR NEW.commission_rate IS DISTINCT FROM 0::numeric OR NEW.rakeback_rate IS DISTINCT FROM 0::numeric OR NEW.player_rakeback_pct IS DISTINCT FROM 0::numeric
  OR NEW.agent_id IS NOT NULL OR NEW.parent_agent_id IS NOT NULL
  THEN RAISE EXCEPTION 'historical_wallet_source_shape_refused' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 -- A Horse the club's bank has lent for one visit (owner order, 2027-01-01). The loan is written first.
 IF v_source='club_horse_visit' AND smarter_private.club_horse_lent(NEW.club_id,NEW.user_id) THEN RETURN NEW; END IF;
 IF v_source NOT IN('join_club','club_owner_create','union_owner_membership') THEN
  RAISE EXCEPTION 'MEMBERSHIP_REQUIRES_JOIN: Club Members Can Only Be Added Through Join A Club' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_capture_club_messenger_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE prior uuid; v_active boolean; v_previous boolean:=false; v_assignment_changed boolean:=false;
BEGIN
 -- A borrowed Horse coming or going (owner order, 2027-01-01) is not somebody joining: no card to the owner and no
 -- welcome message every time one sits down.
 IF current_setting('app.club_membership_source',true)='club_horse_visit' THEN RETURN NEW; END IF;
 v_active:=NEW.is_active=true AND NEW.status IN ('active','approved') AND NEW.membership_lifecycle_status='active';
 IF TG_OP='UPDATE' THEN
  v_previous:=OLD.is_active=true AND OLD.status IN ('active','approved') AND OLD.membership_lifecycle_status='active';
  v_assignment_changed:=NEW.agent_id IS DISTINCT FROM OLD.agent_id;
 END IF;
 IF v_active AND (NOT v_previous OR v_assignment_changed) THEN
  INSERT INTO public.club_messenger_admissions AS current_admission(club_id,user_id,active) VALUES(NEW.club_id,NEW.user_id,true)
  ON CONFLICT(club_id,user_id) DO UPDATE SET generation=EXCLUDED.generation,
   owner_generation=CASE WHEN v_previous
     THEN coalesce(current_admission.owner_generation,current_admission.generation)
     ELSE EXCLUDED.generation END,
   active=true,transaction_id=txid_current(),started_at=now();
 ELSIF NOT v_active THEN
  UPDATE public.club_messenger_admissions SET active=false WHERE club_id=NEW.club_id AND user_id=NEW.user_id;
 END IF;
 BEGIN
  -- Suspensions/reactivation and edits to joined_at do not constitute a new join.
  IF TG_OP='INSERT' OR NEW.membership_lifecycle_status='departed' OR NEW.departed_at IS NOT NULL
     OR NEW.status IN ('left','removed','kicked') THEN
    UPDATE public.club_join_admissions SET closed_at=clock_timestamp()
      WHERE club_id=NEW.club_id AND member_user_id=NEW.user_id AND closed_at IS NULL RETURNING admission_id INTO prior;
    UPDATE public.notifications n SET data=n.data||jsonb_build_object('join_closed',true,'join_detail_version',clock_timestamp())
      FROM public.club_join_deliveries j
      WHERE j.club_id=NEW.club_id AND j.member_user_id=NEW.user_id
        AND j.admission_id=COALESCE(prior,'00000000-0000-0000-0000-000000000000')
        AND n.id=j.notification_id AND n.user_id=j.recipient_user_id;

  END IF;
  IF NEW.status IN ('active','approved','automatic') AND NEW.is_active IS TRUE
     AND COALESCE(NEW.membership_lifecycle_status::text,'active')='active' AND NEW.role<>'owner' AND NEW.departed_at IS NULL
     AND (TG_OP='INSERT' OR OLD.status IN ('pending','left','removed','kicked') OR OLD.departed_at IS NOT NULL OR OLD.membership_lifecycle_status='departed') THEN
    -- Leave the existing Messenger generation and membership decisions intact.
    IF public.fn_ca_is_fixture_account(NEW.user_id) THEN RETURN NEW; END IF;
    -- Pending approvals and real lifecycle rejoins are fresh transitions even
    -- when the original member row is old. Imports have no such transition.
    IF TG_OP='INSERT' AND (COALESCE(NEW.joined_at,NEW.created_at) IS NULL
       OR COALESCE(NEW.joined_at,NEW.created_at) < transaction_timestamp()-interval '5 minutes'
       OR NEW.created_at < transaction_timestamp()-interval '5 minutes') THEN RETURN NEW; END IF;
    INSERT INTO public.club_join_admissions(club_id,member_user_id,entry_point)
      VALUES(NEW.club_id,NEW.user_id,CASE
        WHEN TG_OP='UPDATE' AND OLD.status='pending' THEN 'approval'
        WHEN TG_OP='UPDATE' THEN 'rejoin'
        WHEN current_setting('request.path',true) LIKE '%/rpc/hub_join_by_code' THEN 'hub_code'
        WHEN current_setting('request.path',true) LIKE '%/rpc/fn_join_club_atomic' THEN 'shared_join'
        ELSE 'membership' END) ON CONFLICT DO NOTHING;
    IF TG_OP='UPDATE' AND OLD.status='pending' THEN
      PERFORM smarter_private.club_join_admins(NEW.club_id,NEW.user_id);
    END IF;
  END IF;
 EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'club join capture failed SQLSTATE=%',SQLSTATE;
 END;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_refuse_restricted_transfer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME='chip_transactions' THEN
    -- A borrowed Horse is paid by the lending door alone, or the owner's limit would not be the limit.
    IF NEW.transaction_type='club_bank_send' AND NEW.to_user_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id = NEW.club_id AND v.horse_id = NEW.to_user_id AND v.status = 'open') THEN
      RAISE EXCEPTION 'The Bank Already Pays For Your Horses. Change Their Limit In Club Settings.' USING ERRCODE='P0001';
    END IF;
    IF NEW.transaction_type IN ('transfer','peer_transfer','user_transfer') AND NEW.amount>0 THEN
      PERFORM public.fn_ca_assert_player_action(NEW.from_user_id,'transfers',TG_TABLE_NAME);
    END IF;
  ELSIF TG_TABLE_NAME='wallet_transactions' THEN
    IF NEW.type='debit' AND NEW.category='transfer' AND NEW.amount>0 THEN
      PERFORM public.fn_ca_assert_player_action(NEW.user_id,'transfers',TG_TABLE_NAME);
    END IF;
  ELSIF NEW.amount<0 AND NEW.source IN ('wallet_transfer','wallet_diamond_transfer','stream_gift') THEN
    PERFORM public.fn_ca_assert_player_action(NEW.user_id,'transfers',TG_TABLE_NAME);
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_note_human_seat_seen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := COALESCE(NEW.user_id, OLD.user_id);
  tid uuid := COALESCE(NEW.table_id, OLD.table_id);
BEGIN
  IF uid IS NOT NULL AND tid IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = uid AND COALESCE(p.is_horse, false) = false
  ) THEN
    UPDATE public.tables SET last_human_seen_at = now() WHERE id = tid;
    -- NO HORSE-ONLY GAME in a club outside a union (owner order, 2027-01-01): a person leaving or sitting out takes
    -- the club's borrowed Horses with them, in this transaction.
    -- Looked for first, by index: almost every table on the platform has no borrowed Horse in its club.
    IF TG_OP <> 'INSERT' AND EXISTS (SELECT 1 FROM public.tables t JOIN smarter_private.club_horse_visits v
         ON v.club_id = t.club_id AND v.status = 'open' WHERE t.id = tid AND t.tournament_id IS NULL AND t.union_id IS NULL) THEN
      PERFORM smarter_private.club_horses_follow_people(tid);
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_roster_seat_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_game uuid;
BEGIN
  IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.left_at IS NULL
     AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id
     AND OLD.table_id IS NOT DISTINCT FROM NEW.table_id THEN RETURN NEW; END IF;
  PERFORM public.fn_cash_hourly_table_admit(NEW.table_id,NEW.user_id);
  -- Existing seats and settlement updates remain legal. Tournaments are unchanged.
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=NEW.user_id AND p.is_horse)
     OR EXISTS (SELECT 1 FROM public.tables t WHERE t.id=NEW.table_id AND t.tournament_id IS NOT NULL)
  THEN RETURN NEW; END IF;

  -- Restrictions precede roster exemptions. An already-owned same-game move finishes,
  -- then the normal rotator exits; existing stack updates and exits remain legal.
  IF EXISTS (SELECT 1 FROM public.tables t WHERE t.id=NEW.table_id
    AND NOT public.fn_horse_cash_game_allowed(t.game_variant,t.small_blind,t.big_blind,t.tournament_id))
    AND NOT (NEW.active_game_scope IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.table_seats s WHERE s.user_id=NEW.user_id AND s.left_at IS NULL
      AND s.active_game_scope=NEW.active_game_scope AND s.table_id IS DISTINCT FROM NEW.table_id))
  THEN
    RAISE EXCEPTION USING ERRCODE='42501',
      MESSAGE='horse_cash_game_restricted: owner cash game and PLO stake policy';
  END IF;
  -- A CLUB OUTSIDE A UNION (owner order, 2027-01-01): only a Horse its bank has lent, only while its owner has Horses
  -- on, and only where a person is. A move inside one game still needs a person where it lands.
  -- A union table, and the Diamond Arena (the platform's own club, in Diamonds), never reach it.
  IF EXISTS (SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
      WHERE t.id=NEW.table_id AND t.union_id IS NULL AND c.union_id IS NULL AND NOT coalesce(c.is_union,false)
        AND NOT coalesce(c.is_platform,false) AND c.asset IS NOT DISTINCT FROM 'chips') THEN
    PERFORM smarter_private.club_horse_seat_check(NEW.table_id, NEW.user_id, NEW.active_game_scope IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.table_seats s WHERE s.user_id=NEW.user_id AND s.left_at IS NULL
        AND s.active_game_scope=NEW.active_game_scope AND s.table_id IS DISTINCT FROM NEW.table_id));
  END IF;
  -- Diamond cash is a distinct asset, never inferred from a caller's club id.
  -- A malformed platform/union identity cannot widen the Club Arena roster.
  IF EXISTS (
    SELECT 1 FROM public.tables t
    JOIN public.clubs c ON c.id=t.club_id
    JOIN public.profiles p ON p.id=NEW.user_id
    JOIN public.ca_horse_fleet_register r ON r.horse_id=p.id AND r.retired_at IS NULL
    WHERE t.id=NEW.table_id AND t.tournament_id IS NULL AND t.union_id IS NULL
      AND c.asset='diamonds' AND c.is_platform IS TRUE AND c.union_id IS NULL
      AND p.is_horse AND coalesce(p.status,'active')='active'
      AND coalesce(p.horse_status,'available') <> 'disabled'
  ) THEN RETURN NEW; END IF;
  -- A game's already-owned seat move must complete before the normal safe exit.
  IF NEW.active_game_scope IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.table_seats s WHERE s.user_id=NEW.user_id AND s.left_at IS NULL
      AND s.active_game_scope=NEW.active_game_scope AND s.table_id IS DISTINCT FROM NEW.table_id)
  THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_horse_active_roster r WHERE r.horse_id=NEW.user_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',
      MESSAGE='horse_not_on_cash_roster: only the selected cash performance roster plays Club Arena cash games';
  END IF;

  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.cash_games g ON g.id=t.cluster_id
    WHERE t.id=NEW.table_id AND g.id='c79d8ec2-2281-411d-b4e1-42b5610849e2'::uuid
      AND g.enabled AND g.lightning_enabled AND g.variant='plo4' AND g.sb=1 AND g.bb=2)
  THEN
    PERFORM public.fn_plo_lightning_horse_admit(NEW.table_id,NEW.user_id,clock_timestamp());
  ELSIF EXISTS(SELECT 1 FROM public.tables t JOIN public.cash_games g ON g.id=t.cluster_id
    WHERE t.id=NEW.table_id AND g.enabled AND g.lightning_enabled)
  THEN
    -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): a pool that
    -- already holds one ring per person plus two takes no further Horse.
    v_game := (SELECT t.cluster_id FROM public.tables t WHERE t.id=NEW.table_id);
    IF public.fn_ca_horse_lightning_pool_full(v_game, NEW.user_id) THEN
      RAISE EXCEPTION USING ERRCODE='P0001',
        MESSAGE='LIGHTNING_ADMISSION_DEMAND: the pool already holds the players its people need';
    END IF;
    -- Every other Lightning game: one Horse at a time (20261111214248).
    -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (20261218170931):
    -- the one-at-a-time clock starts with a person, or at the sixteenth Horse.
    IF NOT public.fn_cash_horse_start_unpaced(NEW.table_id,NEW.user_id) THEN
      PERFORM public.fn_lightning_horse_admit_paced(NEW.table_id,NEW.user_id,clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.trg_fn_close_session_when_seat_vacated()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_now timestamptz := clock_timestamp(); v_club uuid;
BEGIN
  -- Diamond Arena seats are admission receipts, not chip cash sessions. Keep
  -- the exclusion installed by 20260910023541 when replacing this trigger.
  IF EXISTS (
    SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
     WHERE t.id=NEW.table_id AND c.asset='diamonds'
  ) THEN
    RETURN NULL;
  END IF;
  IF OLD.left_at IS NULL AND NEW.left_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.tables t WHERE t.id=NEW.table_id AND t.tournament_id IS NULL) THEN
    UPDATE public.cash_player_session
       SET closed_at=v_now, closed_reason='seat_vacated',
           final_stack=CASE WHEN NEW.stack IS NULL THEN NULL ELSE round(greatest(NEW.stack,0),2) END,
           final_stack_captured_at=CASE WHEN NEW.stack IS NULL THEN NULL ELSE v_now END,
           financial_capture_status=CASE WHEN NEW.stack IS NULL THEN 'partial' ELSE 'exact' END,
           close_table_id=NEW.table_id
     WHERE player_id=NEW.user_id AND scope_type='table'
       AND scope_id=NEW.table_id AND closed_at IS NULL;
    -- A BORROWED HORSE TAKES ITS CHIPS HOME AS IT LEAVES (owner order, 2027-01-01), in the transaction that paid it;
    -- and a person's empty chair is read for the Horses still sitting there.
    -- Looked for first, by index, so a table whose club has borrowed nobody does nothing more.
    SELECT t.club_id INTO v_club FROM public.tables t WHERE t.id=NEW.table_id AND t.union_id IS NULL
      AND EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v WHERE v.club_id=t.club_id AND v.status='open');
    IF v_club IS NOT NULL THEN
      IF smarter_private.club_horse_lent(v_club, NEW.user_id) THEN
        PERFORM smarter_private.club_horse_goes_home(v_club, NEW.user_id, NULL);
      ELSE
        PERFORM smarter_private.club_horses_follow_people(NEW.table_id);
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_horse_lent(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_was_lent(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_stage_includes(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_refusal(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_figures(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_people(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_may_borrow(uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_lend(uuid, uuid, uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_borrowed(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_bank(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_goes_home(uuid, uuid, interval) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_end_memberships(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_send_home(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_follow_people(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_stop(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horse_seat_check(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_state(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_horses_stop_on_application() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.played_club_close_reason(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.club_bank_emptying_reason(uuid) FROM PUBLIC, anon, authenticated;
-- The same rights these five hold on production already, said again for the check that reads this file.
REVOKE ALL ON FUNCTION public.fn_ca_horse_split_return_now(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid, uuid, numeric, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_seed_horses_to_floor(uuid, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_club_members_bot_follows_horse() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_bot_flag_disagreement() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_close_played_club(uuid, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_ca_reject_automated_user_club_row() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_ca_horse_split_return_late_credit() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_enforce_club_enters_union_empty() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_require_explicit_club_membership_source() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_capture_club_messenger_admission() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_ca_refuse_restricted_transfer() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_note_human_seat_seen() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_ca_horse_roster_seat_guard() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_fn_close_session_when_seat_vacated() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_club_horses_state(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_set(uuid, boolean, integer, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_horses_arrive(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
-- fn_ca_horse_club_refusal runs with its caller's rights, and service_role may call it directly.
GRANT EXECUTE ON FUNCTION smarter_private.club_horse_lent(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_state(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_set(uuid, boolean, integer, numeric) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_horses_arrive(uuid[]) TO service_role;

-- THE FIRST STAGE: the club certificate's own clubs, and nobody else.
INSERT INTO smarter_private.club_horse_stage (stage, moved_by) VALUES ('certification', '20270101202711: the first stage');

-- EVERY NEW OR CHANGED FUNCTION RUNS ONCE BEFORE THIS COMMITS, by itself, for a club and a Horse that do not exist, and is
-- undone: nobody's row is read for change and no chip moves. A whole visit, with chips, is run on production's own schema
-- before the merge (scripts/dev/rehearsals) and on real bodies in tests/unit/anOwnerBorrowsHorses.pg.test.ts.

-- @probe-for: smarter_private.club_horse_may_borrow
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  IF smarter_private.club_horse_may_borrow(c, 200) THEN RAISE EXCEPTION 'a club that is not open may not borrow'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horse_lend
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  BEGIN
    PERFORM smarter_private.club_horse_lend(c, h, gen_random_uuid(), 200);
    RAISE EXCEPTION 'not refused';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'CLUB_HORSE_LIMIT%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horse_borrowed
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  PERFORM smarter_private.club_horse_borrowed(c, h, 50);
  IF (SELECT lent FROM smarter_private.club_horse_visits WHERE club_id = c) IS DISTINCT FROM 250 THEN RAISE EXCEPTION 'a rebuy was not counted'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horse_bank
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  IF smarter_private.club_horse_bank(c, h) IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'chips came from nowhere'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horse_goes_home
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  PERFORM smarter_private.club_horse_goes_home(c, h, NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horses_end_memberships
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  PERFORM smarter_private.club_horses_end_memberships(c);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horses_send_home
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  IF smarter_private.club_horses_send_home(c, NULL, 1000) IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a chair was found for nobody'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horses_follow_people
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  PERFORM smarter_private.club_horses_follow_people(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horses_stop
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  IF smarter_private.club_horses_stop(c, 'owner') IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'a Horse still out was not counted'; END IF;
  IF (SELECT enabled FROM smarter_private.club_horse_settings WHERE club_id = c) THEN RAISE EXCEPTION 'off did not turn it off'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_horse_seat_check
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  PERFORM smarter_private.club_horse_seat_check(gen_random_uuid(), h, false);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_horses_state
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  IF public.fn_club_horses_state(c) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger could read it'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_horses_set
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true); PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  IF public.fn_club_horses_set(c, true, 3, 500) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger could turn it on'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_horses_arrive
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true); PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  IF jsonb_array_length(public.fn_club_horses_arrive('{}'::uuid[]) -> 'seated') IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'a Horse came to nobody'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.club_bank_emptying_reason
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  IF smarter_private.club_bank_emptying_reason(c) IS NULL OR smarter_private.club_bank_emptying_reason(h) IS NULL THEN RAISE EXCEPTION 'a bank could be emptied'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_horse_split_return_now
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  IF public.fn_ca_horse_split_return_now(c, h) IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'chips came from nowhere'; END IF;
  INSERT INTO smarter_private.club_horse_visits (club_id, horse_id, table_id, lent) VALUES (c, h, gen_random_uuid(), 200);
  IF public.fn_ca_horse_split_return_now(c, h) IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'chips came from nowhere'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_horse_fund_from_treasury_before_maintenance_gate
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  IF public.fn_horse_fund_from_treasury_before_maintenance_gate(gen_random_uuid(), h, 200, NULL) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a table that does not exist was paid'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_seed_horses_to_floor
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  INSERT INTO smarter_private.club_horse_settings (club_id, enabled, max_horses, max_chips, enabled_at) VALUES (c, true, 3, 500, now());
  BEGIN
    PERFORM public.fn_seed_horses_to_floor(c, 200);
    RAISE EXCEPTION 'not refused';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'CLUB_HORSE_OWN_DOOR%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_close_played_club
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true); PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  IF public.fn_close_played_club(c, 'Nobody', NULL) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger could close a club'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.played_club_close_reason
DO $probe$
DECLARE c uuid := gen_random_uuid(); h uuid := gen_random_uuid();
BEGIN
  IF smarter_private.played_club_close_reason(c) IS NULL THEN RAISE EXCEPTION 'a club that is not there could close'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
