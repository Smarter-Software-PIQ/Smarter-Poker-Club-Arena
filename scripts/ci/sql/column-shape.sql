-- THE SHAPE OF PRODUCTION'S LARGE TABLES, WITHOUT ONE PLAYER'S DATA (2026-12-26).
--
-- Read by the trusted capture job of window-migrations-install-before-merge.yml (default branch only, read-only,
-- short statement limit) and loaded by scripts/ci/full-ledger/fill.sql, so the invented rows of the full copy hold
-- production's share of NULLs and of each state. Until today every nullable column there was NULL and every status
-- column held its first allowed value: tables.tournament_id was never set, every collusion row was 'open', and a
-- migration's self-check selected a different share of the copy than of production.
--
-- What leaves production, per column of each table with at least 20,000 rows:
--   null_frac                    the planner's own share of NULLs (a number)
--   vals / freqs                 the most common values and their shares, ONLY for a boolean, an enum, or a text
--                                column whose every common value is spelled in one of the table's CHECK rules
--                                (a state the schema itself names: 'open', 'settled'). Nothing else is copied.
SELECT COALESCE(json_agg(row_to_json(t) ORDER BY t.schemaname, t.relname, t.attname), '[]'::json)
FROM (
  SELECT s.schemaname, s.tablename AS relname, s.attname, round(s.null_frac::numeric, 4) AS null_frac,
         CASE WHEN shape.named THEN s.most_common_vals::text::text[] END AS vals,
         CASE WHEN shape.named THEN s.most_common_freqs END AS freqs
    FROM pg_catalog.pg_stats s
    JOIN pg_catalog.pg_namespace n ON n.nspname = s.schemaname
    JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = s.tablename AND c.relkind = 'r'
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = s.attname AND NOT a.attisdropped
    JOIN pg_catalog.pg_type y ON y.oid = a.atttypid
    CROSS JOIN LATERAL (
      SELECT s.most_common_vals IS NOT NULL AND (
               y.typname = 'bool' OR y.typtype = 'e'
               OR (y.typname IN ('text', 'varchar') AND NOT EXISTS (
                     SELECT 1 FROM unnest(s.most_common_vals::text::text[]) v
                      WHERE NOT EXISTS (
                        SELECT 1 FROM pg_catalog.pg_constraint k
                         WHERE k.conrelid = c.oid AND k.contype = 'c'
                           AND position(quote_literal(v) IN pg_catalog.pg_get_constraintdef(k.oid)) > 0)))
             ) AS named
    ) shape
   WHERE s.schemaname IN ('public', 'smarter_private') AND NOT s.inherited AND c.reltuples >= 20000
     AND (s.null_frac > 0 OR shape.named)
) t;
