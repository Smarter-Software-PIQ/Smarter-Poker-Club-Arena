CREATE TABLE IF NOT EXISTS public.club_invite_chip_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  club_id uuid NOT NULL,
  union_id uuid NOT NULL,
  invite_code text NOT NULL DEFAULT 'ZG9YGMZ',
  amount numeric(12,2) NOT NULL DEFAULT 25.00 CHECK (amount > 0 AND amount <= 100),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'expired', 'cancelled')),
  op_id uuid NOT NULL DEFAULT gen_random_uuid(),
  transaction_id uuid,
  note text,
  invited_at timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  email_sent_at timestamptz,
  email_error text,
  sms_sent_at timestamptz,
  sms_error text,
  claimed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, club_id)
);

ALTER TABLE public.club_invite_chip_offers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'club_invite_chip_offers'
      AND policyname = 'club_invite_chip_offers_self_read'
  ) THEN
    CREATE POLICY club_invite_chip_offers_self_read
      ON public.club_invite_chip_offers
      FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_club_invite_chip_offers_pending
  ON public.club_invite_chip_offers (club_id, status)
  WHERE status = 'pending';