\set ON_ERROR_STOP 1
SELECT public.fn_retention_sweep(5000) AS run1;
SELECT public.fn_retention_sweep(5000) AS run2;
SELECT public.fn_retention_sweep(5000) AS run3;
SELECT count(*) FILTER (WHERE created_at < now()-interval '30 days' AND ip_address NOT LIKE 'h:%') raw_old, count(*) FILTER (WHERE created_at > now()-interval '29 days' AND ip_address LIKE 'h:%') hashed_young, count(*) FILTER (WHERE action_type='chip_transfer') money_rows, count(*) total FROM action_audit_logs;
SELECT device_id, ip, user_agent FROM anti_cheat_device_sightings ORDER BY device_id;
SELECT host(ip_address), user_agent, last_active < now()-interval '30 days' old FROM user_sessions ORDER BY last_active;
SELECT ip_address FROM pwa_prompt_log ORDER BY responded_at;
SELECT ip_address, user_agent FROM admin_audit_log ORDER BY created_at;
SELECT ip_address, user_agent, amount FROM audit_trail;
SELECT erased_by, source_table, old_row->>'ip_address' ip, old_row->>'user_agent' ua FROM ca_audit_erasure_log;
SELECT (SELECT count(*) FROM client_crash_log) crash, (SELECT count(*) FROM client_shell_telemetry) shell, (SELECT count(*) FROM signup_errors_archive) signup_err;
SELECT table_name, count(*) FILTER (WHERE created_at < now()-interval '180 days') old, count(*) FROM data_audit_log GROUP BY 1 ORDER BY 1;
-- append-only still enforced afterwards
DO $$ BEGIN UPDATE admin_audit_log SET action='x'; RAISE EXCEPTION 'append-only not restored'; EXCEPTION WHEN SQLSTATE 'P0403' THEN RAISE NOTICE 'append-only still enforced'; END $$;
SELECT jobname, schedule FROM cron.job;
SELECT has_function_privilege('service_role','public.fn_retention_sweep(integer)','EXECUTE') sr, has_function_privilege('anon','public.fn_retention_sweep(integer)','EXECUTE') anon;
