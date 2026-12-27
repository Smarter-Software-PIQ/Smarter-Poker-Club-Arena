/**
 * IS A NEWER MIGRATION INDEPENDENT OF AN OLDER ONE THAT WAS NOT INSTALLED?
 * (2026-12-26)
 *
 * Merged migrations install in version order (install-older-merged-first.mjs).
 * On 2026-12-26 one refused file, 20261226012415, held every newer merged file
 * for about three hours, related or not. A newer file may now pass a refused
 * one, but only when this module can show from the two texts that their order
 * cannot matter. Three answers, never folded into each other (CLAUDE.md 10.86):
 *
 *   independent       both files read completely, and no object of one is
 *                     named anywhere in the other
 *   dependent         they name an object in common (the names are returned)
 *   could-not-tell    one of them cannot be read completely (the reason is)
 *
 * Only `independent` lets a file pass. The other two wait.
 *
 * HOW "NO OBJECT IN COMMON" IS DECIDED. From each file: every object it
 * creates, replaces, alters, drops, reads, writes or calls (`objects`), and
 * every word of its raw text, comments, strings, function bodies, @replaces-md5
 * and @live-proof lines included (`words`). If any object of one file is a word
 * of the other, they are dependent. Schemas and kinds are ignored, so
 * public.x and smarter_private.x are the same x. The one-word strings an older
 * file writes rows with (an option name, a key) count as objects. Two files
 * that only READ the same table are dependent as well: the refused file will
 * come back with different text, and that text may write what it only read.
 *
 * WHY THAT IS ENOUGH. With no shared object, neither file can overwrite,
 * re-pin, create for, or drop from under the other, so installing them in
 * either order leaves the same definitions. What a newer file does WHILE it
 * installs could still depend on objects it does not name (a trigger, a
 * function called by a function), so a newer file that changes rows or runs a
 * function it does not itself define is could-not-tell.
 *
 * WHAT CANNOT BE READ: SQL built at run time (EXECUTE), which is also how a DO
 * block rewrites a function from its live body; DDL inside a DO block; names
 * computed for a catalog lookup; a catalog scan; statements over a whole
 * schema, role or database; CASCADE; a CONCURRENTLY preamble, which survives
 * the refusal; and any top-level statement not listed in DEFINITIONS or DATA_STATEMENTS.
 *
 * Pure: no network, no database, no file reads. Pinned by
 * tests/a-refused-migration-holds-only-its-dependents.law.test.ts.
 */

const NAME = '"?([a-z_][a-z0-9_$]*)"?';
const SCHEMAS =
  'public|smarter_private|auth|storage|cron|extensions|net|vault|realtime|graphql_public|supabase_migrations|supabase_functions|pg_temp';
const QUALIFIED = new RegExp(`\\b"?(?:${SCHEMAS})"?\\s*\\.\\s*${NAME}`, 'g');
/** A name with or without its schema; group 1 is the bare name. */
const T = `(?:"?[a-z_][a-z0-9_$]*"?\\s*\\.\\s*)?${NAME}`;

/** Supabase's own request helpers: no migration here defines them. */
const PLATFORM_CALLS = new Set(['auth.uid', 'auth.role', 'auth.jwt']);

const list = (text) => new Set(text.trim().split(/\s+/));

/**
 * Words that sit where an UNQUALIFIED object name could, and are SQL. A
 * qualified name (public.x) is never looked up here. A word missing from this
 * list counts as an object, which can only make a file wait.
 */
const SQL_WORDS = list(`
  a all alter and any array as asc between both but by call cascade case cast check coalesce
  column columns comment concurrently conflict constraint create cross current_date
  current_setting current_timestamp current_user date default delete desc distinct do domain
  drop each else elsif end except exclude execute exists extract false fetch filter for foreign
  from full function generated greatest group grouping having if ilike in index inner insert
  intersect interval into is isnull join key language lateral leading least left like limit
  loop materialized merge natural new no not nothing notnull null nullif numeric of off offset
  old on only open or order outer over overlaps owner partition perform placing policy position
  primary procedure public raise references regclass regprocedure rename replace restrict
  return returning returns right row rows rule schema select session_user set setof similar
  skip some statement strict substring table text then ties time timestamp timestamptz to
  trailing trigger trim true type union unique unnest update user using uuid valid validate
  values varchar varying view volatile when where while window with within without
  anon authenticated service_role postgres
`);

