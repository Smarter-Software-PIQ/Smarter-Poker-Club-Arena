#!/usr/bin/env bash
# STATIC CHECK OF EVERY PL/pgSQL FUNCTION A PULL REQUEST'S MIGRATIONS DEFINE
# (2026-11-19, incident d2d79c4f).
#
# CREATE FUNCTION checks only syntax. 20261118164000 installed a body whose
# INSERT read `FROM jsonb_array_elements(v_chairs) x` beside a PL/pgSQL variable
# named x; PostgreSQL refused the ambiguous reference only when the engine ran
# it, and every hand manifest capture failed for 52 minutes. plpgsql_check
# prepares every statement of a function without running it, so it names that
# error (42702) before merge, on every path, including the ones no probe reaches.
#
# Run after the migrations are installed into a THROWAWAY database (the window
# rehearsal's copy of production's schema, or the self-test's empty container).
#
#   REHEARSAL_PSQL  psql argv prefix for the throwaway database (stdin SQL)
#   MIG_DIR         directory holding the migration files
#   CHANGED         file listing the migration paths the pull request adds or modifies
#   INSTALLED       optional: file of the 14-digit versions production already holds
#                   (one per line, read by the rehearsal from production itself)
#
# A FILE WHOSE VERSION PRODUCTION ALREADY HOLDS DEFINES NOTHING NEW (2026-11-29,
# pull request #12438). Such a file is a recording of SQL that already ran: the
# installer never applies it again (the rehearsal reports it INSTALLED and
# installs nothing), so no body in it can reach production through this pull
# request. Recording 20261127210438 names fn_guard_managed_game_lifecycle through
# a pg_get_functiondef rewrite; this check then judged the function that was
# already in the copy and refused the recording for nine findings that were
# there before it. With INSTALLED given, a changed file whose version is in it
# is listed as INSTALLED and its functions are not judged here. The list comes
# from production, never from the pull request, so a pull request cannot excuse
# its own new body. Without INSTALLED, or with an unreadable one, every file is
# judged as before.
#
# A COLUMN CHANGE RE-CHECKS THE PL/pgSQL THAT READS THE TABLE (2026-12-22,
# player-to-player diamond gifts refused from 2026-12-05 to 2026-12-15).
# 20261110023653 widened diamond_transactions.amount to bigint by swapping the
# column (ADD wheel_amount64 bigint, DROP amount, RENAME wheel_amount64 TO
# amount). It defined no function that reads the journal, so nothing here
# judged fn_enforce_anti_farming_caps(), the BEFORE INSERT trigger that passes
# ABS(NEW.amount) to fn_check_anti_farming_gift_cap(uuid, uuid, integer). After
# the swap that call asked for (uuid, uuid, bigint), which does not exist, and
# every gift rolled back with 42883 until 20261214213812. So a changed file
# whose ALTER TABLE t adds, drops, renames or retypes a column (or renames t)
# also puts these bodies on trial:
#   - every PL/pgSQL trigger function attached to t, checked AS t's trigger
#     (NEW and OLD typed by t, not by whichever table it is attached to first);
#   - every other PL/pgSQL function whose body names t.
# Those bodies were already in production, so a finding they already had is
# not this pull request's: run once with BASELINE_OUT=<file> BEFORE the queue
# installs (the same changed files name the same tables), then again with
# BASELINE=<file> after it. A finding in the baseline is printed as
# pre-existing; a new one is an ERROR. Without a readable BASELINE every
# finding on those bodies is an ERROR (an unreadable baseline is not an empty
# one). An ALTER TABLE built at run time (EXECUTE format(...)) is not parsed.
#
# A DROPPED FUNCTION RE-CHECKS THE BODIES THAT CALL IT (2026-12-23, Club
# Commander checkouts). 20260513134044 dropped calculate_session_comps(uuid) as
# unused. Its caller was a trigger function, PostgreSQL records no dependency
# for a call made inside a body, and the migration only proved the function was
# gone: every checkout failed with 42883 until December. So every body that
# calls a function a changed file drops goes on trial the same way, with the
# same baseline. A drop that is recreated resolves again and passes. A SQL
# function that calls a name no function has any more is an ERROR too
# (plpgsql_check does not read SQL functions).
#
# A STATEMENT TRIGGER READS ITS TRANSITION TABLES (2027-01-01, migration
# 20270101062111). REFERENCING OLD TABLE AS a NEW TABLE AS b gives a trigger
# function two relations that exist nowhere else, so its body was refused with
# 42P01 for reading them. The names are read from the trigger and handed to
# plpgsql_check, which then knows their columns: a column they do not have and a
# name the trigger does not give are still refused.
#
#   BASELINE_OUT    optional: write the findings on the altered tables' functions
#                   to this file and exit 0 (judges nothing; run before installing)
#   BASELINE        optional: the file BASELINE_OUT wrote, read after installing
#
# Exit 0: no errors. Exit 1: at least one function has an error (named).
# A function plpgsql_check cannot judge (a trigger function with no trigger, an
# event-trigger function) is reported UNCHECKED by name; it is not a pass and
# not a failure (CLAUDE.md 10.86 rule 1). Warnings are printed, never fatal.
set -euo pipefail
: "${REHEARSAL_PSQL:?}" "${MIG_DIR:?}" "${CHANGED:?}"
read -r -a PSQL <<<"$REHEARSAL_PSQL"
say() { echo "$*" >&2; echo "$*" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

names=()
tables=()
dropped=()
already=()
while IFS= read -r path; do
  [ -n "$path" ] || continue
  f="$MIG_DIR/$(basename "$path")"
  [ -f "$f" ] || continue
  version="$(basename "$path" | grep -oE '^[0-9]{14}' || true)"
  if [ -n "$version" ] && [ -n "${INSTALLED:-}" ] && [ -f "$INSTALLED" ] && grep -qxF "$version" "$INSTALLED"; then
    already+=("$path")
    continue
  fi
  while IFS= read -r q; do
    case "$q" in TABLE:*) tables+=("${q#TABLE:}") ;; DROP:*) dropped+=("${q#DROP:}") ;; *) names+=("$q") ;; esac
  done < <(
    python3 - "$f" <<'PY'
import re, sys

sql = open(sys.argv[1], encoding='utf-8').read()

# Strip SQL line comments (-- ...) and nested block comments (/* ... */)
# while preserving single-quoted string literals.
out = []
i = 0
n = len(sql)
depth = 0
while i < n:
    if depth > 0:
        if sql[i:i+2] == '/*':
            depth += 1
            out.append('  ')
            i += 2
        elif sql[i:i+2] == '*/':
            depth -= 1
            out.append('  ')
            i += 2
        else:
            out.append('\n' if sql[i] == '\n' else ' ')
            i += 1
        continue
    if sql[i] == "'":
        out.append("'")
        i += 1
        while i < n:
            out.append(sql[i])
            if sql[i] == "'":
                if i + 1 < n and sql[i + 1] == "'":
                    out.append("'")
                    i += 2
                    continue
                i += 1
                break
            i += 1
        continue
    if sql[i:i+2] == '--':
        while i < n and sql[i] != '\n':
            out.append(' ')
            i += 1
        continue
    if sql[i:i+2] == '/*':
        depth = 1
        out.append('  ')
        i += 2
        continue
    out.append(sql[i])
    i += 1

code = ''.join(out)

found = set()
create_re = re.compile(
    r'\bcreate\s+(?:or\s+replace\s+)?function\s+'
    r'(?:("?)([a-z_][a-z0-9_]*)\1\s*\.\s*)?("?)([a-z_][a-z0-9_]*)\3\s*\(',
    re.IGNORECASE,
)
for m in create_re.finditer(code):
    schema = (m.group(2) or 'public').lower()
    name = m.group(4).lower()
    found.add(f'{schema}.{name}')

if re.search(r'\bexecute\b', code, re.IGNORECASE):
    read_only = {'md5', 'position', 'strpos', 'length'}
    fn_lit = r"'\s*(?:\"?([a-z_][a-z0-9_]*)\"?\s*\.\s*)?\"?([a-z_][a-z0-9_]*)\"?\s*(?:\([^']*\))?\s*'"
    rewrite_re = re.compile(
        r'pg_get_functiondef\s*\(\s*(?:'
        + fn_lit + r'\s*::\s*(?:pg_catalog\.)?regproc(?:edure)?\b'
        + r'|(?:pg_catalog\.)?to_regproc(?:edure)?\s*\(\s*' + fn_lit + r'\s*\)'
        + r'|cast\s*\(\s*' + fn_lit + r'\s+as\s+(?:pg_catalog\.)?regproc(?:edure)?\s*\)'
        + r')',
        re.IGNORECASE,
    )
    def enclosing_calls(pos):
        calls = []
        d = 0
        j = pos - 1
        while j >= 0 and code[j] != ';':
            if code[j] == ')':
                d += 1
            elif code[j] == '(':
                if d == 0:
                    cm = re.search(r'([a-z_][a-z0-9_]*)\s*$', code[max(0, j - 64):j], re.IGNORECASE)
                    calls.append(cm.group(1).lower() if cm else '')
                else:
                    d -= 1
            j -= 1
        return calls
    for m in rewrite_re.finditer(code):
        if any(c in read_only for c in enclosing_calls(m.start())):
            continue
        schema = (m.group(1) or m.group(3) or m.group(5) or 'public').lower()
        name = (m.group(2) or m.group(4) or m.group(6)).lower()
        found.add(f'{schema}.{name}')

for item in sorted(found):
    print(item)

# Tables whose columns this file adds, drops, renames or retypes, or that it
# renames (2026-12-22). One ALTER TABLE statement runs to the next semicolon.
alter_re = re.compile(
    r'\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?'
    r'(?:("?)([a-z_][a-z0-9_]*)\1\s*\.\s*)?("?)([a-z_][a-z0-9_]*)\3',
    re.IGNORECASE,
)
# Any action that changes which columns the table has, their names or types.
not_a_column = r'(?!(?:constraint|default|not|identity|expression|trigger|index|primary|unique|foreign|check|exclude)\b)'
type_re = re.compile(
    r'\balter\s+(?:column\s+)?"?[a-z_][a-z0-9_]*"?\s+(?:set\s+data\s+)?type\b'
    r'|\bdrop\s+(?:column\s+)?(?:if\s+exists\s+)?' + not_a_column + r'"?[a-z_]'
    r'|\badd\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?' + not_a_column + r'"?[a-z_][a-z0-9_]*"?\s+[a-z_]'
    r'|\brename\s+(?:column\s+)?(?:"?[a-z_][a-z0-9_]*"?\s+)?to\b',
    re.IGNORECASE,
)
tables = set()
for m in alter_re.finditer(code):
    end = code.find(';', m.end())
    stmt = code[m.end(): end if end >= 0 else len(code)]
    if type_re.search(stmt):
        tables.add(f"{(m.group(2) or 'public').lower()}.{m.group(4).lower()}")
for item in sorted(tables):
    print('TABLE:' + item)

# Functions this file drops, one statement at a time; several can share one DROP.
drops = set()
for m in re.finditer(r'\bdrop\s+(?:function|procedure|routine)\s+(?:if\s+exists\s+)?([^;]+)', code, re.IGNORECASE):
    for part in re.sub(r'\([^)]*\)', ' ', m.group(1)).split(','):
        n = re.match(r'\s*(?:"?([a-z_][a-z0-9_]*)"?\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?', part, re.IGNORECASE)
        if n:
            drops.add(f"{(n.group(1) or 'public').lower()}.{n.group(2).lower()}")
for item in sorted(drops):
    print('DROP:' + item)
PY
  )
