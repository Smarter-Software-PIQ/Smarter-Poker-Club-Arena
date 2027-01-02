-- What runs inside a hand save, read from production's catalog. SELECT only.
-- The answer is the `names` of scripts/ci/hand-save-functions.json; `read_after` is the newest
-- installed migration when it was read. Then: node scripts/ci/engine-database-surface.mjs --write
-- `never_waits` is NEVER_WAITS in engine-database-surface.mjs.
WITH RECURSIVE bodies AS MATERIALIZED (
  SELECT p.proname::text COLLATE "C" AS name,
         regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', ' ', 'g'), '--[^\n]*', ' ', 'g') AS body
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'smarter_private') AND p.prokind IN ('f', 'p')
), followed AS MATERIALIZED (
  SELECT DISTINCT name FROM bodies
   WHERE name !~ '(^|_)(promos?|rewards?|bonus|vip|referrals?|notify|notifications?|incidents?|alerts?)(_|$)'
), calls AS MATERIALIZED (
  SELECT DISTINCT b.name AS caller, m[1] COLLATE "C" AS called
    FROM bodies b, regexp_matches(b.body, '([a-z_][a-z0-9_]*)\s*\(', 'g') m
   WHERE m[1] COLLATE "C" IN (SELECT name FROM followed)
), reached AS (
  SELECT name COLLATE "C" AS name
    FROM unnest(ARRAY['fn_ca_commit_hand_submission', 'fn_ca_commit_hand_settlement']) AS name
  UNION
  SELECT c.called FROM reached r JOIN calls c ON c.caller = r.name
)
SELECT jsonb_pretty(to_jsonb(array_agg(name ORDER BY name))) AS names,
       (SELECT max(version) FROM supabase_migrations.schema_migrations WHERE version ~ '^\d{14}$') AS read_after
  FROM reached;
