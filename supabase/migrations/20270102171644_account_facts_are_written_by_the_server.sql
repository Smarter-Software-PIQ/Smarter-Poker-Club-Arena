-- 20270102171644_account_facts_are_written_by_the_server.sql
--
-- ACCOUNT FACTS ARE WRITTEN BY THE SERVER (2027-01-02)
--
-- Permission corrected. A player's sign-up date and lifetime hands are set by
-- the server, and the birthday follows the rule fn_set_my_birthday already has:
-- 18 and over, and set once. fn_protect_profile_username_and_gate, the trigger
-- that already checks a player's own profile save, now checks these too.
--
-- A save that carries the value the row already holds passes, so Edit Profile,
-- which sends every field each time, is not affected. A save without a birthday
-- keeps the date on the row. Server routes, the triggers that count hands, the
-- age gate, account creation and account closing run as trusted roles and return
-- before these checks. No existing row is changed.
--
-- premium_feature_access is written by the server only. A policy and grants left
-- from before that are removed.
--
-- Proof: tests/unit/accountFactsAreWrittenByTheServer.pg.test.ts
--
-- @live-proof: md5(pg_get_functiondef('public.fn_protect_profile_username_and_gate()'::regprocedure)) = '451b30dd52c0b49853b5361385db4162' AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.premium_feature_access'::regclass AND polname='Users can insert own premium access') AND NOT has_table_privilege('authenticated','public.premium_feature_access','UPDATE') AND NOT has_table_privilege('authenticated','public.premium_feature_access','DELETE')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $account_facts$
DECLARE
  c_sig constant regprocedure := 'public.fn_protect_profile_username_and_gate()'::regprocedure;
  c_old1 constant text := $o1$  -- Gate transition guard: false→true (or INSERT-with-true) requires all fields
$o1$;
  c_new1 constant text := $n1$  -- Account facts are written by the server (2027-01-02). A save may carry the
  -- value the row already holds; only a changed one is refused.
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.total_hands_played := 0;
  ELSIF NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.total_hands_played IS DISTINCT FROM OLD.total_hands_played THEN
    RAISE EXCEPTION 'Sign-Up Date And Hands Played Are Set By The Server.'
      USING ERRCODE = '42501';
  ELSIF NEW.birthday IS NULL THEN
    -- A form that did not load the date must not clear it.
    NEW.birthday := OLD.birthday;
  END IF;
  -- The same rule as fn_set_my_birthday: 18 and over, and set once.
  IF NEW.birthday IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.birthday IS DISTINCT FROM OLD.birthday) THEN
    IF TG_OP = 'UPDATE' AND OLD.birthday IS NOT NULL THEN
      RAISE EXCEPTION 'Your Birthday Is Already Set And Cannot Be Changed Here.'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.birthday > CURRENT_DATE OR NEW.birthday < DATE '1900-01-01' THEN
      RAISE EXCEPTION 'That Birthday Is Not A Valid Date.' USING ERRCODE = '22023';
    END IF;
    IF date_part('year', age(CURRENT_DATE, NEW.birthday))::int < 18 THEN
      RAISE EXCEPTION 'You Must Be 18 Or Older.' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Gate transition guard: false→true (or INSERT-with-true) requires all fields
$n1$;
  v_def text := pg_get_functiondef(c_sig);
  v_before record;
BEGIN
  IF md5(v_def) <> 'ecdd0802b716bf8beee94924d13e9ca4' THEN
    RAISE EXCEPTION '% is not the pinned text (md5 %)', c_sig, md5(v_def);
  END IF;
  IF NOT ((length(v_def)-length(replace(v_def,c_old1,'')))/length(c_old1)=1) THEN
    RAISE EXCEPTION '% does not hold each edited line exactly once', c_sig;
  END IF;
  SELECT p.proacl::text AS acl, p.proowner, p.prosecdef, p.proconfig
    INTO v_before FROM pg_proc p WHERE p.oid = c_sig;

  EXECUTE replace(v_def, c_old1, c_new1);

  IF md5(pg_get_functiondef(c_sig)) <> '451b30dd52c0b49853b5361385db4162' THEN
    RAISE EXCEPTION '% does not read back as the postimage (md5 %)', c_sig, md5(pg_get_functiondef(c_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = c_sig
                    AND p.proacl::text IS NOT DISTINCT FROM v_before.acl
                    AND p.proowner = v_before.proowner
                    AND p.prosecdef = v_before.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM v_before.proconfig) THEN
    RAISE EXCEPTION '% owner, security, settings or grants moved', c_sig;
  END IF;
END $account_facts$;

DROP POLICY IF EXISTS "Users can insert own premium access" ON public.premium_feature_access;
REVOKE INSERT, UPDATE, DELETE ON public.premium_feature_access FROM PUBLIC, anon, authenticated;

COMMIT;