done < "$CHANGED"

tables_list=""
if [ "${#tables[@]}" -gt 0 ]; then
  tables_list=$(printf '%s\n' "${tables[@]}" | sort -u | paste -sd, -)
fi
dropped_list=""
if [ "${#dropped[@]}" -gt 0 ]; then
  dropped_list=$(printf '%s\n' "${dropped[@]}" | sort -u | paste -sd, -)
fi
list=""
if [ "${#names[@]}" -gt 0 ]; then
  list=$(printf '%s\n' "${names[@]}" | sort -u | paste -sd, -)
fi

# The functions that read a table whose columns a changed file alters. Prints
# fn<TAB>table<TAB>verdict<TAB>key<TAB>detail; key leaves out the line number, so
# a baseline taken before the install matches the same finding after it.
check_tables() {
  "${PSQL[@]}" -X -q -At -F $'\t' -v ON_ERROR_STOP=1 -v tables="$tables_list" -v skip="$list" -v dropped="$dropped_list" <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'plpgsql_check') THEN
    CREATE EXTENSION plpgsql_check;
  END IF;
END $$;
-- THE MIGRATION HISTORY A BODY READS EXISTS HERE TOO (2026-11-21, incident
-- bb04ee5f). The throwaway copy is production's application schema only, so
-- supabase_migrations (owned by the platform, not dumped) is absent and every
-- body that reads its own prerequisite from schema_migrations - each hand
-- source-correction proof does - was refused 42P01 for a relation production
-- has. Give the copy the same relation, empty and with production's columns,
-- only when it is missing; nothing else is created and nothing is judged
-- against its rows.
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY, statements text[], name text,
  created_by text, idempotency_key text, rollback text[]
);
CREATE OR REPLACE FUNCTION pg_temp.ca_check_tables(p_tables text, p_skip text, p_dropped text)
RETURNS TABLE(fn text, rel text, verdict text, key text, detail text) LANGUAGE plpgsql AS $f$
DECLARE t text; v_rel regclass; r record; c record; v_ns text; v_name text; v_old name; v_new name;
BEGIN
  SELECT n.nspname INTO v_ns FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'plpgsql_check';
  FOREACH t IN ARRAY string_to_array(p_tables, ',')
    || ARRAY(SELECT 'drop:' || d FROM unnest(string_to_array(p_dropped, ',')) d) LOOP
    v_rel := CASE WHEN t LIKE 'drop:%' THEN NULL ELSE to_regclass(t) END;
    IF v_rel IS NULL AND t NOT LIKE 'drop:%' THEN
      fn := t; rel := t; verdict := 'UNCHECKED'; key := ''; detail := 'no such table in the copy'; RETURN NEXT; CONTINUE;
    END IF;
    FOR r IN
      -- Its own triggers, judged as triggers of THIS table.
      SELECT DISTINCT p.oid, p.oid::regprocedure::text AS sig, v_rel::oid AS relid
        FROM pg_trigger tg JOIN pg_proc p ON p.oid = tg.tgfoid
        JOIN pg_language l ON l.oid = p.prolang
       WHERE tg.tgrelid = v_rel AND NOT tg.tgisinternal AND l.lanname = 'plpgsql'
      UNION
      -- Every other PL/pgSQL body that names the table.
      SELECT p.oid, p.oid::regprocedure::text, 0::oid
        FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE l.lanname = 'plpgsql'
         AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
         AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname !~ '^pg_'
         AND t NOT LIKE 'drop:%'
         AND p.prosrc ~* ('\m' || split_part(t, '.', 2) || '\M')
      UNION
      -- Every body that calls a function this pull request drops: a trigger
      -- function on each table it serves, a SQL function by name alone.
      SELECT p.oid, p.oid::regprocedure::text, COALESCE(tg.tgrelid, 0)
        FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        JOIN pg_namespace n ON n.oid = p.pronamespace
        LEFT JOIN pg_trigger tg ON tg.tgfoid = p.oid AND NOT tg.tgisinternal
       WHERE t LIKE 'drop:%'
         AND l.lanname IN ('plpgsql', 'sql') AND p.prorettype <> 'event_trigger'::regtype
         AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
         AND p.prosrc ~* ('\m' || split_part(t, '.', 2) || '"?\s*\(')
       ORDER BY 2
    LOOP
      -- A body this pull request defines is judged in full by ca_check_named.
      SELECT n.nspname || '.' || p.proname INTO v_name FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.oid = r.oid;
      CONTINUE WHEN v_name = ANY (string_to_array(coalesce(p_skip, ''), ','));
      IF (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = r.oid) = 'sql' THEN
        fn := r.sig; rel := t; key := ''; detail := ''; verdict := 'CHECKED';
        IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE 'drop:' || n.nspname || '.' || p.proname = t) THEN
          verdict := 'ERROR'; key := r.sig || '|' || t || '|42883|gone';
          detail := format('42883: calls %s, and no function has that name any more', substr(t, 6));
        END IF;
        RETURN NEXT; CONTINUE;
      END IF;
      v_old := NULL; v_new := NULL;
      SELECT tg.tgoldtable, tg.tgnewtable INTO v_old, v_new
        FROM pg_trigger tg WHERE tg.tgfoid = r.oid AND tg.tgrelid = r.relid ORDER BY tg.oid LIMIT 1;
      BEGIN
        FOR c IN EXECUTE format(
          $q$SELECT sqlstate, message, lineno, coalesce(query, '') AS q
               FROM %I.plpgsql_check_function_tb($1, $2, fatal_errors => false,
                    other_warnings => false, performance_warnings => false,
                    extra_warnings => false, security_warnings => false,
                    oldtable => $3, newtable => $4)
              WHERE level = 'error'$q$, v_ns)
          USING r.oid::regprocedure, r.relid::regclass, v_old, v_new
        LOOP
          fn := r.sig; rel := t; verdict := 'ERROR';
          key := r.sig || '|' || t || '|' || coalesce(c.sqlstate, '') || '|' || c.message;
          detail := format('line %s %s: %s %s', coalesce(c.lineno::text, '?'), coalesce(c.sqlstate, ''),
                           c.message, left(regexp_replace(c.q, '\s+', ' ', 'g'), 200));
          RETURN NEXT;
        END LOOP;
      EXCEPTION WHEN OTHERS THEN
        fn := r.sig; rel := t; verdict := 'UNCHECKED'; key := ''; detail := SQLERRM; RETURN NEXT;
        CONTINUE;
      END;
      fn := r.sig; rel := t; verdict := 'CHECKED'; key := ''; detail := ''; RETURN NEXT;
    END LOOP;
  END LOOP;
