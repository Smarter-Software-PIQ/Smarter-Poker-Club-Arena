-- 20270102062456_the_decoy_pepper_is_replaced_after_it_was_read.sql
--
-- THE DECOY PEPPER IS REPLACED, BECAUSE AN AGENT READ IT (January 2, 2027).
--
-- A helper's read-only look at production's one-row settings tables returned this row too
-- (.agent/audits/2027-01-02-SECURITY-INCIDENT-decoy-pepper-read.md). The pepper opens nothing: it turns the address
-- that presented a decoy credential into a hash, so that the record never holds the address. Whoever holds both the
-- pepper and the records could try addresses against them, so it is made new. Nothing reads it but
-- fn_security_decoy_record_use, which reads it on every use. Hashes already recorded stay as they are and are no
-- longer comparable with new ones; the same source could alert once more in the hour this is installed.
--
-- @live-proof: (SELECT count(*) = 1 AND bool_and(octet_length(pepper) = 32) FROM smarter_private.security_decoy_settings)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $replace$
DECLARE
  v_before bytea;
  v_after  bytea;
BEGIN
  SELECT s.pepper INTO v_before FROM smarter_private.security_decoy_settings s WHERE s.singleton FOR UPDATE;
  IF NOT FOUND THEN
    RETURN; -- an empty copy of the schema makes its own
  END IF;
  UPDATE smarter_private.security_decoy_settings SET pepper = extensions.gen_random_bytes(32) WHERE singleton
  RETURNING pepper INTO v_after;
  IF v_after IS NULL OR v_after = v_before THEN
    RAISE EXCEPTION 'the decoy pepper was not replaced';
  END IF;
END
$replace$;

COMMIT;
