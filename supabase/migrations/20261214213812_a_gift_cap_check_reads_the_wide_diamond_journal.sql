-- A GIFT'S CAP CHECK READS THE WIDE DIAMOND JOURNAL (owner, 2026-12-14).
-- Dan asked for diamond gift transfers between players to work again: every
-- gift from any player but the KingFish account has failed since about
-- 2026-12-06.
--
-- Root cause: diamond_transactions.amount was widened from integer to bigint.
-- The BEFORE INSERT trigger trg_enforce_anti_farming_caps runs
-- fn_enforce_anti_farming_caps(), which hands ABS(NEW.amount) to
-- fn_check_anti_farming_gift_cap(uuid, uuid, integer). ABS of a bigint is a
-- bigint, no (uuid, uuid, bigint) signature exists, and every gift debit row
-- raised "function public.fn_check_anti_farming_gift_cap(uuid, uuid, bigint)
-- does not exist". The whole gift rolled back, so send_wallet_diamond_transfer
-- and send_stream_gift refused every sender except the one the trigger lets
-- through before the cap check.
--
-- Root fix: the trigger refuses a gift debit larger than the integer range
-- (no gift door accepts one: both take an integer amount) and calls the cap
-- with ABS(NEW.amount)::integer. The cap function keeps its one integer
-- signature, so its grants, the 2026-12-10 browser-role proof and PostgREST's
-- named-argument resolution stay exactly as they are. Everything else in the
-- trigger is untouched: the edit is made on the live definition and refuses
-- to run unless the old call appears exactly once.
--
-- No diamonds, chips, wallets or payments move. Gifts that failed left no rows
-- and are not replayed.
-- @live-proof: position('ABS(NEW.amount)::integer' IN pg_get_functiondef('public.fn_enforce_anti_farming_caps()'::regprocedure)) > 0
-- @live-proof: position('ABS(NEW.amount));' IN pg_get_functiondef('public.fn_enforce_anti_farming_caps()'::regprocedure)) = 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $gift_cap$
DECLARE
  original text := pg_get_functiondef('public.fn_enforce_anti_farming_caps()'::regprocedure);
  old_call text := 'v_check := public.fn_check_anti_farming_gift_cap(NEW.user_id, v_recipient, ABS(NEW.amount));';
  new_call text :=
       'IF NEW.amount < -2147483647 THEN'
    || ' RAISE EXCEPTION ''Anti-farming: a % debit of % diamonds is larger than any gift'','
    || ' COALESCE(NEW.transaction_type, NEW.source), ABS(NEW.amount) USING ERRCODE = ''check_violation'';'
    || ' END IF;' || E'\n'
    || '   v_check := public.fn_check_anti_farming_gift_cap(NEW.user_id, v_recipient, ABS(NEW.amount)::integer);';
  found integer;
BEGIN
  IF position('ABS(NEW.amount)::integer' IN original) > 0 THEN
    RETURN; -- already installed
  END IF;
  found := (length(original) - length(replace(original, old_call, ''))) / length(old_call);
  IF found <> 1 THEN
    RAISE EXCEPTION 'fn_enforce_anti_farming_caps: expected the cap call exactly once, found %', found;
  END IF;
  EXECUTE replace(original, old_call, new_call);
END
$gift_cap$;

-- The new body runs once before COMMIT on a scratch copy of the journal (same
-- bigint amount column, none of its other triggers or keys), and the whole
-- block is undone: an ordinary 1-diamond friend gift must pass the cap check,
-- and a debit beyond the integer range must be refused, not overflow.
-- @probe-for: public.fn_enforce_anti_farming_caps
DO $probe$
BEGIN
  CREATE TEMP TABLE gift_cap_probe (LIKE public.diamond_transactions INCLUDING DEFAULTS);
  CREATE TRIGGER gift_cap_probe BEFORE INSERT ON gift_cap_probe
    FOR EACH ROW EXECUTE FUNCTION public.fn_enforce_anti_farming_caps();
  INSERT INTO gift_cap_probe(user_id, type, transaction_type, source, amount, metadata)
  VALUES ('00000000-0000-4000-8000-00000000a001', 'diamond_gift_sent', 'diamond_gift_sent',
          'wallet_diamond_transfer', -1,
          jsonb_build_object('recipient_id', '00000000-0000-4000-8000-00000000a002'));
  BEGIN
    INSERT INTO gift_cap_probe(user_id, type, transaction_type, source, amount, metadata)
    VALUES ('00000000-0000-4000-8000-00000000a001', 'diamond_gift_sent', 'diamond_gift_sent',
            'wallet_diamond_transfer', -3000000000,
            jsonb_build_object('recipient_id', '00000000-0000-4000-8000-00000000a002'));
    RAISE EXCEPTION 'gift cap probe: a debit beyond the integer range was accepted';
  EXCEPTION WHEN check_violation THEN
    IF position('larger than any gift' IN SQLERRM) = 0 THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