END $f$;
SELECT fn, rel, verdict, key, detail FROM pg_temp.ca_check_tables(:'tables', :'skip', :'dropped');
SQL
}

if [ -n "${BASELINE_OUT:-}" ]; then
  : > "$BASELINE_OUT"
  say "### plpgsql_check baseline before the install"
  if [ -z "$tables_list$dropped_list" ]; then
    say "- no column changes and no dropped functions in the changed migrations; empty baseline"
    exit 0
  fi
  base=$(check_tables)
  while IFS=$'\t' read -r fn rel verdict key detail; do
    if [ "$verdict" = ERROR ]; then printf '%s\n' "$key" >> "$BASELINE_OUT"; fi
  done <<<"$base"
  say "- tables: ${tables_list//,/, }; dropped functions: ${dropped_list//,/, }; $(grep -c . "$BASELINE_OUT" || true) finding(s) already there before the install"
  exit 0
fi

say "### plpgsql_check on the functions this pull request defines"
for r in ${already[@]+"${already[@]}"}; do
  say "- INSTALLED \`$r\`: production already holds this version, so the file is never applied again and defines nothing new; not judged here"
done
if [ -z "$list$tables_list$dropped_list" ]; then
  say "- no function definitions, no column changes and no dropped functions in the changed migrations"
  exit 0
