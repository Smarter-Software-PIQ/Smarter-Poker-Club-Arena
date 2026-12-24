-- 20261224144437_each_paid_vip_month_keeps_a_cosmetic_and_loyalty_frames.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The owner-approved plan (2026-12-22) promises a VIP member one cosmetic for
-- each paid month, kept forever, and a loyalty frame at 3, 6 and 12 paid months.
-- Neither existed: a member may wear every VIP frame and aura while the card is
-- active (sp_cosmetic_is_owned) and loses all of them the day it ends.
--
--   public.fn_vip_member_cosmetics()   the schedule: which existing cosmetic
--     each paid month and each loyalty mark gives. The only place it is written.
--   public.vip_member_cosmetic_grants   one row per player, kind and paid month,
--     and one monthly row per paid invoice. That is what makes a retry nothing.
--   public.fn_vip_grant_member_cosmetics(uuid)   gives a player what the paid
--     invoices have earned and has not been given: an avatar_unlocks row, the
--     ledger both apps already read, plus the grant row. Safe to run any time.
--   a trigger on vip_paid_invoice_terms   that row is written once, in the
--     transaction that settles a paid invoice, signup or renewal. A free week, a
--     pass, a Lifetime card and an operator grant write none, so give nothing.
--
-- KEPT AFTER VIP ENDS: sp_cosmetic_is_owned already answers yes to an
-- avatar_unlocks row whatever the membership, and nothing here takes one back.
--
-- EXISTING ART ONLY. The schedule holds ten of the approved frames and auras for
-- the monthly gift and three frames for loyalty. frame_gold is left out: no
-- yellow or gold. After the tenth month there is no art left to give; the month
-- stays owed (no grant row) and is given when the schedule grows.
--
-- NEVER IN THE WAY OF A PAYMENT: a lock or timeout is raised so the webhook
-- retries, as the renewal award does; anything else is written to
-- financial_alerts and the settlement commits. The next paid invoice, or another
-- call, gives what was missed.
--
-- LOCKS: SHARE ROW EXCLUSIVE on vip_paid_invoice_terms (26 rows) for the trigger.
-- MONEY: none. No Diamond or chip is read or written. It sends nothing.
-- BACKFILL: every signup month already paid (35 on 2026-12-24, eight of them older
--   than vip_paid_invoice_terms) gets its first cosmetic here.
-- ROLLBACK: a new migration that drops the trigger. Leave the grants and unlocks.
--
-- @rehearsal-schema-only-exempt: it refuses unless the 13 cosmetics it gives are rows of avatar_style_catalog, and a schema-only copy has no rows; all 13 were read on production on 2026-12-24, and tests/unit/memberCosmetics.pg.test.ts installs it with the rows present
-- @live-proof: (SELECT count(*) = 13 FROM public.fn_vip_member_cosmetics() c JOIN public.avatar_style_catalog a ON a.unlock_token = c.unlock_token)
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.fn_vip_paid_invoices(NULL) t WHERE NOT EXISTS (SELECT 1 FROM public.vip_member_cosmetic_grants g WHERE g.user_id = t.user_id))
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_vip_grant_member_cosmetics(uuid)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.vip_member_cosmetic_grants', 'SELECT, INSERT, UPDATE, DELETE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_vip_member_cosmetics()
 RETURNS TABLE(kind text, paid_month integer, unlock_token text)
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT * FROM (VALUES
    -- The order the monthly gift is given in. A member who already owns one is
    -- given the next.
    ('monthly', 1,  'aura_frost'),
    ('monthly', 2,  'frame_emerald'),
    ('monthly', 3,  'aura_neon'),
    ('monthly', 4,  'frame_cyber'),
    ('monthly', 5,  'aura_aurora'),
    ('monthly', 6,  'frame_hellfire'),
    ('monthly', 7,  'aura_royal'),
    ('monthly', 8,  'aura_fire'),
    ('monthly', 9,  'aura_ember'),
    ('monthly', 10, 'aura_glitch'),
    -- The number of paid months each loyalty frame takes.
    ('loyalty', 3,  'frame_obsidian'),
    ('loyalty', 6,  'frame_royal'),
    ('loyalty', 12, 'frame_diamond')
  ) AS schedule(kind, paid_month, unlock_token)
$function$;
COMMENT ON FUNCTION public.fn_vip_member_cosmetics() IS
  'What a paid VIP month and each loyalty mark gives, by avatar_unlocks token. To add new art, add its row to avatar_style_catalog and to both apps, then here at the end of the monthly list.';

