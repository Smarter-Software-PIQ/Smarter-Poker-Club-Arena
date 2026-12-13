-- Phase 1 of 2. Record net changes before computing the opening balance.
-- 2026-12-13 12:50:50 and 12:50:56 UTC: Training completion timed out in
-- fn_ca_register_diamond_journal_row while summing every diamond movement.
-- Even an index-only parallel read visited 836,094 entries and 18,137 heap
-- rows. The journal must observe supply without scanning the register per award.
--
-- Do not scan while holding CREATE TRIGGER's writer-blocking lock. This
-- transaction installs only the empty private projection and its capture.
-- Existing journal code stays authoritative throughout this phase. No grants,
-- balances, movement history or reconciliation rules are rewritten.
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.ca_mint_ledger'::regclass AND tgname='ca_diamond_supply_delta' AND tgenabled='O' AND tgfoid='smarter_private.capture_diamond_supply_delta()'::regprocedure) AND EXISTS (SELECT 1 FROM pg_class WHERE oid='smarter_private.diamond_supply_parts'::regclass AND relrowsecurity)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE smarter_private.diamond_supply_parts (
  writer_pid integer PRIMARY KEY CHECK (writer_pid >= 0),
  net numeric NOT NULL
);
ALTER TABLE smarter_private.diamond_supply_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.diamond_supply_parts FROM PUBLIC, anon, authenticated, service_role;

-- Different live writers never contend on one supply row. A backend can be
-- reused by the pool or the OS: its prior committed delta remains additive.
-- The trigger counts accepted rows only, including backdated inserts, and
-- reverses OLD for authorized corrections. Rollback unwinds both writes.
CREATE FUNCTION smarter_private.capture_diamond_supply_delta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $supply$
DECLARE
  movement numeric := 0;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM smarter_private.diamond_supply_parts WHERE writer_pid > 0;
    UPDATE smarter_private.diamond_supply_parts SET net = 0 WHERE writer_pid = 0;
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.asset = 'diamonds' THEN
    movement := CASE WHEN OLD.action = 'mint' THEN -OLD.amount ELSE OLD.amount END;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.asset = 'diamonds' THEN
    movement := movement + CASE WHEN NEW.action = 'mint' THEN NEW.amount ELSE -NEW.amount END;
  END IF;
  IF movement <> 0 THEN
    INSERT INTO smarter_private.diamond_supply_parts AS parts (writer_pid, net)
    VALUES (pg_backend_pid(), movement)
    ON CONFLICT (writer_pid) DO UPDATE SET net = parts.net + EXCLUDED.net;
  END IF;
  RETURN NULL;
END;
$supply$;
REVOKE ALL ON FUNCTION smarter_private.capture_diamond_supply_delta() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER ca_diamond_supply_delta
AFTER INSERT OR UPDATE OR DELETE ON public.ca_mint_ledger
FOR EACH ROW EXECUTE FUNCTION smarter_private.capture_diamond_supply_delta();
CREATE TRIGGER ca_diamond_supply_reset
AFTER TRUNCATE ON public.ca_mint_ledger
FOR EACH STATEMENT EXECUTE FUNCTION smarter_private.capture_diamond_supply_delta();
COMMIT;
