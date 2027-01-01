-- What 20270101041530 reads to tell whether somebody is in the club or the game a
-- notice names. None of it is needed to send a message.
ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS asset text DEFAULT 'chips',
  ADD COLUMN IF NOT EXISTS union_id uuid;
CREATE TABLE IF NOT EXISTS public.club_members(club_id uuid, user_id uuid, status text, membership_lifecycle_status text);
CREATE TABLE IF NOT EXISTS public.tournaments(id uuid, club_id uuid, union_id uuid);
CREATE TABLE IF NOT EXISTS public.tables(id uuid, club_id uuid, union_id uuid);
CREATE TABLE IF NOT EXISTS public.tournament_players(tournament_id uuid, user_id uuid, status text);
CREATE TABLE IF NOT EXISTS public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
CREATE OR REPLACE FUNCTION public.fn_club_scope_ids(p_club_id uuid) RETURNS uuid[]
  LANGUAGE sql STABLE AS $$ SELECT ARRAY[p_club_id] $$;
CREATE OR REPLACE FUNCTION public.fn_union_overseer_of_record(uuid, uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT false $$;
-- The guard's own question about test accounts, which its installed body asks.
CREATE OR REPLACE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT false $$;
-- Notices of a Notice Board and of somebody joining are proven elsewhere; the
-- guard's statements name these even for a message.
CREATE OR REPLACE FUNCTION public.fn_notice_alert_allowed(uuid, uuid, uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE TABLE IF NOT EXISTS public.club_join_deliveries(notification_id uuid, recipient_user_id uuid,
  member_user_id uuid, club_id uuid, admission_id uuid, state text);
