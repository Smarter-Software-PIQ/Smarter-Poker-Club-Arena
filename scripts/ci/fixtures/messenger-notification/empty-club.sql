-- What 20270101163046 reads to tell whether a club is empty, a test or about to
-- close. None of it is needed to send a message, and there is no club here to
-- write to: the file is in this chain because its audience list names new_message.
ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz, ADD COLUMN IF NOT EXISTS is_union boolean,
  ADD COLUMN IF NOT EXISTS is_platform boolean, ADD COLUMN IF NOT EXISTS status text,
  ADD COLUMN IF NOT EXISTS lifecycle_status text DEFAULT 'active';
ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS diamonds integer;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS status text, ADD COLUMN IF NOT EXISTS is_horse boolean;
ALTER TABLE public.notification_preferences ADD COLUMN IF NOT EXISTS mute_all boolean;
ALTER TABLE public.chip_ledger ADD COLUMN IF NOT EXISTS club_id uuid;
CREATE TABLE IF NOT EXISTS public.unions(id uuid, owner_id uuid);
CREATE TABLE IF NOT EXISTS public.union_clubs(union_id uuid, club_id uuid);
CREATE TABLE IF NOT EXISTS public.ca_incident_recipients(user_id uuid, scope text, active boolean);
CREATE TABLE IF NOT EXISTS public.club_diamond_wallets(club_id uuid, balance numeric);
CREATE TABLE IF NOT EXISTS public.promo_vault_inventory(club_id uuid, quantity integer);
CREATE TABLE IF NOT EXISTS public.tournament_tickets(club_id uuid, status text);
CREATE TABLE IF NOT EXISTS public.chip_requests(club_id uuid, status text);
CREATE TABLE IF NOT EXISTS public.cashout_requests(club_id uuid, status text, completed_at timestamptz);
