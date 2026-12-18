# tests/manual-ddl-is-refused-outside-the-protected-route.law.test.ts

Production refuses every non-temporary DDL command from a postgres-family session that is not the protected migration route (the applier's claimed transaction, its single CONCURRENTLY index preamble, the management API migration envelope, or the recorded one-transaction override), with a refusal that names the route; temporary objects, GRANT/REVOKE, REFRESH MATERIALIZED VIEW, pg_cron, Supabase's own roles and every SELECT pass; native proof on PostgreSQL 16 and 17.
