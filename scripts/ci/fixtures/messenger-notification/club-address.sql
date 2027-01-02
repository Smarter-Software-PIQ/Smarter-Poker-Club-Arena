-- What 20270101231015 finds besides the message delivery chain: the promo heater scan it corrects, as
-- installed (tests/unit/fixtures/notification-address-installed-20270101.sql), and the tables it reads.
CREATE TABLE IF NOT EXISTS public.ca_promo_only_policy(id boolean PRIMARY KEY, promo_only_heater_alert_multiplier numeric);
CREATE TABLE IF NOT EXISTS public.ca_promo_play_through_grants(club_id uuid, user_id uuid, amount numeric);
CREATE TABLE IF NOT EXISTS public.club_members(club_id uuid, user_id uuid);
CREATE TABLE IF NOT EXISTS public.tables(id uuid);
CREATE TABLE IF NOT EXISTS public.table_seats(table_id uuid, user_id uuid);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_horse boolean;
ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS chip_balance numeric;
ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS tournament_id uuid;
ALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS club_id uuid, ADD COLUMN IF NOT EXISTS stack numeric,
  ADD COLUMN IF NOT EXISTS left_at timestamptz;
CREATE OR REPLACE FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';
