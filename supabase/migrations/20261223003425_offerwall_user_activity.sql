BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
  IF to_regclass('public.offerwall_user_activity') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.offerwall_user_activity already exists';
  END IF;
  IF to_regprocedure('public.is_god_mode()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.is_god_mode() is missing';
  END IF;
END
$pre$;

CREATE TABLE public.offerwall_user_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id),
  provider text NOT NULL,
  offer_id text NOT NULL,
  event text NOT NULL CHECK (event IN ('start', 'credit', 'reversal')),
  transaction_id text,
  diamonds integer NOT NULL DEFAULT 0,
  title text,
  repeatable boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX offerwall_user_activity_user_created_idx
  ON public.offerwall_user_activity (user_id, created_at DESC);

CREATE UNIQUE INDEX offerwall_user_activity_tx_idx
  ON public.offerwall_user_activity (provider, transaction_id, event)
  WHERE transaction_id IS NOT NULL;

ALTER TABLE public.offerwall_user_activity ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.offerwall_user_activity FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.offerwall_user_activity TO authenticated;
GRANT SELECT, INSERT ON public.offerwall_user_activity TO service_role;

CREATE POLICY offerwall_user_activity_owner_read
  ON public.offerwall_user_activity
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.is_god_mode());

DO $post$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.offerwall_user_activity'::regclass) THEN
    RAISE EXCEPTION 'post-apply failed: offerwall_user_activity row level security is off';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.offerwall_user_activity', 'SELECT')
     OR has_table_privilege('authenticated', 'public.offerwall_user_activity', 'INSERT')
     OR has_table_privilege('anon', 'public.offerwall_user_activity', 'SELECT') THEN
    RAISE EXCEPTION 'post-apply failed: offerwall_user_activity grants are not the declared boundary';
  END IF;
END
$post$;

COMMIT;