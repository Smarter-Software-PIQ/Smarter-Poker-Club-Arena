-- Each line must read t after the migration.
SELECT NOT has_function_privilege('authenticated', 'public.trgfn_award_follow()', 'EXECUTE');
SELECT NOT has_function_privilege('authenticated', 'public.zz_closed_period_is_immutable()', 'EXECUTE');
SELECT NOT has_function_privilege('anon', 'public.trgfn_award_follow()', 'EXECUTE');
SELECT has_function_privilege('service_role', 'public.trgfn_award_follow()', 'EXECUTE');
SELECT has_function_privilege('service_role', 'public.zz_closed_period_is_immutable()', 'EXECUTE');
SELECT has_function_privilege('authenticated', 'public.fn_unlisted_reader()', 'EXECUTE');
