-- Catalog readback for the 2026-12-10 atomic-function migrations. Read-only.
--   bash scripts/dev/rehearse-migration.sh tests/sql/atomic-functions-2026-12-10/verify.sql --wait
-- Every row must read ok = true.
SELECT n, what, ok FROM (VALUES
 (1, 'the four new functions are server only',
     (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('fn_promo_code_claim', 'fn_promo_code_release', 'fn_commander_desk_patch', 'fn_commander_record_tournament_payouts')
        AND p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE')
        AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) = 4),
 (2, 'fn_nit_check asks who is calling, and keeps its grants',
     (SELECT prosrc ~ 'p_user_id IS DISTINCT FROM auth\.uid\(\)' FROM pg_proc WHERE oid = 'public.fn_nit_check(uuid,uuid,timestamptz)'::regprocedure)
     AND has_function_privilege('authenticated', 'public.fn_nit_check(uuid,uuid,timestamptz)', 'EXECUTE')
     AND NOT has_function_privilege('anon', 'public.fn_nit_check(uuid,uuid,timestamptz)', 'EXECUTE')),
 (3, 'the five mystery bounty readers ask fn_ca_can_read_tournament_roster',
     (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('fn_mystery_bounty_awards', 'fn_mystery_bounty_inventory', 'fn_mystery_bounty_leaderboard', 'fn_mystery_bounty_offer', 'fn_mystery_bounty_table_state')
        AND p.prosrc ~ 'fn_ca_can_read_tournament_roster' AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) = 5),
 (4, 'user_mfa_factors.proof_epoch exists and no browser role reads it',
     EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_mfa_factors' AND column_name = 'proof_epoch' AND data_type = 'integer')
     AND NOT has_column_privilege('authenticated', 'public.user_mfa_factors', 'proof_epoch', 'SELECT')
     AND NOT has_column_privilege('anon', 'public.user_mfa_factors', 'proof_epoch', 'SELECT')),
 (5, 'fn_ca_fund_club takes the mint lock and reads the policy, and stays server only',
     (SELECT prosrc ~ 'ca_mint_ledger:chips' AND prosrc ~ 'per_operation_cap_chips' AND prosrc ~ 'rolling_24h_cap_chips'
        FROM pg_proc WHERE oid = 'public.fn_ca_fund_club(uuid,numeric,text,text)'::regprocedure)
     AND NOT has_function_privilege('authenticated', 'public.fn_ca_fund_club(uuid,numeric,text,text)', 'EXECUTE'))
) v(n, what, ok) ORDER BY n;
