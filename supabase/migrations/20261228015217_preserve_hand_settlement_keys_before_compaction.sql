-- @live-proof: md5(pg_get_functiondef('smarter_private.horse_settlement_key_guard()'::regprocedure)) = '98ca7e115b0933342639e774af0efc11'
-- @live-proof: (SELECT count(*)=6 AND bool_and(tgenabled='A' AND tgqual IS NULL AND t.tgtype=v.kind AND t.tgfoid=v.fn::regprocedure) FROM (VALUES ('public.settlement_idempotency_keys','horse_settlement_key_guard',27,'smarter_private.horse_settlement_key_guard()'),('public.settlement_idempotency_keys','horse_settlement_keys_no_truncate',34,'smarter_private.horse_settlement_key_guard()'),('smarter_private.horse_settlement_key_certificates','horse_settlement_certificate_immutable',27,'smarter_private.horse_settlement_certificate_immutable()'),('smarter_private.horse_settlement_key_certificates','horse_settlement_certificate_no_truncate',34,'smarter_private.horse_settlement_certificate_immutable()'),('public.cash_hand_provenance_receipts','cash_hand_provenance_immutable',27,'public.fn_cash_provenance_immutable()'),('public.cash_hand_provenance_receipts','cash_hand_provenance_receipts_no_truncate',34,'public.fn_cash_provenance_immutable()')) v(rel,trg,kind,fn) JOIN pg_catalog.pg_trigger t ON t.tgrelid=v.rel::regclass AND t.tgname=v.trg)
-- A successful stack write is the replay fence even before any history expires.
-- The former guard allowed deletion and replacement until compaction, and allowed
-- truncation without a certificate. September's missing receipts predate this
-- guard. These changes preserve evidence prospectively and pay nobody.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.horse_settlement_key_guard()'::regprocedure))
     IS DISTINCT FROM '32c31769bb57c53a37c3fed4a820cae1' THEN
    RAISE EXCEPTION 'Unexpected settlement guard definition';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION smarter_private.horse_settlement_key_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $function$
DECLARE
  cert smarter_private.horse_settlement_key_certificates;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'HORSE_SETTLEMENT_KEY_PERMANENT' USING ERRCODE='55000';
  END IF;
  IF (NEW.table_id, NEW.hand_id, NEW.first_attempt_at)
      IS DISTINCT FROM (OLD.table_id, OLD.hand_id, OLD.first_attempt_at) THEN
    RAISE EXCEPTION 'HORSE_SETTLEMENT_KEY_PERMANENT' USING ERRCODE='55000';
  END IF;

  SELECT * INTO cert FROM smarter_private.horse_settlement_key_certificates
   WHERE table_id=OLD.table_id AND stack_hand_id=OLD.hand_id;
  IF NOT FOUND THEN
    -- Keep the actual writer's retry and failure transitions. Once successful,
    -- the outcome must remain readable under its original identity.
    IF OLD.status IN ('in_flight','failed') OR NEW IS NOT DISTINCT FROM OLD THEN
      RETURN NEW;
    END IF;
  ELSIF OLD.status='succeeded'
    AND (to_jsonb(NEW)-'result') IS NOT DISTINCT FROM (to_jsonb(OLD)-'result')
    AND NEW.result IS NOT DISTINCT FROM cert.compact_result
    AND encode(extensions.digest(convert_to(OLD.result::text,'UTF8'),'sha256'),'hex')=cert.original_result_sha256 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'HORSE_SETTLEMENT_KEY_PERMANENT' USING ERRCODE='55000';
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.horse_settlement_key_guard() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.settlement_idempotency_keys ENABLE ALWAYS TRIGGER horse_settlement_key_guard;
ALTER TABLE public.settlement_idempotency_keys ENABLE ALWAYS TRIGGER horse_settlement_keys_no_truncate;
ALTER TABLE smarter_private.horse_settlement_key_certificates ENABLE ALWAYS TRIGGER horse_settlement_certificate_immutable;
ALTER TABLE smarter_private.horse_settlement_key_certificates ENABLE ALWAYS TRIGGER horse_settlement_certificate_no_truncate;
ALTER TABLE public.cash_hand_provenance_receipts ENABLE ALWAYS TRIGGER cash_hand_provenance_immutable;
ALTER TABLE public.cash_hand_provenance_receipts ENABLE ALWAYS TRIGGER cash_hand_provenance_receipts_no_truncate;

DO $verify$
BEGIN
  IF (md5(pg_get_functiondef('smarter_private.horse_settlement_key_guard()'::regprocedure)) = '98ca7e115b0933342639e774af0efc11'
      AND (SELECT count(*)=6 AND bool_and(tgenabled='A' AND tgqual IS NULL AND t.tgtype=v.kind AND t.tgfoid=v.fn::regprocedure) FROM (VALUES ('public.settlement_idempotency_keys','horse_settlement_key_guard',27,'smarter_private.horse_settlement_key_guard()'),('public.settlement_idempotency_keys','horse_settlement_keys_no_truncate',34,'smarter_private.horse_settlement_key_guard()'),('smarter_private.horse_settlement_key_certificates','horse_settlement_certificate_immutable',27,'smarter_private.horse_settlement_certificate_immutable()'),('smarter_private.horse_settlement_key_certificates','horse_settlement_certificate_no_truncate',34,'smarter_private.horse_settlement_certificate_immutable()'),('public.cash_hand_provenance_receipts','cash_hand_provenance_immutable',27,'public.fn_cash_provenance_immutable()'),('public.cash_hand_provenance_receipts','cash_hand_provenance_receipts_no_truncate',34,'public.fn_cash_provenance_immutable()')) v(rel,trg,kind,fn) JOIN pg_catalog.pg_trigger t ON t.tgrelid=v.rel::regclass AND t.tgname=v.trg)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Incomplete settlement and provenance guards';
  END IF;
END
$verify$;
COMMIT;
