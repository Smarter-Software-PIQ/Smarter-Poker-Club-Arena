-- One PL/pgSQL body, judged by plpgsql_check at every kind of trigger it serves.
-- Read by scripts/ci/plpgsql-check-changed.sh, in its own session, before its
-- two questions. Nothing here outlives that session.
--
-- A trigger function can serve several tables, and triggers whose transition
-- tables have different names: an INSERT trigger has no old table, a DELETE
-- trigger no new one. Each different pair of table and names is one shape. A
-- body that reads what a shape does not have fails when that trigger fires, so
-- it is refused. A body that first asks which trigger it is running for reads it
-- only where it exists, and the checker cannot follow that question, so:
--   * it asks for the operation (TG_OP, TG_WHEN, TG_LEVEL): a statement is wrong
--     when it fails at every shape of one table;
--   * it asks for the table (TG_TABLE_NAME, TG_RELID, ...): a statement is wrong
--     when it fails for every table;
--   * it asks neither: a statement is wrong when it fails at one shape.
-- plpgsql_check names a line, not a statement. A line with one statement is that
-- statement. A line with several (IF TG_TABLE_NAME = 'a' THEN x := NEW.id; ELSE
-- x := NEW.grant_id; END IF;) is told apart by the SQL it reports or, where it
-- reports none, by the message: two right branches of production's own bodies
-- were added together and refused (2027-01-01).
-- What fails at some shapes of a body that asks is returned as a note, so it is
-- seen and never called proven.
CREATE OR REPLACE FUNCTION pg_temp.ca_judge(p_fn oid, p_rel oid, p_ns text)
RETURNS TABLE(verdict text, lineno integer, state text, message text, q text, shapes text)
LANGUAGE plpgsql AS $judge$
DECLARE
  v_body text;
  v_lines text[];
  v_op boolean;
  v_table boolean;
  v_shapes jsonb;
  s record;
  c record;
BEGIN
  SELECT regexp_replace(regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g'), '''[^'']*''', '''''', 'g')
    INTO v_body FROM pg_proc p WHERE p.oid = p_fn;
  SELECT regexp_split_to_array(p.prosrc, E'\n') INTO v_lines FROM pg_proc p WHERE p.oid = p_fn;
  v_op := v_body ~* '\mtg_(op|when|level|name|argv|nargs)\M';
  v_table := v_body ~* '\mtg_(table_name|relname|relid|table_schema|name|argv|nargs)\M';
  -- A partition's copy of its parent's trigger is the parent's.
  SELECT jsonb_agg(DISTINCT jsonb_build_object('rel', t.tgrelid, 'old', t.tgoldtable, 'new', t.tgnewtable)) INTO v_shapes
    FROM pg_trigger t
   WHERE t.tgfoid = p_fn AND NOT t.tgisinternal AND t.tgparentid = 0 AND (p_rel = 0 OR t.tgrelid = p_rel);
  v_shapes := coalesce(v_shapes, jsonb_build_array(jsonb_build_object('rel', p_rel, 'old', NULL, 'new', NULL)));

  SET LOCAL client_min_messages = warning;
  CREATE TEMP TABLE IF NOT EXISTS ca_found (rel oid, shape text, level text, lineno integer, state text, message text, q text, stmt text);
  DELETE FROM ca_found;
  FOR s IN SELECT x.rel, x.old, x.new, CASE WHEN x.rel = 0 THEN '' ELSE
                  concat_ws(' ', x.rel::regclass::text, 'OLD TABLE ' || x.old, 'NEW TABLE ' || x.new) END AS shape
             FROM jsonb_to_recordset(v_shapes) AS x(rel oid, old name, new name)
  LOOP
    FOR c IN EXECUTE format(
      'SELECT level, sqlstate, message, lineno, coalesce(query, '''') AS q
         FROM %I.plpgsql_check_function_tb($1, $2, fatal_errors => false,
              other_warnings => false, performance_warnings => false,
              extra_warnings => false, security_warnings => false,
              oldtable => $3, newtable => $4)', p_ns)
      USING p_fn::regprocedure, s.rel::regclass, s.old, s.new
    LOOP
      INSERT INTO ca_found VALUES (s.rel, s.shape, c.level, coalesce(c.lineno, 0), coalesce(c.sqlstate, ''), c.message, left(c.q, 400),
        CASE WHEN regexp_replace(regexp_replace(coalesce(v_lines[c.lineno], ''), '''[^'']*''', '''''', 'g'), '--.*$', '')
                  ~* '(;|\m(then|else|begin|loop)\M)\s*[^\s;]'
             THEN coalesce(nullif(c.q, ''), c.message) ELSE '' END);
    END LOOP;
  END LOOP;

  RETURN QUERY
  WITH shape AS (
    SELECT x.rel, count(*) AS n FROM jsonb_to_recordset(v_shapes) AS x(rel oid) GROUP BY x.rel
  ), statement AS (
    SELECT DISTINCT f.lineno, f.stmt FROM ca_found f WHERE f.level = 'error'
  ), by_rel AS (
    SELECT l.lineno, l.stmt, h.rel,
           (SELECT count(DISTINCT f.shape) FROM ca_found f
             WHERE f.level = 'error' AND f.lineno = l.lineno AND f.stmt = l.stmt AND f.rel = h.rel) AS bad, h.n
      FROM statement l CROSS JOIN shape h
  ), rel_fails AS (
    SELECT b.lineno, b.stmt, CASE WHEN v_op THEN b.bad = b.n ELSE b.bad > 0 END AS fails FROM by_rel b
  ), wrong AS (
    SELECT x.lineno, x.stmt, CASE WHEN v_table THEN bool_and(x.fails) ELSE bool_or(x.fails) END AS is_wrong
      FROM rel_fails x GROUP BY x.lineno, x.stmt
  )
  SELECT CASE WHEN f.level <> 'error' THEN 'WARNING' WHEN w.is_wrong THEN 'ERROR' ELSE 'NOTE' END,
         f.lineno, f.state, f.message, min(f.q), string_agg(DISTINCT f.shape, ', ')
    FROM ca_found f LEFT JOIN wrong w ON w.lineno = f.lineno AND w.stmt = f.stmt
   GROUP BY 1, 2, 3, 4 ORDER BY 2, 1, 3, 4;
END $judge$;
