-- Every other table that is large in production gets rows here too, so that a path which starts to scan
-- one of them is seen even though nobody thought of that table when world.sql was written.
-- fullsize.stat is the captured row count of each table (counts only); rows are invented from the column types.
-- Half the rows name the players the paths are about. A table whose own rules refuse invented rows is
-- listed in fullsize.unfilled, and measure.py prints how many there are.
\set ON_ERROR_STOP 1
SET client_min_messages = warning;
SET synchronous_commit = off;
CALL fullsize.bulk(true);
CREATE TABLE fullsize.unfilled (rel text, why text);
CREATE TABLE fullsize.filled (rel text, n integer);
DO $$
DECLARE
  t record; c record; cols text; vals text; v text; allowed text; has_row boolean; added integer;
BEGIN
  FOR t IN
    SELECT k.oid, format('%I.%I', s.schemaname, s.relname) AS rel
      FROM fullsize.stat s JOIN pg_namespace n ON n.nspname = s.schemaname
      JOIN pg_class k ON k.relnamespace = n.oid AND k.relname = s.relname AND k.relkind = 'r'
     WHERE s.est_rows >= 20000 AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = k.oid AND i.indisexclusion)
     ORDER BY s.est_rows DESC
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', t.rel) INTO has_row;
    CONTINUE WHEN has_row;
    cols := ''; vals := '';
    FOR c IN
      SELECT a.attname, y.typname, y.typtype, y.oid AS typ, a.attnotnull, a.atthasdef, a.attidentity
        FROM pg_attribute a JOIN pg_type y ON y.oid = a.atttypid
       WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity = ''
       ORDER BY a.attnum
    LOOP
      v := CASE
        WHEN c.typname = 'uuid' AND c.attname = 'club_id' THEN 'fullsize.id(''club'')'
        WHEN c.typname = 'uuid' AND c.attname ~ '(user|player|member|horse|agent|winner|loser|profile|recipient|actor)(_id)?$'
          THEN 'fullsize.u(CASE WHEN n % 2 = 0 THEN (ARRAY[10,20,101,102,105,106,109,120])[1 + n / 2 % 8] ELSE 125 + n % 976 END)'
        WHEN c.typname IN ('timestamptz', 'timestamp') AND (c.attnotnull OR c.attname = 'created_at') THEN 'now() - random() * interval ''50 days'''
        WHEN NOT c.attnotnull OR c.atthasdef THEN NULL
        WHEN c.typname = 'uuid' THEN 'gen_random_uuid()'
        WHEN c.typname = 'date' THEN 'current_date - n % 50'
        WHEN c.typname IN ('int2') THEN '1'
        WHEN c.typname IN ('int4', 'int8', 'numeric', 'float4', 'float8') THEN 'n'
        WHEN c.typname = 'bool' THEN 'false'
        WHEN c.typname IN ('jsonb', 'json') THEN quote_literal('{}')
        WHEN c.typname = 'xid8' THEN 'n::text::xid8'
        WHEN c.typname LIKE '\_%' THEN quote_literal('{}')
        WHEN c.typname = 'bytea' THEN 'decode(md5(n::text), ''hex'')'
        WHEN c.typtype = 'e' THEN quote_literal((SELECT enumlabel FROM pg_enum WHERE enumtypid = c.typ ORDER BY enumsortorder LIMIT 1))
        ELSE '''x'' || n' END;
      CONTINUE WHEN v IS NULL;
      IF c.typname IN ('text', 'varchar') THEN
        SELECT (regexp_match(pg_get_constraintdef(k.oid), '\(' || c.attname || ' = (?:ANY \(ARRAY\[)?''([^'']+)''::'))[1] INTO allowed
          FROM pg_constraint k WHERE k.conrelid = t.oid AND k.contype = 'c'
           AND pg_get_constraintdef(k.oid) ~ ('\(' || c.attname || ' = (ANY \(ARRAY\[)?''') LIMIT 1;
        IF allowed IS NOT NULL THEN v := quote_literal(allowed);
        ELSIF c.attname ~ '(hash|sha256|md5|digest)' THEN v := 'encode(sha256(n::text::bytea), ''hex'')'; END IF;
      END IF;
      cols := cols || format(', %I', c.attname); vals := vals || format(', (%s)::%s', v, format_type(c.typ, NULL));
    END LOOP;
    -- A number that must stay small (a level, a seat) gets a second try as 1.
    FOR v IN SELECT unnest(ARRAY[vals, replace(vals, ', (n)::', ', (1)::')]) LOOP
      BEGIN
        EXECUTE format('INSERT INTO %s (%s) SELECT %s FROM generate_series(1, 4000) n ON CONFLICT DO NOTHING', t.rel, substr(cols, 3), substr(v, 3));
        GET DIAGNOSTICS added = ROW_COUNT;
        DELETE FROM fullsize.unfilled WHERE rel = t.rel;
        INSERT INTO fullsize.filled VALUES (t.rel, added);
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        INSERT INTO fullsize.unfilled VALUES (t.rel, SQLERRM);
      END;
    END LOOP;
  END LOOP;
END $$;
CALL fullsize.bulk(false);
