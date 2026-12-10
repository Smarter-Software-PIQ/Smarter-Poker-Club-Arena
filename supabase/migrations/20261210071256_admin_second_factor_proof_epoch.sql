-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_mfa_factors' AND column_name = 'proof_epoch' AND data_type = 'integer' AND is_nullable = 'YES') AND NOT has_column_privilege('authenticated', 'public.user_mfa_factors', 'proof_epoch', 'SELECT') AND NOT has_column_privilege('anon', 'public.user_mfa_factors', 'proof_epoch', 'SELECT')
--
-- 20261210071256_admin_second_factor_proof_epoch.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE ADMIN SECOND FACTOR GETS A PROOF EPOCH (2026-12-10).
-- Continuation of the 2026-12-08 security review, World Hub finding F2.12
-- (.agent/audits/2026-12-08-admin-second-factor-and-internal-routes.md, "Left"):
-- a signed second-factor proof cookie stays valid after a password change, a
-- re-enrolment or "sign out everywhere", because nothing in the signed payload
-- can be moved on the server. The fix named there is a per-account counter:
-- the mint writes it into the token and the verifier compares it, so raising
-- the counter voids every proof minted before.
--
-- WHAT THIS CHANGES:
--   user_mfa_factors gains proof_epoch integer, nullable, default 0. That is
--   the schema half only; the World Hub mint and verifier read and raise it in
--   their own change (service role). Until they do, nothing reads it and no
--   behaviour changes. A NULL is read as 0 by the verifier.
--   No grant and no policy changes: authenticated holds column-level SELECT on
--   six named columns of this table (id, user_id, enabled, disabled_at,
--   created_at, updated_at), and a new column is not among them, so a browser
--   cannot read the epoch. The service role keeps its table grant.
--
-- WHY NOT THE WINDOW: user_mfa_factors holds one row (pg_class.reltuples, read
-- 2026-12-10; no rows read) and no game path touches it. ADD COLUMN with a
-- constant default is a catalog change (no rewrite); its ACCESS EXCLUSIVE lock
-- on this cold table is taken once under a 2 s lock_timeout.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.user_mfa_factors ADD COLUMN IF NOT EXISTS proof_epoch integer DEFAULT 0;

COMMENT ON COLUMN public.user_mfa_factors.proof_epoch IS
  'Second-factor proof epoch. The World Hub mint signs it into each proof cookie and the verifier refuses a cookie whose epoch is not the current one; raising it (password change, re-enrolment, sign out everywhere) voids every proof minted before. NULL reads as 0. Server only: no browser column grant.';

COMMIT;
