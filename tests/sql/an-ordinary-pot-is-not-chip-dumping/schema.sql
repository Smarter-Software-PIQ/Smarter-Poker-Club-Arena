-- Minimal relations read by smarter_private.bankroll_challenge_has_chip_dumping.
-- Used by tests/unit/anOrdinaryPotIsNotChipDumping.pg.test.ts.
CREATE SCHEMA smarter_private;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean NOT NULL DEFAULT false);
CREATE TABLE public.ca_bankroll_challenge_entries (
  user_id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'active', ended_reason text);
CREATE TABLE public.collusion_tracking (
  player_a uuid, player_b uuid, pattern_type text, status text);
CREATE TABLE public.anti_cheat_flags (player_id uuid, flag_type text, status text);
CREATE TABLE public.ca_promo_integrity_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_user_id uuid, recipient_id uuid,
  amount numeric NOT NULL DEFAULT 0, evidence jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE public.ca_promo_integrity_releases (case_id uuid PRIMARY KEY);