CREATE TABLE public.vip_member_cosmetic_grants (
  -- No foreign key, as on vip_paid_invoice_terms: one to profiles would lock it.
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('monthly', 'loyalty')),
  -- monthly: this player's nth gift. loyalty: the mark, 3, 6 or 12.
  paid_month integer NOT NULL CHECK (paid_month > 0),
  unlock_token text NOT NULL REFERENCES public.avatar_style_catalog(unlock_token),
  -- No foreign key: a signup paid before vip_paid_invoice_terms existed has no row there.
  stripe_invoice_id text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, paid_month)
);
CREATE UNIQUE INDEX vip_member_cosmetic_grants_once_an_invoice
  ON public.vip_member_cosmetic_grants (stripe_invoice_id) WHERE kind = 'monthly';
CREATE INDEX vip_member_cosmetic_grants_token ON public.vip_member_cosmetic_grants (unlock_token);
ALTER TABLE public.vip_member_cosmetic_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vip_member_cosmetic_grants FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.vip_member_cosmetic_grants TO service_role;
COMMENT ON TABLE public.vip_member_cosmetic_grants IS
  'Which cosmetic each paid VIP month and loyalty mark gave. Written only by fn_vip_grant_member_cosmetics; the ownership itself is the avatar_unlocks row.';

-- Every invoice a player has paid. vip_paid_invoice_terms starts on 2026-12-20:
-- eight members paid before that, and only their signup award records it.
CREATE FUNCTION public.fn_vip_paid_invoices(p_user_id uuid)
 RETURNS TABLE(user_id uuid, stripe_invoice_id text, paid_at timestamptz)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT t.user_id, t.stripe_invoice_id, t.period_start
    FROM public.vip_paid_invoice_terms t
   WHERE p_user_id IS NULL OR t.user_id = p_user_id
  UNION ALL
  SELECT a.user_id, a.stripe_invoice_id, a.paid_at
    FROM public.vip_signup_promo_awards a
   WHERE (p_user_id IS NULL OR a.user_id = p_user_id)
     AND a.reversed_at IS NULL
     AND a.stripe_invoice_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.vip_paid_invoice_terms t
                      WHERE t.stripe_invoice_id = a.stripe_invoice_id)
$function$;
COMMENT ON FUNCTION public.fn_vip_paid_invoices(uuid) IS
  'Each invoice a player paid for VIP, once, including signups older than vip_paid_invoice_terms. NULL answers for everybody.';

CREATE FUNCTION public.fn_vip_grant_member_cosmetics(p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_term  record;
  v_mark  record;
  v_token text;
  v_paid  integer := 0;
  v_given integer := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('vip_member_cosmetics:' || p_user_id::text, 0));

  FOR v_term IN
    SELECT t.stripe_invoice_id
      FROM public.fn_vip_paid_invoices(p_user_id) t
     ORDER BY t.paid_at, t.stripe_invoice_id
  LOOP
    v_paid := v_paid + 1;

    IF NOT EXISTS (SELECT 1 FROM public.vip_member_cosmetic_grants g
                    WHERE g.stripe_invoice_id = v_term.stripe_invoice_id AND g.kind = 'monthly') THEN
      SELECT c.unlock_token INTO v_token
        FROM public.fn_vip_member_cosmetics() c
       WHERE c.kind = 'monthly'
         AND NOT EXISTS (SELECT 1 FROM public.avatar_unlocks au
                          WHERE au.user_id = p_user_id
                            AND public.sp_normalize_cosmetic_token(au.avatar_id) = c.unlock_token)
       ORDER BY c.paid_month
       LIMIT 1;
      -- Nothing left to give: the month stays owed until the schedule grows.
      IF FOUND THEN
        INSERT INTO public.avatar_unlocks (user_id, avatar_id, unlock_method)
        VALUES (p_user_id, v_token, 'vip_paid_month');
        INSERT INTO public.vip_member_cosmetic_grants (user_id, kind, paid_month, unlock_token, stripe_invoice_id)
        SELECT p_user_id, 'monthly', COALESCE(max(g.paid_month), 0) + 1, v_token, v_term.stripe_invoice_id
          FROM public.vip_member_cosmetic_grants g
         WHERE g.user_id = p_user_id AND g.kind = 'monthly';
        v_given := v_given + 1;
      END IF;
    END IF;

    SELECT c.paid_month, c.unlock_token INTO v_mark
      FROM public.fn_vip_member_cosmetics() c
     WHERE c.kind = 'loyalty' AND c.paid_month = v_paid
       AND NOT EXISTS (SELECT 1 FROM public.vip_member_cosmetic_grants g
                        WHERE g.user_id = p_user_id AND g.kind = 'loyalty' AND g.paid_month = c.paid_month);
    IF FOUND THEN
      INSERT INTO public.avatar_unlocks (user_id, avatar_id, unlock_method)
      VALUES (p_user_id, v_mark.unlock_token, 'vip_loyalty')
      ON CONFLICT (user_id, avatar_id) DO NOTHING;
      INSERT INTO public.vip_member_cosmetic_grants (user_id, kind, paid_month, unlock_token, stripe_invoice_id)
      VALUES (p_user_id, 'loyalty', v_mark.paid_month, v_mark.unlock_token, v_term.stripe_invoice_id);
      v_given := v_given + 1;
    END IF;
  END LOOP;
  RETURN v_given;