/** Built-in functions. A call missing from this list counts as an object. */
const BUILTIN_CALLS = list(`
  abs acldefault aclexplode age array_agg array_append array_cat array_fill array_length
  array_lower array_ndims array_position array_positions array_prepend array_remove
  array_replace array_to_json array_to_string array_upper avg bit_and bit_or bool_and bool_or
  btrim cardinality ceil ceiling char_length chr clock_timestamp concat concat_ws convert_from
  convert_to count cume_dist date_bin date_part date_trunc decode dense_rank digest div encode
  every exp first_value floor format format_type gen_random_bytes gen_random_uuid
  generate_series generate_subscripts get_byte has_column_privilege has_function_privilege
  has_schema_privilege has_table_privilege hashtext hashtextextended hashint8 initcap isfinite
  json_agg json_build_array json_build_object json_object_agg jsonb_agg jsonb_array_elements
  jsonb_array_elements_text jsonb_array_length jsonb_build_array jsonb_build_object jsonb_each
  jsonb_each_text jsonb_object_agg jsonb_object_keys jsonb_path_exists jsonb_path_query
  jsonb_populate_record jsonb_populate_recordset jsonb_pretty jsonb_set jsonb_strip_nulls
  jsonb_to_record jsonb_to_recordset jsonb_typeof justify_days justify_hours lag last_value
  lead left length ln log lower lpad ltrim make_date make_interval make_time make_timestamp
  make_timestamptz max md5 min min_scale mod mode now nextval nth_value ntile num_nonnulls
  num_nulls obj_description octet_length percent_rank percentile_cont percentile_disc
  pg_advisory_lock pg_advisory_unlock pg_advisory_xact_lock pg_advisory_xact_lock_shared
  pg_backend_pid pg_column_size pg_get_constraintdef pg_get_expr
  pg_get_function_identity_arguments pg_get_function_result pg_get_functiondef
  pg_get_indexdef pg_get_triggerdef pg_get_userbyid pg_get_viewdef pg_sleep
  pg_trigger_depth pg_try_advisory_lock pg_try_advisory_xact_lock
  pg_try_advisory_xact_lock_shared pi power quote_ident quote_literal quote_nullable random
  range_agg rank regexp_count regexp_match regexp_matches regexp_replace
  regexp_split_to_array regexp_split_to_table repeat replace reverse right round row_number
  row_to_json rpad rtrim scale set_config setval sha256 sign split_part sqrt
  statement_timestamp stddev stddev_pop stddev_samp string_agg string_to_array strpos substr
  sum timezone to_char to_date to_hex to_json to_jsonb to_number to_regclass to_regnamespace
  to_regprocedure to_regrole to_timestamp transaction_timestamp translate trim_scale trunc
  tstzrange txid_current upper var_pop var_samp variance width_bucket
  bigint bit bytea char character decimal hstore int integer real smallint
`);

/** The top-level statements this module can read. */
const DEFINITIONS = [
  /^begin$/,
  /^commit$/,
  /^set local (?:lock_timeout|statement_timeout|timezone|search_path)\b/,
  /^create (?:unlogged )?table\b/,
  /^create (?:or replace )?(?:function|procedure)\b/,
  /^create (?:or replace )?view\b/,
  /^create (?:unique )?index\b/,
  /^create (?:or replace )?(?:constraint )?trigger\b/,
  /^create (?:policy|sequence|type)\b/,
  /^alter (?:table|function|procedure|view|sequence|policy|index|type)\b/,
  /^drop (?:table|function|procedure|view|sequence|policy|index|type|trigger)\b/,
  /^comment on (?:table|column|function|view|index|trigger|constraint|policy|type)\b/,
  /^(?:grant|revoke)\b.*\bon\b/,
  /^do\b/,
];
/** Readable, but it changes or reads rows: fine in the older file only. */
const DATA_STATEMENTS = [/^(?:insert into|update|delete from|select|with|truncate|call)\b/];

