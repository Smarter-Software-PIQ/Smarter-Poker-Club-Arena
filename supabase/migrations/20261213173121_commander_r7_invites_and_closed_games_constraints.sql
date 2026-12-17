BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE public.commander_member_invites ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_commander_member_invites_venue_created
  ON public.commander_member_invites (venue_id, created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commander_member_invites'::regclass
      AND conname = 'commander_member_invites_email_nonempty'
  ) THEN
    ALTER TABLE public.commander_member_invites
      ADD CONSTRAINT commander_member_invites_email_nonempty
      CHECK (char_length(trim(email)) > 0) NOT VALID;
  END IF;
  ALTER TABLE public.commander_member_invites
    VALIDATE CONSTRAINT commander_member_invites_email_nonempty;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commander_member_invites'::regclass
      AND conname = 'commander_member_invites_token_hash_len'
  ) THEN
    ALTER TABLE public.commander_member_invites
      ADD CONSTRAINT commander_member_invites_token_hash_len
      CHECK (char_length(token_hash) = 64) NOT VALID;
  END IF;
  ALTER TABLE public.commander_member_invites
    VALIDATE CONSTRAINT commander_member_invites_token_hash_len;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commander_waitlist_closed_games'::regclass
      AND conname = 'commander_waitlist_closed_games_game_key_len'
  ) THEN
    ALTER TABLE public.commander_waitlist_closed_games
      ADD CONSTRAINT commander_waitlist_closed_games_game_key_len
      CHECK (cardinality(game_key) = 2) NOT VALID;
  END IF;
  ALTER TABLE public.commander_waitlist_closed_games
    VALIDATE CONSTRAINT commander_waitlist_closed_games_game_key_len;
END $$;

COMMIT;