\set ON_ERROR_STOP 1
-- hook: not judged
SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.4"},"user":{"email":"a@b.co","app_metadata":{"provider":"google"}}}') AS oauth;
-- observe, no pass -> allowed, counted
SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.4"},"user":{"email":"a@b.co","app_metadata":{"provider":"email"}}}') AS observe_no_pass;
UPDATE smarter_private.front_door_settings SET value='enforce' WHERE key='signup_hook_mode';
SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.5"},"user":{"email":"x@b.co","app_metadata":{"provider":"email"}}}') AS enforce_no_pass;
SELECT public.fn_front_door_pass_issue('X@B.co ', 'signup', 'a:0123456789abcdef0123');
SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.5"},"user":{"email":"x@b.co","app_metadata":{"provider":"email"}}}') AS enforce_pass;
-- address limit: 5/h; already 2 on 1.2.3.5
SELECT public.fn_front_door_pass_issue('y@b.co', 'signup', NULL);
SELECT count(*) FILTER (WHERE r ? 'error') AS with_pass_refused FROM (SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.5"},"user":{"email":"y@b.co","app_metadata":{"provider":"email"}}}') r FROM generate_series(1,8)) s;
SELECT r->'error'->>'http_code' code, count(*) FROM (SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.6"},"user":{"email":"nopass@b.co","app_metadata":{"provider":"email"}}}') r FROM generate_series(1,7)) s GROUP BY 1 ORDER BY 1;
-- pre-confirmed (service) passes
SELECT public.fn_auth_before_user_created('{"metadata":{"ip_address":"1.2.3.5"},"user":{"email":"z@b.co","email_confirmed_at":"2026-01-01T00:00:00Z","app_metadata":{"provider":"email"}}}') AS preconfirmed;
-- broken settings -> fail open
SELECT public.fn_auth_before_user_created('"just a string"'::jsonb) AS weird;
SELECT outcome, n FROM smarter_private.front_door_daily_outcomes ORDER BY outcome;
SELECT count(*) AS raw_email_stored FROM smarter_private.front_door_passes WHERE email_key ILIKE '%@%';
-- privileges
SELECT has_function_privilege('anon','public.fn_auth_before_user_created(jsonb)','EXECUTE') anon_hook, has_function_privilege('supabase_auth_admin','public.fn_auth_before_user_created(jsonb)','EXECUTE') auth_hook, has_function_privilege('authenticated','public.fn_csp_report_record(text,jsonb)','EXECUTE') auth_csp, has_function_privilege('service_role','public.fn_csp_report_record(text,jsonb)','EXECUTE') sr_csp;
-- csp: reject query strings and bad reporter
SELECT public.fn_csp_report_record('a:0123456789abcdef0123', '[{"disposition":"enforce","directive":"script-src-elem","blocked":"https://evil.example","page":"/hub?token=1"},{"disposition":"enforce","directive":"script-src-elem","blocked":"https://evil.example","page":"/hub"}]');
DO $$ BEGIN PERFORM public.fn_csp_report_record('1.2.3.4', '[]'); RAISE EXCEPTION 'raw address accepted'; EXCEPTION WHEN invalid_parameter_value THEN RAISE NOTICE 'raw reporter refused'; END $$;
-- spike: 5 reporters on 3 pages
SELECT r->'alerts' FROM (SELECT public.fn_csp_report_record('a:'||lpad(to_hex(g),20,'0'), jsonb_build_array(jsonb_build_object('disposition','enforce','directive','script-src-elem','blocked','https://evil.example','page','/p'||(g%3)))) r, g FROM generate_series(2,5) g ORDER BY g) s;
-- re-send: no second alert in 6h
SELECT public.fn_csp_report_record('a:ffffffffffffffffffff', '[{"disposition":"enforce","directive":"script-src-elem","blocked":"https://evil.example","page":"/p9"}]')->'alerts' AS realert;
-- report-only never alerts
SELECT jsonb_array_length(r->'alerts') FROM (SELECT public.fn_csp_report_record('a:'||lpad(to_hex(g),20,'0'), '[{"disposition":"report","directive":"img-src","blocked":"https://img.example","page":"/x"}]'::jsonb || jsonb_build_array(jsonb_build_object('disposition','report','directive','img-src','blocked','https://img.example','page','/y'||g))) r FROM generate_series(1,8) g) s ORDER BY 1 DESC LIMIT 1;
SELECT directive, blocked, total_count, cardinality(window_reporters) rep, window_pages, sample_pages FROM smarter_private.csp_violation_shapes ORDER BY directive;
