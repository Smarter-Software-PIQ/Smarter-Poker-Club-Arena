-- KINGFISH SENDS DIAMONDS WITHOUT A LIMIT (Dan, 2027-01-01): "do not put any
-- limits on the amount of diamonds KingFish can send, 2-5k a day is for
-- EVERYONE ELSE! not my account EVER!"
--
-- Root cause: fn_enforce_anti_farming_caps() (the journal trigger) still lets
-- KingFish through, but send_wallet_diamond_transfer and send_stream_gift ask
-- fn_check_anti_farming_gift_cap first, and 20260908031918 took his exemption
-- out of that function. So his sends were refused past 2,000 in a minute or
-- 5,000 to one friend in a day before the trigger was ever reached.
--
-- DIAMOND-RULINGS 12 says how an exempt account is named: "a row in a table he
-- owns, with a reason", never an id inside a function body. That table was
-- never made. This makes it, puts KingFish in it, and has the cap function
-- read it after the self-send and broadcaster-ban checks and before every
-- amount limit. Nobody else is listed, so every other player keeps the same
-- limits. Friendship, balance and purchased-diamond refund checks live in the
-- send doors and still apply to him.
--
-- No foreign key to profiles on purpose (production DDL policy rule 7).
-- No diamonds, chips, wallets or payments move.
-- @live-proof: position('diamond_send_limit_exemptions' IN pg_get_functiondef('public.fn_check_anti_farming_gift_cap(uuid,uuid,integer)'::regprocedure)) > 0
-- @live-proof: EXISTS (SELECT 1 FROM smarter_private.diamond_send_limit_exemptions WHERE user_id = '47965354-0e56-43ef-931c-ddaab82af765')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS smarter_private.diamond_send_limit_exemptions (
  user_id    uuid PRIMARY KEY,
  reason     text NOT NULL CHECK (length(btrim(reason)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.diamond_send_limit_exemptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.diamond_send_limit_exemptions FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.diamond_send_limit_exemptions IS
  'Accounts the owner exempts from every diamond send limit (DIAMOND-RULINGS 12). One row, one reason.';

INSERT INTO smarter_private.diamond_send_limit_exemptions (user_id, reason)
VALUES ('47965354-0e56-43ef-931c-ddaab82af765',
        'KingFish, the owner''s account. Dan, 2027-01-01: no limit on the diamonds KingFish can send.')
ON CONFLICT (user_id) DO NOTHING;

DO $exempt$
DECLARE
  original text := pg_get_functiondef('public.fn_check_anti_farming_gift_cap(uuid,uuid,integer)'::regprocedure);
  anchor   text := '   SELECT COALESCE(is_farming_flagged, false), created_at';
  found    integer;
BEGIN
  IF position('diamond_send_limit_exemptions' IN original) > 0 THEN
    RETURN; -- already installed
  END IF;
  found := (length(original) - length(replace(original, anchor, ''))) / length(anchor);
  IF found <> 1 THEN
    RAISE EXCEPTION 'fn_check_anti_farming_gift_cap: expected the sender read exactly once, found %', found;
  END IF;
  EXECUTE replace(original, anchor,
       '   -- The owner''s exempt accounts (DIAMOND-RULINGS 12) have no amount limit.' || E'\n'
    || '   IF EXISTS (SELECT 1 FROM smarter_private.diamond_send_limit_exemptions e' || E'\n'
    || '               WHERE e.user_id = p_sender_id) THEN' || E'\n'
    || '     RETURN jsonb_build_object(''allowed'', true, ''reason'', ''owner_exempt'', ''code'', ''ok'');' || E'\n'
    || '   END IF;' || E'\n\n' || anchor);
END
$exempt$;

-- Before COMMIT: KingFish passes far past every limit, and the first limit
-- still refuses anybody else. Reads only.
-- @probe-for: public.fn_check_anti_farming_gift_cap
DO $probe$
DECLARE
  friend   constant uuid := '00000000-0000-4000-8000-00000000a002';
  stranger constant uuid := '00000000-0000-4000-8000-00000000a001';
  answer jsonb;
BEGIN
  answer := public.fn_check_anti_farming_gift_cap('47965354-0e56-43ef-931c-ddaab82af765', friend, 2000000000);
  IF (answer->>'allowed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'send limit probe: KingFish was refused: %', answer;
  END IF;
  answer := public.fn_check_anti_farming_gift_cap(stranger, friend, 5001);
  IF answer->>'code' IS DISTINCT FROM 'pair_24h_cap' THEN
    RAISE EXCEPTION 'send limit probe: the limit for everyone else changed: %', answer;
  END IF;
  answer := public.fn_check_anti_farming_gift_cap(stranger, friend, 2001);
  IF answer->>'code' IS DISTINCT FROM 'burst_cap' THEN
    RAISE EXCEPTION 'send limit probe: the minute limit for everyone else changed: %', answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
