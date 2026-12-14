-- Step B (sign every user out) rehearsal surface: GoTrue's session tables in
-- the shape production holds (the two foreign keys read from the catalog on
-- 2026-12-11), and the revocation table production's liveness check reads.
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL, not_after timestamptz);
CREATE TABLE auth.refresh_tokens (id bigserial PRIMARY KEY, token text, user_id uuid,
  session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE);
CREATE TABLE auth.mfa_amr_claims (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE, authentication_method text);
CREATE TABLE public.ca_player_session_revocations (
  user_id uuid PRIMARY KEY,
  revoked_before timestamptz NOT NULL,
  op_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.user_mfa_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  secret text NOT NULL,
  enabled boolean DEFAULT false,
  backup_codes text[] DEFAULT ARRAY[]::text[],
  disabled_at timestamptz,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  proof_epoch integer DEFAULT 0
);
INSERT INTO auth.sessions VALUES
  ('5e000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000a', NULL),
  ('5e000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-00000000000c', NULL);
INSERT INTO auth.refresh_tokens (token, user_id, session_id) VALUES
  ('rt-a', '00000000-0000-0000-0000-00000000000a', '5e000000-0000-0000-0000-00000000000a'),
  ('rt-c', '00000000-0000-0000-0000-00000000000c', '5e000000-0000-0000-0000-00000000000c');
INSERT INTO auth.mfa_amr_claims (session_id, authentication_method) VALUES ('5e000000-0000-0000-0000-00000000000a', 'password');