/** Why a file cannot be read completely, whichever side it is on. */
const UNREADABLE = [
  [
    /\bexecute\b(?!\s+(?:on|function|procedure)\b)/,
    'it runs SQL built at run time (EXECUTE), as a DO block that rewrites a function does',
  ],
  [/\bconcurrently\b/, 'it has a CONCURRENTLY statement, which a refusal does not undo'],
  [/\bcascade\b/, 'it uses CASCADE, which reaches objects it does not name'],
  [/\bin\s+schema\b|\bdefault\s+privileges\b/, 'it acts on a whole schema'],
  [/\bevent\s+trigger\b/, 'it touches an event trigger'],
  [/\bu&["']|\be'[^']*\\'/, 'it uses an escaped form this check does not read'],
  [
    /(?<!'\s*)::\s*reg(?:procedure|proc|class|type)\b|\bto_reg(?:procedure|proc|class|type)\s*\(\s*[^'\s]/,
    'it computes the name of a catalog object',
  ],
];
/** A quoted name that is not a plain lower-case one ("Order Items", "a.b"). */
const IRREGULAR_NAME = /"[^"]*[^a-z0-9_$"][^"]*"/;
const CATALOG_READ =
  /\b(?:from|join)\s+(?:only\s+)?(?:pg_catalog\s*\.\s*)?(pg_[a-z_]+|information_schema)\b([^;]*)/g;
const NAMED_OID =
  /\b(?:oid|conrelid|tgrelid|indrelid|attrelid)\s*=\s*(?:to_reg[a-z]+\s*\(\s*'|'[^']+'\s*::\s*reg)/;

/**
 * Split `text` into comment-free code. Dollar-quoted bodies are read the same
 * way, on their own, so an unbalanced quote inside one is seen as doubt and
 * can never swallow the rest of the file. Returns null on doubt.
 *   sql    the text with only comments removed
 *   outer  the text with strings and bodies replaced by placeholders
 *   code   the text with comments removed and strings replaced
 *   bodies the dollar-quoted bodies, in order
 *   strings the quoted strings; '3' in outer, code and a body is strings[3]
 */
function readCode(text, strings = []) {
  let sql = '';
  let outer = '';
  let code = '';
  const bodies = [];
  for (let i = 0; i < text.length; ) {
    if (text.startsWith('--', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0 || text.slice(i + 2, end).includes('/*')) return null;
      i = end + 2;
      sql += ' ';
      outer += ' ';
      code += ' ';
      continue;
    }
    if (text[i] === "'") {
      const m = /^'(?:[^']|'')*'/.exec(text.slice(i));
      if (!m) return null;
      i += m[0].length;
      sql += m[0];
      const mark = ` '${strings.push(m[0]) - 1}' `;
      outer += mark;
      code += mark;
      continue;
    }
    const tag = /^\$(?:[a-z_][a-z0-9_]*)?\$/.exec(text.slice(i, i + 80));
    if (tag && !/[a-z0-9_$]/.test(text[i - 1] ?? ' ')) {
      const end = text.indexOf(tag[0], i + tag[0].length);
      if (end < 0) return null;
      const body = readCode(text.slice(i + tag[0].length, end), strings);
      if (!body) return null;
      bodies.push(body.code);
      sql += `${tag[0]}${body.sql}${tag[0]}`;
      outer += ` $${bodies.length - 1}$ `;
      code += ` ${body.code} `;
      i = end + tag[0].length;
      continue;
    }
    sql += text[i];
    outer += text[i];
    code += text[i];
    i += 1;
  }
  return { sql, outer, code, bodies, strings };
}

const RELATION_POSITION = new RegExp(
  `(?:(?<!\\bdistinct\\s)(?<!\\b(?:epoch|year|month|day|hour|minute|second|dow|isodow|doy|week|both|leading|trailing)\\s)\\bfrom|\\bjoin|\\binsert\\s+into|\\bmerge\\s+into|\\bupdate|\\breferences|\\bfunction|\\bprocedure|\\btable|\\bview|\\bindex|\\btrigger|\\bpolicy|\\btype|\\bsequence|\\bconstraint|\\bcolumn|\\brename\\s+to)\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?(?:only\\s+)?${T}`,
  'g'
);
const WITH_QUERY = new RegExp(
  `(?<!\\b(?:view|table|exists)\\s+)(?<!\\.\\s*)\\b${NAME}\\s+as\\s+(?:(?:not\\s+)?materialized\\s+)?\\(`,
  'g'
);
/** `ON t` of a trigger, policy, index, grant or comment statement. */
const ON_POSITION = new RegExp(`\\bon\\s+(?:only\\s+)?${T}`, 'g');
const CALL = new RegExp(`(?<!\\bas\\s+)(\\.\\s*)?\\b${NAME}\\s*\\(`, 'g');

function qualifiedNames(text) {
  const names = new Set();
  for (const m of text.matchAll(QUALIFIED))
    if (!PLATFORM_CALLS.has(m[0].replace(/[\s"]/g, ''))) names.add(m[1]);
  return names;
}

/** Functions a piece of code calls, by bare name: `x(` or `public.x(`. `AS x(a, b)` is an alias. */
function calledFunctions(code) {
  const out = new Set();
  for (const m of code.matchAll(CALL)) {
    const schema = new RegExp(`(?:^|[^a-z0-9_$])"?([a-z_][a-z0-9_$]*)"?\\s*$`).exec(
      m[1] ? code.slice(0, m.index) : ''
    )?.[1];
    if (schema === 'pg_catalog' || PLATFORM_CALLS.has(`${schema}.${m[2]}`)) continue;
    if (!schema && (SQL_WORDS.has(m[2]) || BUILTIN_CALLS.has(m[2]))) continue;
    out.add(m[2]);
  }
  return out;
}

const cannot = (why) => ({ readable: false, why });

/**
 * Read one migration. `newer` adds the rules for the file that would pass:
 * it may define things, never change rows or run what it does not define.
 */
export function readMigration(file, sql, { newer = false } = {}) {
  const raw = String(sql ?? '').toLowerCase();
  if (!raw.trim()) return cannot('it is empty');
  const read = readCode(raw);
  if (!read) return cannot('its quotes or comments could not be read');
  for (const [pattern, why] of UNREADABLE) if (pattern.test(read.sql)) return cannot(why);
  for (const m of read.sql.matchAll(CATALOG_READ))
    if (m[1] === 'information_schema' || !NAMED_OID.test(m[2]))
      return cannot(`it searches the catalog (${m[1]}) instead of naming one object`);
  if (IRREGULAR_NAME.test(read.code)) return cannot('it quotes an irregular name');
  const defines = new Set(
    [
      ...read.code.matchAll(
        new RegExp(`\\bcreate\\s+(?:or\\s+replace\\s+)?(?:function|procedure)\\s+${T}`, 'g')
      ),
    ].map((m) => m[1])
  );
  const statements = read.outer
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const objects = qualifiedNames(raw);
  const add = (name) => {
    // Postgres reserves pg_ for its own; a project object spelled so is qualified.
    if (!SQL_WORDS.has(name) && !name.startsWith('pg_')) objects.add(name);
  };
  // The rows a file writes are named by its one-word strings: an option, a key, a
  // table name passed to a function. A newer file with that word may be about them.
  const addStrings = (code) => {
    for (const m of code.matchAll(/'(\d+)'/g)) {
      const word = /^'([a-z0-9_$]{4,})'$/.exec(read.strings[Number(m[1])])?.[1];
      if (word) add(word);
    }
  };
  for (const s of statements) {
    const data = DATA_STATEMENTS.some((p) => p.test(s));
    if (!data && !DEFINITIONS.some((p) => p.test(s)))
      return cannot(`it has a statement this check does not know: "${s.slice(0, 60)}"`);
    if (data && newer)
      return cannot(`it changes or reads rows as it installs: "${s.slice(0, 60)}"`);
    if (data) addStrings(s);
    if (/^(?:create|drop|alter|comment|grant|revoke)\b/.test(s))
      for (const m of s.matchAll(ON_POSITION)) add(m[1]);
    if (!/^do\b/.test(s)) continue;
    const body = read.bodies[Number(/\$(\d+)\$/.exec(s)?.[1])];
    if (body === undefined) return cannot('it has a DO block without a dollar-quoted body');
    if (/\b(?:create|alter|drop|grant|revoke|truncate)\b/.test(body))
      return cannot('a DO block changes definitions');
    const writes = /\b(?:insert\s+into|update|delete\s+from|merge\s+into|copy)\b/.test(body);
    const foreign = [...calledFunctions(body)].filter((f) => !defines.has(f));
    if (newer && writes) return cannot('a DO block changes rows as it installs');
    if (newer && foreign.length > 0)
      return cannot(`a DO block runs ${foreign.slice(0, 3).join(', ')}, which it does not define`);
    if (writes || foreign.length > 0) addStrings(body);
  }
  // `FROM x` where the file itself has `x AS (`: a WITH query, not a relation.
  // If the other file defines or changes a real x, that x is still found in this one's words.
  const withQueries = new Set([...read.code.matchAll(WITH_QUERY)].map((m) => m[1]));
  for (const m of read.code.matchAll(RELATION_POSITION))
    if (!(/^(?:from|join)\b/.test(m[0]) && withQueries.has(m[1]))) add(m[1]);
  for (const f of calledFunctions(read.code)) objects.add(f);
  objects.add(String(file).slice(0, 14));
  return { readable: true, objects, words: new Set(raw.match(/[a-z0-9_$]+/g) ?? []) };
}

/**
 * May `newer` install while `older` is merged but not installed?
 * {verdict: 'independent' | 'dependent' | 'could-not-tell', why}
 */
export function independence({ older, olderSql, newer, newerSql }) {
  const a = readMigration(older, olderSql);
  if (!a.readable) return { verdict: 'could-not-tell', why: `${older}: ${a.why}` };
  const b = readMigration(newer, newerSql, { newer: true });
  if (!b.readable) return { verdict: 'could-not-tell', why: `${newer}: ${b.why}` };
  const shared = [
    ...new Set([
      ...[...a.objects].filter((o) => b.words.has(o)),
      ...[...b.objects].filter((o) => a.words.has(o)),
    ]),
  ].sort();
  if (shared.length > 0)
    return { verdict: 'dependent', shared, why: `both name ${shared.join(', ')}` };
  return { verdict: 'independent', why: 'both were read completely and name no object in common' };
}
