-- READ ONLY. Run only after protected Apply Merged Migration has succeeded.
-- This is an installation contract, not a synthetic message or push.
WITH expected(signature,body_md5,argument_defaults,expected_config) AS (
  VALUES
    ('public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb)','3fead43f34dafb1e57c6fac07811bb10',2,ARRAY['search_path=public, extensions']),
    ('public.fn_send_message_once(uuid,uuid,uuid,text,text,jsonb,text)','6d26e1ac7e442581c2fe16cf9155f3b8',0,ARRAY['search_path=pg_catalog, public, extensions']),
    ('public.fn_claim_message_push(uuid,uuid)','ca11cd7b8ce45fec28af3ed7faca0334',0,ARRAY['search_path=pg_catalog, public'])
), functions AS (
  SELECT e.*,p.oid IS NOT NULL AS present,md5(p.prosrc) AS installed_body_md5,
    COALESCE(md5(p.prosrc)=e.body_md5,false) AS body_exact,
    p.prosecdef AS security_definer,p.proconfig,p.pronargdefaults,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
    has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
    has_function_privilege('service_role',p.oid,'EXECUTE') AS service_execute,
    NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute_revoked
  FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
), receipt AS (
  SELECT c.relrowsecurity,
    NOT has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS anon_revoked,
    NOT has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS authenticated_revoked,
    EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid
      AND a.attname='notification_ids' AND a.atttypid='uuid[]'::regtype
      AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped) AS nullable_uuid_array_no_default,
    EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid
      AND k.conname='messenger_send_notification_ids_one_dimension'
      AND k.contype='c' AND k.convalidated) AS delivery_ids_constraint_validated,
    EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid
      AND k.conname='messenger_send_notification_ids_one_dimension'
      AND k.contype='c' AND k.convalidated
      AND pg_get_constraintdef(k.oid)='CHECK (((notification_ids IS NULL) OR ((COALESCE(array_ndims(notification_ids), 1) = 1) AND (array_position(notification_ids, NULL::uuid) IS NULL))))'
    ) AS delivery_ids_constraint_exact,
    (SELECT jsonb_agg(jsonb_build_object('name',k.conname,'definition',pg_get_constraintdef(k.oid),'validated',k.convalidated)
      ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid=c.oid) AS constraints
  FROM pg_class c WHERE c.oid=to_regclass('public.messenger_send_requests')
)
SELECT jsonb_build_object(
  'checked_at',clock_timestamp(),
  'migration_recorded',EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations
    WHERE version='20261210202312' AND name='messenger_send_commits_notification_intent'),
  'all_three_bodies_exact',(SELECT count(*)=3 AND bool_and(body_exact AND security_definer) FROM functions),
  'arguments_compatible',(SELECT bool_and(pronargdefaults=argument_defaults) FROM functions),
  'function_configuration_exact',(SELECT bool_and(proconfig=expected_config) FROM functions),
  'service_only_acls',(SELECT bool_and(anon_execute IS FALSE AND authenticated_execute IS FALSE
    AND service_execute IS TRUE AND public_execute_revoked) FROM functions),
  'receipt_contract',(SELECT relrowsecurity AND anon_revoked AND authenticated_revoked
    AND nullable_uuid_array_no_default AND delivery_ids_constraint_validated
    AND delivery_ids_constraint_exact FROM receipt),
  'functions',(SELECT jsonb_agg(to_jsonb(f) ORDER BY signature) FROM functions f),
  'receipt_table',(SELECT to_jsonb(r) FROM receipt r)
) AS installation_proof;
