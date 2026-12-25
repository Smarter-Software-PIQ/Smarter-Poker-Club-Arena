-- 20261225175257_an_emergency_money_freeze_tells_every_open_screen_the_moment.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
-- The client's Join buttons (src/hooks/useEntryFreeze.ts) listened for row
-- changes on public.ca_emergency_money_freeze. That table was never in the
-- supabase_realtime publication, so the channel joined, reported SUBSCRIBED and
-- could never deliver anything: during an emergency money freeze a player
-- learned of it only by being refused, and was held up to 15 seconds after it
-- cleared.
--
-- Publishing the table would not help either: RLS lets no player read it, and a
-- row carries the operator's name and reason. So the table's own trigger sends a
-- signal with nothing in it on one private topic, and each client then asks
-- fn_platform_frozen(), which stays the only answer.
--
-- A signal that cannot be sent never blocks a freeze or its clearing.
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.ca_emergency_money_freeze'::regclass AND tgname = 'zz_publish_emergency_money_freeze' AND tgenabled <> 'D') = 1 AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname = 'signed in players receive platform freeze signals')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '15s';

CREATE FUNCTION smarter_private.fn_publish_emergency_money_freeze()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.cleared_at IS NOT DISTINCT FROM OLD.cleared_at THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM realtime.send('{}'::jsonb, 'emergency_money_freeze', 'platform-freeze', true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Emergency money freeze signal delivery failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_publish_emergency_money_freeze() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_publish_emergency_money_freeze
AFTER INSERT OR UPDATE ON public.ca_emergency_money_freeze
FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_publish_emergency_money_freeze();

-- Receive only: there is no INSERT policy for this topic, so no client can send.
CREATE POLICY "signed in players receive platform freeze signals"
ON realtime.messages FOR SELECT TO authenticated
USING (extension = 'broadcast' AND (SELECT realtime.topic()) = 'platform-freeze');

COMMIT;
