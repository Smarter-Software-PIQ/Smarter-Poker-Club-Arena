-- Every line must read t.
SELECT NOT has_function_privilege('authenticated', 'public.fn_ca_club_user_reporting_scope(uuid, uuid)', 'EXECUTE') AS reporting_scope_closed;
SELECT has_function_privilege('service_role', 'public.fn_ca_club_user_reporting_scope(uuid, uuid)', 'EXECUTE') AS reporting_scope_service_kept;
SELECT NOT has_function_privilege('anon', 'public.get_home_group_public_detail(text, uuid, integer)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.get_home_group_public_detail(text, uuid, integer)', 'EXECUTE') AS public_detail_closed;
SELECT has_function_privilege('service_role', 'public.get_home_group_public_detail(text, uuid, integer)', 'EXECUTE') AS public_detail_service_kept;
SELECT NOT has_function_privilege('authenticated', 'public.ca_gto_v31_revoke_input_bundle(uuid, text)', 'EXECUTE') AS bundle_closed;
SELECT NOT has_function_privilege('service_role', 'public.ca_gto_v31_revoke_input_bundle(uuid, text)', 'EXECUTE') AS bundle_service_not_widened;
SELECT has_function_privilege('service_role', 'public.fn_spin_owner_kind(uuid)', 'EXECUTE') AS public_only_service_kept;
SELECT NOT has_function_privilege('anon', 'public.fn_spin_owner_kind(uuid)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.fn_spin_owner_kind(uuid)', 'EXECUTE') AS public_grant_closed;
SELECT has_function_privilege('authenticated', 'public.fn_batch_club_member_counts(uuid[])', 'EXECUTE')
   AND has_function_privilege('anon', 'public.fn_batch_club_member_counts(uuid[])', 'EXECUTE') AS unlisted_definer_untouched;
SELECT has_function_privilege('postgres', 'public.fn_ca_club_user_reporting_scope(uuid, uuid)', 'EXECUTE') AS owner_kept;