fi

errors=0
if [ -n "$list" ]; then
  say "- functions: ${list//,/, }"
  out=$("${PSQL[@]}" -X -q -At -F $'\t' -v ON_ERROR_STOP=1 -v names="$list" <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'plpgsql_check') THEN
    CREATE EXTENSION plpgsql_check;
  END IF;
END $$;
-- THE MIGRATION HISTORY A BODY READS EXISTS HERE TOO (2026-11-21, incident
-- bb04ee5f). The throwaway copy is production's application schema only, so
-- supabase_migrations (owned by the platform, not dumped) is absent and every
-- body that reads its own prerequisite from schema_migrations - each hand
-- source-correction proof does - was refused 42P01 for a relation production
-- has. Give the copy the same relation, empty and with production's columns,
-- only when it is missing; nothing else is created and nothing is judged
-- against its rows.
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY, statements text[], name text,
  created_by text, idempotency_key text, rollback text[]
);
CREATE OR REPLACE FUNCTION pg_temp.ca_check_named(p_names text)
RETURNS TABLE(fn text, verdict text, detail text) LANGUAGE plpgsql AS $f$
DECLARE r record; c record; v_rel oid; v_ns text; v_old name; v_new name;
BEGIN
  SELECT n.nspname INTO v_ns FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'plpgsql_check';
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig, p.prorettype
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
     WHERE l.lanname = 'plpgsql'
       AND n.nspname || '.' || p.proname = ANY (string_to_array(p_names, ','))
     ORDER BY 2
  LOOP
    v_rel := 0; v_old := NULL; v_new := NULL;
    IF r.prorettype = 'event_trigger'::regtype THEN
      fn := r.sig; verdict := 'UNCHECKED'; detail := 'event trigger function'; RETURN NEXT; CONTINUE;
    END IF;
    IF r.prorettype = 'trigger'::regtype THEN
      SELECT t.tgrelid, t.tgoldtable, t.tgnewtable INTO v_rel, v_old, v_new
        FROM pg_trigger t WHERE t.tgfoid = r.oid ORDER BY t.oid LIMIT 1;
      IF v_rel IS NULL THEN
        fn := r.sig; verdict := 'UNCHECKED'; detail := 'trigger function attached to no table'; RETURN NEXT; CONTINUE;
      END IF;
    END IF;
    BEGIN
      FOR c IN EXECUTE format(
        'SELECT level, sqlstate, message, lineno, coalesce(query, '''') AS q
           FROM %I.plpgsql_check_function_tb($1, $2, fatal_errors => false,
                other_warnings => false, performance_warnings => false,
                extra_warnings => false, security_warnings => false,
                oldtable => $3, newtable => $4)', v_ns)
        USING r.oid::regprocedure, v_rel::regclass, v_old, v_new
      LOOP
        fn := r.sig;
        verdict := CASE WHEN c.level = 'error' THEN 'ERROR' ELSE 'WARNING' END;
        detail := format('line %s %s: %s %s', coalesce(c.lineno::text, '?'), coalesce(c.sqlstate, ''),
                         c.message, left(regexp_replace(c.q, '\s+', ' ', 'g'), 200));
        RETURN NEXT;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      fn := r.sig; verdict := 'UNCHECKED'; detail := SQLERRM; RETURN NEXT;
      CONTINUE;
    END;
    fn := r.sig; verdict := 'CHECKED'; detail := ''; RETURN NEXT;
  END LOOP;
  -- A name the migrations define that is not a PL/pgSQL function here (a SQL
  -- function, or a file that did not install into the copy) is named, not passed.
  FOR r IN
    SELECT q FROM unnest(string_to_array(p_names, ',')) q
     WHERE NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        JOIN pg_language l ON l.oid = p.prolang
                       WHERE l.lanname = 'plpgsql' AND n.nspname || '.' || p.proname = q)
  LOOP
    fn := r.q; verdict := 'UNCHECKED'; detail := 'no PL/pgSQL function of this name in the copy'; RETURN NEXT;
  END LOOP;
END $f$;
SELECT fn, verdict, detail FROM pg_temp.ca_check_named(:'names');
SQL
)
  while IFS=$'\t' read -r fn verdict detail; do
    [ -n "$fn" ] || continue
    case "$verdict" in
      ERROR) errors=$((errors + 1)); say "- **ERROR** \`$fn\`: $detail" ;;
      WARNING) say "- warning \`$fn\`: $detail" ;;
      UNCHECKED) say "- UNCHECKED \`$fn\`: $detail" ;;
      CHECKED) ;;
    esac
  done <<<"$out"
  checked=$(grep -c $'\tCHECKED\t' <<<"$out" || true)
  say "- $checked function(s) checked, $errors error(s)"
fi

if [ -n "$tables_list$dropped_list" ]; then
  say "### plpgsql_check on the functions that read a changed table or call a dropped function"
  say "- tables: ${tables_list//,/, }; dropped functions: ${dropped_list//,/, }"
  baseline_ok=false
  if [ -n "${BASELINE:-}" ] && [ -r "$BASELINE" ]; then
    baseline_ok=true
  else
    say "- no readable baseline: every finding on these functions counts as new"
  fi
  touched=$(check_tables)
  new=0
  while IFS=$'\t' read -r fn rel verdict key detail; do
    [ -n "$fn" ] || continue
    case "$verdict" in
      ERROR)
        if $baseline_ok && grep -qxF -- "$key" "$BASELINE"; then
          say "- pre-existing \`$fn\` on \`$rel\`: $detail"
        else
          new=$((new + 1)); errors=$((errors + 1))
          say "- **ERROR** \`$fn\` on \`$rel\`: $detail (new with this pull request; fix the call here)"
        fi ;;
      UNCHECKED) say "- UNCHECKED \`$fn\` on \`$rel\`: $detail" ;;
      CHECKED) ;;
    esac
  done <<<"$touched"
  rechecked=$(grep -c $'\tCHECKED\t' <<<"$touched" || true)
  say "- $rechecked function(s) re-checked, $new new error(s)"
fi
[ "$errors" -eq 0 ]
