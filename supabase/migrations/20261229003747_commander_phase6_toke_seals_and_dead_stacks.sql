-- Phase 6: Serialized Toke Drop-Box Seals & Tournament Dead-Stack Blind-Out Audit Trail
-- Strict RLS with service_role-only grants and indexed FKs.

CREATE TABLE IF NOT EXISTS public.commander_toke_drop_seals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  business_date date NOT NULL,
  table_number integer,
  removed_seal_number text NOT NULL,
  replacement_seal_number text NOT NULL,
  counted_amount_dollars numeric(12,2) NOT NULL CHECK (counted_amount_dollars >= 0),
  denomination_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  counted_by uuid NOT NULL,
  verified_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'verified' CHECK (status IN ('verified', 'disputed', 'settled')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (counted_by <> verified_by)
);
CREATE INDEX IF NOT EXISTS idx_p6_toke_seals_venue_date ON public.commander_toke_drop_seals (venue_id, business_date DESC);
ALTER TABLE public.commander_toke_drop_seals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_toke_drop_seals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_toke_drop_seals TO service_role;
DROP POLICY IF EXISTS service_role_all_toke_seals ON public.commander_toke_drop_seals;
CREATE POLICY service_role_all_toke_seals ON public.commander_toke_drop_seals FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.commander_tournament_dead_stacks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  entry_id uuid,
  table_number integer,
  seat_number integer,
  player_name text NOT NULL,
  blinded_off_chips integer NOT NULL CHECK (blinded_off_chips > 0),
  remaining_chips_after integer NOT NULL DEFAULT 0 CHECK (remaining_chips_after >= 0),
  reason text NOT NULL DEFAULT 'absent_blind_out' CHECK (reason IN ('absent_blind_out', 'late_reg_no_show', 'disqualified_removal', 'color_up_rounding')),
  recorded_by uuid NOT NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_p6_dead_stacks_tournament ON public.commander_tournament_dead_stacks (tournament_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_p6_dead_stacks_venue ON public.commander_tournament_dead_stacks (venue_id, created_at DESC);
ALTER TABLE public.commander_tournament_dead_stacks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_tournament_dead_stacks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_dead_stacks TO service_role;
DROP POLICY IF EXISTS service_role_all_dead_stacks ON public.commander_tournament_dead_stacks;
CREATE POLICY service_role_all_dead_stacks ON public.commander_tournament_dead_stacks FOR ALL TO service_role USING (true) WITH CHECK (true);