END;
$function$;
COMMENT ON FUNCTION public.fn_vip_grant_member_cosmetics(uuid) IS
  'Gives a player the cosmetics their paid VIP invoices have earned and not yet given: one each paid invoice, and a loyalty frame at 3, 6 and 12. Returns how many. Run again, it gives nothing.';

CREATE FUNCTION public.fn_vip_paid_month_gives_its_cosmetic()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_state text;
  v_error text;
BEGIN
  BEGIN
    PERFORM public.fn_vip_grant_member_cosmetics(NEW.user_id);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', 'vip_member_cosmetic', 'A paid VIP month did not give its cosmetic.',
            jsonb_build_object('user_id', NEW.user_id, 'stripe_invoice_id', NEW.stripe_invoice_id,
                               'sqlstate', v_state, 'error', v_error));
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_vip_member_cosmetics() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_vip_paid_invoices(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_paid_invoices(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_vip_grant_member_cosmetics(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_vip_paid_month_gives_its_cosmetic() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vip_member_cosmetics() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_vip_grant_member_cosmetics(uuid) TO service_role;

CREATE TRIGGER vip_paid_month_gives_its_cosmetic
  AFTER INSERT ON public.vip_paid_invoice_terms
  FOR EACH ROW EXECUTE FUNCTION public.fn_vip_paid_month_gives_its_cosmetic();

-- The months already paid.
DO $backfill$
DECLARE r record;
BEGIN
  IF (SELECT count(*) FROM public.fn_vip_member_cosmetics() c
        JOIN public.avatar_style_catalog a ON a.unlock_token = c.unlock_token) <> 13 THEN
    RAISE EXCEPTION 'the schedule names a cosmetic the catalog does not have';
  END IF;
  FOR r IN SELECT DISTINCT t.user_id FROM public.fn_vip_paid_invoices(NULL) t ORDER BY 1 LOOP
    PERFORM public.fn_vip_grant_member_cosmetics(r.user_id);
    IF public.fn_vip_grant_member_cosmetics(r.user_id) <> 0 THEN
      RAISE EXCEPTION 'a second run gave a second cosmetic to %', r.user_id;
    END IF;
  END LOOP;
END $backfill$;

-- Pays three months for a player who has never paid (a schema-only copy has
-- none), through the trigger, and undoes all of it.
-- @probe-for: public.fn_vip_grant_member_cosmetics
-- @probe-for: public.fn_vip_member_cosmetics
-- @probe-for: public.fn_vip_paid_invoices
-- @probe-for: public.fn_vip_paid_month_gives_its_cosmetic
DO $probe$
DECLARE v_user uuid; v_run text := replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF public.fn_vip_grant_member_cosmetics(gen_random_uuid()) <> 0
     OR public.fn_vip_grant_member_cosmetics(NULL) <> 0 THEN
    RAISE EXCEPTION 'a cosmetic was given to nobody';
  END IF;
  SELECT p.id INTO v_user FROM public.profiles p
   WHERE p.is_vip IS NOT TRUE
     AND NOT EXISTS (SELECT 1 FROM public.fn_vip_paid_invoices(p.id))
     AND NOT EXISTS (SELECT 1 FROM public.avatar_unlocks a WHERE a.user_id = p.id)
   LIMIT 1;
  IF v_user IS NOT NULL THEN
    INSERT INTO public.vip_paid_invoice_terms
      (stripe_invoice_id, stripe_subscription_id, user_id, kind, period_start, period_end, paid_at)
    SELECT 'in_probe' || v_run || n, 'sub_probe' || v_run, v_user, 'renewal',
           now() + make_interval(months => n), now() + make_interval(months => n + 1), now() + make_interval(months => n)
      FROM generate_series(1, 3) n;
    IF (SELECT count(*) FROM public.avatar_unlocks a WHERE a.user_id = v_user) <> 4
       OR public.fn_vip_grant_member_cosmetics(v_user) <> 0
       OR (SELECT count(*) FROM public.vip_member_cosmetic_grants g WHERE g.user_id = v_user) <> 4 THEN
      RAISE EXCEPTION 'three paid months did not give three cosmetics and a loyalty frame once';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
