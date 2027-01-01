/**
 * IS A NEWER MIGRATION INDEPENDENT OF AN OLDER ONE THAT WAS NOT INSTALLED?
 * (2026-12-26; extended 2026-12-29 for single-target anchored DO $edit$ blocks)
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
 * WHAT CANNOT BE READ: SQL built at run time (EXECUTE) outside a verified
 * single-target anchored + uniqueness-checked function-edit DO block; DDL
 * inside an unverified DO block; names computed for a catalog lookup; a catalog
 * scan; statements over a whole schema, role or database; CASCADE; a
 * CONCURRENTLY preamble, which survives the refusal; and any top-level
 * statement not listed in DEFINITIONS or DATA_STATEMENTS.
 *
 * Pure: no network, no database, no file reads. Pinned by
 * tests/a-refused-migration-holds-only-its-dependents.law.test.ts.
 */

const NAME = '"?([a-z_][a-z0-9_$]*)"?';
const SCHEMAS =
  'public|smarter_private|auth|storage|cron|extensions|net|vault|realtime|graphql_public|supabase_migrations|supabase_functions|pg_temp';
const SCHEMA_SET = new Set(SCHEMAS.split('|'));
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

const RUNTIME_EXECUTE_RE = /\bexecute\b(?!\s+(?:on|function|procedure)\b)/;
const RUNTIME_EXECUTE_WHY =
  'it runs SQL built at run time (EXECUTE), as a DO block that rewrites a function does';

/** Why a file cannot be read completely (checked after DO-block EXECUTE verification). */
const UNREADABLE = [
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
 *   sql         the text with only comments removed
 *   outer       the text with strings and bodies replaced by placeholders
 *   code        the text with comments removed and strings replaced
 *   bodies      the dollar-quoted bodies' `code`, in order
 *   bodyEntries full parsed sub-nodes `{ raw, sql, outer, code, bodies, bodyEntries }`
 *   strings     the quoted strings; '3' in outer, code and a body is strings[3]
 */
function readCode(text, strings = []) {
  let sql = '';
  let outer = '';
  let code = '';
  const bodies = [];
  const bodyEntries = [];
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
      const rawInner = text.slice(i + tag[0].length, end);
      const body = readCode(rawInner, strings);
      if (!body) return null;
      bodies.push(body.code);
      bodyEntries.push({ raw: rawInner, ...body });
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
  return { sql, outer, code, bodies, bodyEntries, strings };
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

function readBalancedArgs(text, openParenIdx) {
  if (text[openParenIdx] !== '(') return null;
  let depth = 0;
  for (let i = openParenIdx; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return { inner: text.slice(openParenIdx + 1, i), after: i + 1 };
    }
  }
  return null;
}

function splitTopLevelCommas(argStr) {
  const parts = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < argStr.length; i += 1) {
    if (argStr[i] === '(') depth += 1;
    else if (argStr[i] === ')') depth = Math.max(0, depth - 1);
    else if (argStr[i] === ',' && depth === 0) {
      parts.push(argStr.slice(last, i).trim());
      last = i + 1;
    }
  }
  parts.push(argStr.slice(last).trim());
  return parts;
}

function splitTopLevelDisjuncts(condStr) {
  let s = condStr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    const bal = readBalancedArgs(s, 0);
    if (bal && bal.after === s.length) s = bal.inner.trim();
    else break;
  }
  const parts = [];
  let depth = 0;
  let last = 0;
  const re = /\bor\b/g;
  let m;
  while ((m = re.exec(s))) {
    depth = 0;
    for (let k = 0; k < m.index; k += 1) {
      if (s[k] === '(') depth += 1;
      else if (s[k] === ')') depth = Math.max(0, depth - 1);
    }
    if (depth === 0) {
      parts.push(s.slice(last, m.index).trim());
      last = m.index + m[0].length;
    }
  }
  parts.push(s.slice(last).trim());
  return parts.filter(Boolean);
}

function stripOuterParensAndTextCast(expr) {
  let s = String(expr ?? '').trim();
  for (;;) {
    const next = s.replace(/\s*::\s*(?:pg_catalog\s*\.\s*)?text\s*$/, '').trim();
    if (next !== s) {
      s = next;
      continue;
    }
    if (s.startsWith('(') && s.endsWith(')')) {
      const bal = readBalancedArgs(s, 0);
      if (bal && bal.after === s.length) {
        s = bal.inner.trim();
        continue;
      }
    }
    break;
  }
  return s;
}

/**
 * Verify that a `DO $edit$ ... END $edit$;` block containing `EXECUTE` is a
 * single-target, statically anchored, presence- and uniqueness-checked function
 * body edit:
 *   1. Calls `pg_get_functiondef('<schema.fn(args)>'::regprocedure)` on ONE
 *      single literal function signature (zero FOR/WHILE/LOOP constructs).
 *   2. Binds one or more statically non-empty literal anchors and static literal
 *      replacements (`'...'` or `$tag$...$tag$`).
 *   3. Enforces BOTH a fail-closed presence check (`position`/`strpos` = 0 / <= 0)
 *      AND a fail-closed uniqueness check (second-occurrence `position`/`strpos` > 0,
 *      `regexp_count(...) <> 1`, `split_part(..., 3) <> ''`,
 *      `(length(src) - length(replace(src, anchor, ''))) <> length(anchor)`, or
 *      `string_to_array` length <> 2) feeding `RAISE EXCEPTION` on EVERY anchor
 *      strictly before `EXECUTE`.
 *   4. Has zero outer DDL/DML/foreign calls and exactly one `EXECUTE` of the
 *      replaced function definition.
 */
export function verifyAnchoredFunctionEditDoBlock(bodyEntry, strings) {
  if (!bodyEntry || typeof bodyEntry.outer !== 'string') return { ok: false };
  const outer = bodyEntry.outer.replace(/\s+/g, ' ').trim();

  // Exactly one runtime EXECUTE in the outer PL/pgSQL, zero loops, zero exception handlers.
  const execMatches = [...outer.matchAll(/\bexecute\b(?!\s+(?:on|function|procedure)\b)/g)];
  if (execMatches.length !== 1) return { ok: false };
  if (/\b(?:for|while|loop|foreach)\b/.test(outer)) return { ok: false };
  if (/\bexception\s+when\b/.test(outer)) return { ok: false };

  // Zero outer DDL, DML, table SELECTs, or foreign function calls.
  if (
    /\b(?:create|alter|drop|grant|revoke|truncate|comment|insert|update|delete|merge|copy|perform|call|open|fetch|return\s+query)\b/.test(
      outer
    )
  ) {
    return { ok: false };
  }
  if (/\bselect\b[^;]*\b(?:from|join)\b/.test(outer)) return { ok: false };
  if (/\bpg_get_(?!functiondef\b)[a-z_]+/.test(outer)) return { ok: false };
  if (calledFunctions(outer).size > 0) return { ok: false };

  const decodeToken = (rawTok) => {
    const t = stripOuterParensAndTextCast(rawTok);
    const sm = /^'(\d+)'$/.exec(t);
    if (sm) {
      const rawStr = strings[Number(sm[1])];
      if (typeof rawStr !== 'string') return null;
      return { kind: 'string', value: rawStr.slice(1, -1).replace(/''/g, "'") };
    }
    const dm = /^\$(\d+)\$$/.exec(t);
    if (dm) {
      const sub = bodyEntry.bodyEntries?.[Number(dm[1])];
      if (!sub) return null;
      return { kind: 'dollar', value: sub.raw, sub };
    }
    return null;
  };

  // Split optional DECLARE and mandatory BEGIN ... END.
  const topMatch =
    /^(?:declare\s+([\s\S]*?)\s+)?begin\s+([\s\S]*)\s+end(?:\s+[a-z_][a-z0-9_$]*)?\s*;?\s*$/.exec(
      outer
    );
  if (!topMatch) return { ok: false };
  const declarePart = topMatch[1] ?? '';
  const beginPart = topMatch[2];
  if (/\bbegin\b/.test(beginPart)) return { ok: false };

  const regVars = new Map();
  const litVars = new Map();
  const assignCounts = new Map();
  const bumpAssign = (v) => assignCounts.set(v, (assignCounts.get(v) ?? 0) + 1);

  const parseRegLiteral = (expr) => {
    const s = expr.trim();
    const castM = /^'(\d+)'\s*::\s*(?:pg_catalog\s*\.\s*)?regprocedure$/.exec(s);
    if (castM) return decodeToken(`'${castM[1]}'`)?.value ?? null;
    const fnM = /^(?:pg_catalog\s*\.\s*)?to_regprocedure\s*\(\s*'(\d+)'\s*\)$/.exec(s);
    if (fnM) return decodeToken(`'${fnM[1]}'`)?.value ?? null;
    if (/^[a-z_][a-z0-9_$]*$/.test(s) && regVars.has(s)) return regVars.get(s);
    return null;
  };

  const parseSignature = (sigText) => {
    const m =
      /^\s*(?:"?([a-z_][a-z0-9_$]*)"?\s*\.\s*)?"?([a-z_][a-z0-9_$]*)"?\s*\(([\s\S]*)\)\s*$/.exec(
        String(sigText ?? '')
      );
    if (!m) return null;
    const schema = m[1] || 'public';
    const fnName = m[2];
    if (!SCHEMA_SET.has(schema) || schema === 'pg_temp') return null;
    const normArgs = m[3].replace(/\s+/g, ' ').trim();
    return { schema, fnName, canonical: `${schema}.${fnName}(${normArgs})` };
  };

  // Pre-scan DECLARE for regprocedure and literal bindings before checking pg_get_functiondef calls.
  for (const decl of declarePart
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const dm =
      /^([a-z_][a-z0-9_$]*)\s+(?:constant\s+)?([a-z_][a-z0-9_$\s.]*?)(?:\s+not\s+null)?(?:\s*(?::=|=)\s*([\s\S]+))?$/.exec(
        decl
      );
    if (!dm) return { ok: false };
    const [, varName, , initExpr] = dm;
    if (initExpr !== undefined) {
      bumpAssign(varName);
      const regVal = parseRegLiteral(initExpr);
      if (regVal !== null) {
        regVars.set(varName, regVal);
        continue;
      }
      const lit = decodeToken(initExpr);
      if (lit !== null) {
        litVars.set(varName, lit);
      }
    }
  }

  // Verify every pg_get_functiondef(...) call in the DO block names ONE single literal signature.
  const fnDefSignatures = [];
  const fnDefRe = /\b(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(/g;
  let fm;
  while ((fm = fnDefRe.exec(outer))) {
    const bal = readBalancedArgs(outer, fm.index + fm[0].length - 1);
    if (!bal) return { ok: false };
    const regText = parseRegLiteral(bal.inner);
    if (!regText) return { ok: false };
    const parsed = parseSignature(regText);
    if (!parsed) return { ok: false };
    fnDefSignatures.push(parsed);
  }
  if (fnDefSignatures.length === 0) return { ok: false };
  const targetSig = fnDefSignatures[0];
  if (fnDefSignatures.some((s) => s.canonical !== targetSig.canonical)) return { ok: false };

  const isPgGetFnDefExpr = (expr) => {
    const s = stripOuterParensAndTextCast(expr);
    const m = /^(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(/.exec(s);
    if (!m) return false;
    const bal = readBalancedArgs(s, m[0].length - 1);
    return Boolean(bal && bal.after === s.length && parseRegLiteral(bal.inner));
  };

  // Track source variables and edit replace() chains through DECLARE + BEGIN.
  const srcVars = new Set();
  const editedSrcVars = new Set();
  const edits = [];

  for (const decl of declarePart
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const dm =
      /^([a-z_][a-z0-9_$]*)\s+(?:constant\s+)?[a-z_][a-z0-9_$\s.]*?(?:\s+not\s+null)?\s*(?::=|=)\s*([\s\S]+)$/.exec(
        decl
      );
    if (!dm) continue;
    const [, varName, initExpr] = dm;
    if (isPgGetFnDefExpr(initExpr)) {
      srcVars.add(varName);
    } else if (!regVars.has(varName) && !litVars.has(varName)) {
      return { ok: false };
    }
  }

  const resolveLiteral = (expr) => {
    const direct = decodeToken(expr);
    if (direct) return direct;
    const ident = stripOuterParensAndTextCast(expr);
    if (/^[a-z_][a-z0-9_$]*$/.test(ident) && litVars.has(ident) && assignCounts.get(ident) === 1) {
      return litVars.get(ident);
    }
    return null;
  };

  const parseEditReplaceChain = (expr) => {
    const s = stripOuterParensAndTextCast(expr);
    if (/^[a-z_][a-z0-9_$]*$/.test(s) && srcVars.has(s)) {
      return { ok: true, chainEdits: [], rootedInEdited: editedSrcVars.has(s) };
    }
    if (isPgGetFnDefExpr(s)) {
      return { ok: true, chainEdits: [], rootedInEdited: false };
    }
    const rm = /^(?:pg_catalog\s*\.\s*)?replace\s*\(/.exec(s);
    if (!rm) return { ok: false };
    const bal = readBalancedArgs(s, rm[0].length - 1);
    if (!bal || bal.after !== s.length) return { ok: false };
    const args = splitTopLevelCommas(bal.inner);
    if (args.length !== 3) return { ok: false };
    const baseRes = parseEditReplaceChain(args[0]);
    if (!baseRes.ok) return { ok: false };
    const anchorLit = resolveLiteral(args[1]);
    const replLit = resolveLiteral(args[2]);
    if (!anchorLit || !replLit || anchorLit.value.length === 0) return { ok: false };
    if (RUNTIME_EXECUTE_RE.test(anchorLit.value) || RUNTIME_EXECUTE_RE.test(replLit.value)) {
      return { ok: false };
    }
    const anchorIdent = stripOuterParensAndTextCast(args[1]);
    return {
      ok: true,
      rootedInEdited: true,
      chainEdits: [
        ...baseRes.chainEdits,
        {
          anchorVar:
            /^[a-z_][a-z0-9_$]*$/.test(anchorIdent) && litVars.has(anchorIdent)
              ? anchorIdent
              : null,
          anchorValue: anchorLit.value,
          anchorLit,
          replLit,
        },
      ],
    };
  };

  // Locate the single EXECUTE statement in beginPart.
  const execAt = /\bexecute\b(?!\s+(?:on|function|procedure)\b)/.exec(beginPart);
  if (!execAt) return { ok: false };
  const preExecute = beginPart.slice(0, execAt.index);
  const fromExecute = beginPart.slice(execAt.index);
  const execSemi = fromExecute.indexOf(';');
  const execStmt = (execSemi >= 0 ? fromExecute.slice(0, execSemi) : fromExecute).trim();
  const postExecute = execSemi >= 0 ? fromExecute.slice(execSemi + 1).trim() : '';

  // Collect fail-closed `IF <cond> THEN RAISE EXCEPTION ...; END IF` blocks in preExecute,
  // and remove them so remaining pre-EXECUTE statements can be verified as pure assignments/notices.
  const guardClauses = [];
  const strippedPre = preExecute.replace(
    /\bif\s+([\s\S]*?)\s+then\s+raise\s+exception\b[^;]*;\s*end\s+if\s*;/g,
    (full, cond) => {
      if (/\b(?:elsif|else)\b/.test(full)) return full;
      for (const disjunct of splitTopLevelDisjuncts(cond)) {
        guardClauses.push(disjunct);
      }
      return ' ';
    }
  );
  // Any leftover IF in strippedPre (e.g. an IF that did not RAISE EXCEPTION, or had ELSE) fails closed.
  if (/\bif\b/.test(strippedPre)) return { ok: false };

  for (const stmt of strippedPre
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (/^raise\s+notice\b/.test(stmt) || /^null$/.test(stmt)) continue;
    const selInto = /^select\s+([\s\S]+?)\s+into\s+(?:strict\s+)?([a-z_][a-z0-9_$]*)$/.exec(stmt);
    if (selInto) {
      const [, expr, v] = selInto;
      bumpAssign(v);
      if (isPgGetFnDefExpr(expr)) {
        srcVars.add(v);
        continue;
      }
      return { ok: false };
    }
    const assign = /^([a-z_][a-z0-9_$]*)\s*(?::=|=)\s*([\s\S]+)$/.exec(stmt);
    if (!assign) return { ok: false };
    const [, v, rhs] = assign;
    bumpAssign(v);
    if (isPgGetFnDefExpr(rhs)) {
      srcVars.add(v);
      continue;
    }
    const regVal = parseRegLiteral(rhs);
    if (regVal !== null) {
      if (assignCounts.get(v) > 1) return { ok: false };
      regVars.set(v, regVal);
      continue;
    }
    const lit = decodeToken(rhs);
    if (lit !== null) {
      if (assignCounts.get(v) > 1 || srcVars.has(v)) return { ok: false };
      litVars.set(v, lit);
      continue;
    }
    const rep = parseEditReplaceChain(rhs);
    if (rep.ok && rep.chainEdits.length > 0) {
      if (litVars.has(v)) return { ok: false };
      srcVars.add(v);
      editedSrcVars.add(v);
      edits.push(...rep.chainEdits);
      continue;
    }
    return { ok: false };
  }

  // Ensure no literal variable used as an anchor/replacement was reassigned anywhere.
  for (const v of litVars.keys()) {
    if ((assignCounts.get(v) ?? 0) > 1) return { ok: false };
  }

  // Verify the EXECUTE statement itself (`EXECUTE v_src` or `EXECUTE replace(v_src, ...)`).
  if (/\b(?:using|into)\b/.test(execStmt)) return { ok: false };
  const execExpr = execStmt.replace(/^execute\s+/, '').trim();
  const execChain = parseEditReplaceChain(execExpr);
  if (!execChain.ok) return { ok: false };
  if (execChain.chainEdits.length > 0) {
    edits.push(...execChain.chainEdits);
  } else if (!execChain.rootedInEdited) {
    return { ok: false };
  }
  if (edits.length === 0) return { ok: false };

  // Post-EXECUTE statements may only be optional fail-closed IF ... RAISE EXCEPTION checks or RAISE NOTICE.
  if (postExecute) {
    const strippedPost = postExecute.replace(
      /\bif\s+[\s\S]*?\s+then\s+raise\s+exception\b[^;]*;\s*end\s+if\s*;?/g,
      ' '
    );
    for (const st of strippedPost
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (!/^raise\s+notice\b/.test(st) && !/^null$/.test(st)) return { ok: false };
    }
  }

  // Verify EVERY edit anchor has BOTH a fail-closed presence guard AND a fail-closed uniqueness guard.
  const isEmptyStringToken = (expr) => {
    const lit = resolveLiteral(expr);
    return Boolean(lit && lit.value === '');
  };
  const isSrcExpr = (expr) => {
    const s = stripOuterParensAndTextCast(expr);
    return (srcVars.has(s) && /^[a-z_][a-z0-9_$]*$/.test(s)) || isPgGetFnDefExpr(s);
  };

  for (const edit of edits) {
    const isAnchorExpr = (expr) => {
      const s = stripOuterParensAndTextCast(expr);
      if (edit.anchorVar && s === edit.anchorVar) return true;
      const lit = resolveLiteral(s);
      return Boolean(lit && lit.value === edit.anchorValue);
    };

    let hasPresence = false;
    let hasUniqueness = false;

    for (const rawClause of guardClauses) {
      const clause = stripOuterParensAndTextCast(rawClause);
      // Reject clauses with top-level AND or NOT so combined conditions cannot invert fail-closed logic.
      if (/^not\b/.test(clause)) continue;

      // Presence: position(anchor IN src) = 0 | <= 0 | < 1, or strpos(src, anchor) = 0 | <= 0 | < 1
      const posZero =
        /^(?:position\s*\(([\s\S]+)\)\s*(?:=\s*0|<=\s*0|<\s*1)|0\s*(?:=|>=\s*)position\s*\(([\s\S]+)\)|1\s*>\s*position\s*\(([\s\S]+)\))$/.exec(
          clause
        );
      if (posZero) {
        const inner = (posZero[1] ?? posZero[2] ?? posZero[3]).trim();
        const inParts = splitTopLevelKeywordSimple(inner, /\bin\b/g);
        if (inParts.length === 2 && isAnchorExpr(inParts[0]) && isSrcExpr(inParts[1])) {
          hasPresence = true;
        }
      }

      const strposZero =
        /^(?:(?:pg_catalog\s*\.\s*)?strpos\s*\(([\s\S]+)\)\s*(?:=\s*0|<=\s*0|<\s*1)|0\s*(?:=|>=\s*)(?:pg_catalog\s*\.\s*)?strpos\s*\(([\s\S]+)\)|1\s*>\s*(?:pg_catalog\s*\.\s*)?strpos\s*\(([\s\S]+)\))$/.exec(
          clause
        );
      if (strposZero) {
        const inner = (strposZero[1] ?? strposZero[2] ?? strposZero[3]).trim();
        const args = splitTopLevelCommas(inner);
        if (args.length === 2 && isSrcExpr(args[0]) && isAnchorExpr(args[1])) {
          hasPresence = true;
        }
      }

      // Uniqueness 1: second-occurrence position(anchor IN substr|substring(src, ...)) > 0 / >= 1 / <> 0 / != 0
      const secondPos =
        /^(?:position\s*\(([\s\S]+)\)\s*(?:>\s*0|>=\s*1|<>\s*0|!=\s*0)|0\s*(?:<|<>|!=)\s*position\s*\(([\s\S]+)\))$/.exec(
          clause
        );
      if (secondPos) {
        const inner = (secondPos[1] ?? secondPos[2]).trim();
        const inParts = splitTopLevelKeywordSimple(inner, /\bin\b/g);
        if (inParts.length === 2 && isAnchorExpr(inParts[0])) {
          const subExpr = stripOuterParensAndTextCast(inParts[1]);
          const sm = /^(?:pg_catalog\s*\.\s*)?(?:substr|substring)\s*\(([\s\S]+)\)$/.exec(subExpr);
          if (sm && subAdvancesPastFirstOccurrence(sm[1], isSrcExpr, isAnchorExpr)) {
            hasUniqueness = true;
          }
        }
      }

      // Uniqueness 2: second-occurrence strpos(substr|substring(src, ...), anchor) > 0 / >= 1 / <> 0 / != 0
      const secondStrpos =
        /^(?:(?:pg_catalog\s*\.\s*)?strpos\s*\(([\s\S]+)\)\s*(?:>\s*0|>=\s*1|<>\s*0|!=\s*0)|0\s*(?:<|<>|!=)\s*(?:pg_catalog\s*\.\s*)?strpos\s*\(([\s\S]+)\))$/.exec(
          clause
        );
      if (secondStrpos) {
        const inner = (secondStrpos[1] ?? secondStrpos[2]).trim();
        const args = splitTopLevelCommas(inner);
        if (args.length === 2 && isAnchorExpr(args[1])) {
          const subExpr = stripOuterParensAndTextCast(args[0]);
          const sm = /^(?:pg_catalog\s*\.\s*)?(?:substr|substring)\s*\(([\s\S]+)\)$/.exec(subExpr);
          if (sm && subAdvancesPastFirstOccurrence(sm[1], isSrcExpr, isAnchorExpr)) {
            hasUniqueness = true;
          }
        }
      }

      // Uniqueness 3: regexp_count(src, anchor[, ...]) <> 1 | != 1 | > 1 | >= 2
      const regCnt =
        /^(?:(?:pg_catalog\s*\.\s*)?regexp_count\s*\(([\s\S]+)\)\s*(?:<>\s*1|!=\s*1|>\s*1|>=\s*2)|1\s*(?:<>|!=|<)\s*(?:pg_catalog\s*\.\s*)?regexp_count\s*\(([\s\S]+)\))$/.exec(
          clause
        );
      if (regCnt) {
        const args = splitTopLevelCommas((regCnt[1] ?? regCnt[2]).trim());
        if (args.length >= 2 && isSrcExpr(args[0]) && isAnchorExpr(args[1])) {
          hasUniqueness = true;
        }
      }

      // Uniqueness 4: split_part(src, anchor, 3) <> '' | != '' or length(split_part(src, anchor, 3)) > 0
      const splitThree =
        /^(?:pg_catalog\s*\.\s*)?split_part\s*\(([\s\S]+)\)\s*(?:<>|!=)\s*([\s\S]+)$/.exec(clause);
      if (splitThree && isEmptyStringToken(splitThree[2])) {
        const args = splitTopLevelCommas(splitThree[1]);
        if (
          args.length === 3 &&
          isSrcExpr(args[0]) &&
          isAnchorExpr(args[1]) &&
          args[2].trim() === '3'
        ) {
          hasUniqueness = true;
        }
      }
      const lenSplitThree =
        /^(?:pg_catalog\s*\.\s*)?(?:length|char_length)\s*\(\s*(?:pg_catalog\s*\.\s*)?split_part\s*\(([\s\S]+)\)\s*\)\s*(?:>\s*0|>=\s*1|<>\s*0|!=\s*0)$/.exec(
          clause
        );
      if (lenSplitThree) {
        const args = splitTopLevelCommas(lenSplitThree[1]);
        if (
          args.length === 3 &&
          isSrcExpr(args[0]) &&
          isAnchorExpr(args[1]) &&
          args[2].trim() === '3'
        ) {
          hasUniqueness = true;
        }
      }

      // Uniqueness 5: (length(src) - length(replace(src, anchor, ''))) <> length(anchor) (or > length(anchor), or / length(anchor) <> 1)
      const lenDiff =
        /^\(?\s*(?:length|char_length)\s*\(([^()]+)\)\s*-\s*(?:length|char_length)\s*\(\s*replace\s*\(([\s\S]+?)\)\s*\)\s*\)?(?:\s*\/\s*(?:length|char_length)\s*\(([^()]+)\)\s*(?:<>\s*1|!=\s*1|>\s*1|>=\s*2)|\s*(?:<>|!=|>)\s*(?:length|char_length)\s*\(([^()]+)\))$/.exec(
          clause
        );
      if (lenDiff) {
        const [, lenSrc, repInner, divAnchor, cmpAnchor] = lenDiff;
        const repArgs = splitTopLevelCommas(repInner);
        const targetAnchor = divAnchor ?? cmpAnchor;
        if (
          isSrcExpr(lenSrc) &&
          repArgs.length === 3 &&
          isSrcExpr(repArgs[0]) &&
          isAnchorExpr(repArgs[1]) &&
          isEmptyStringToken(repArgs[2]) &&
          isAnchorExpr(targetAnchor)
        ) {
          hasUniqueness = true;
        }
      }

      // Uniqueness 6: cardinality(string_to_array(src, anchor)) <> 2 | > 2 or array_length(string_to_array(src, anchor), 1) <> 2 | > 2
      const arrLen =
        /^(?:cardinality\s*\(\s*string_to_array\s*\(([\s\S]+)\)\s*\)|array_length\s*\(\s*string_to_array\s*\(([\s\S]+)\)\s*,\s*1\s*\))\s*(?:<>\s*2|!=\s*2|>\s*2|>=\s*3)$/.exec(
          clause
        );
      if (arrLen) {
        const args = splitTopLevelCommas((arrLen[1] ?? arrLen[2]).trim());
        if (args.length === 2 && isSrcExpr(args[0]) && isAnchorExpr(args[1])) {
          hasUniqueness = true;
        }
      }
    }

    if (!hasPresence || !hasUniqueness) return { ok: false };
  }

  const stringLiterals = [];
  for (const edit of edits) {
    if (edit.anchorLit.kind === 'string') stringLiterals.push(edit.anchorLit.value);
    if (edit.replLit.kind === 'string') stringLiterals.push(edit.replLit.value);
  }

  return {
    ok: true,
    targetSchema: targetSig.schema,
    targetFn: targetSig.fnName,
    stringLiterals,
  };
}

function splitTopLevelKeywordSimple(text, kwRe) {
  const parts = [];
  let last = 0;
  const re = new RegExp(kwRe.source, kwRe.flags.includes('g') ? kwRe.flags : `${kwRe.flags}g`);
  let m;
  while ((m = re.exec(text))) {
    let depth = 0;
    for (let k = 0; k < m.index; k += 1) {
      if (text[k] === '(') depth += 1;
      else if (text[k] === ')') depth = Math.max(0, depth - 1);
    }
    if (depth === 0) {
      parts.push(text.slice(last, m.index).trim());
      last = m.index + m[0].length;
    }
  }
  parts.push(text.slice(last).trim());
  return parts;
}

function subAdvancesPastFirstOccurrence(subArgsStr, isSrcExpr, isAnchorExpr) {
  // Supports substr(src, offset) and substring(src FROM offset) where offset advances past position(anchor IN src) or strpos(src, anchor).
  let srcPart = null;
  let offsetPart = null;
  const commaArgs = splitTopLevelCommas(subArgsStr);
  if (commaArgs.length >= 2) {
    [srcPart, offsetPart] = commaArgs;
  } else {
    const fromParts = splitTopLevelKeywordSimple(subArgsStr, /\bfrom\b/g);
    if (fromParts.length >= 2) {
      [srcPart, offsetPart] = fromParts;
    }
  }
  if (!srcPart || !offsetPart || !isSrcExpr(srcPart)) return false;
  const plusParts = splitTopLevelKeywordSimple(offsetPart, /\+/g);
  if (plusParts.length < 2) return false;
  const hasPosBase = plusParts.some((p) => {
    const clean = stripOuterParensAndTextCast(p);
    const pm = /^position\s*\(([\s\S]+)\)$/.exec(clean);
    if (pm) {
      const inP = splitTopLevelKeywordSimple(pm[1], /\bin\b/g);
      return inP.length === 2 && isAnchorExpr(inP[0]) && isSrcExpr(inP[1]);
    }
    const sm = /^(?:pg_catalog\s*\.\s*)?strpos\s*\(([\s\S]+)\)$/.exec(clean);
    if (sm) {
      const args = splitTopLevelCommas(sm[1]);
      return args.length === 2 && isSrcExpr(args[0]) && isAnchorExpr(args[1]);
    }
    return false;
  });
  const hasPositiveStep = plusParts.some((p) => {
    const clean = stripOuterParensAndTextCast(p);
    if (/^[1-9][0-9]*$/.test(clean)) return true;
    const lm = /^(?:pg_catalog\s*\.\s*)?(?:length|char_length)\s*\(([\s\S]+)\)$/.exec(clean);
    return Boolean(lm && isAnchorExpr(lm[1]));
  });
  return hasPosBase && hasPositiveStep;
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

  // Check EXECUTE first (entry #0 of historical UNREADABLE), allowing ONLY
  // verified single-target anchored + uniqueness-checked DO $edit$ blocks.
  if (RUNTIME_EXECUTE_RE.test(read.outer)) return cannot(RUNTIME_EXECUTE_WHY);
  const statements = read.outer
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const doBodyIndices = new Set();
  const verifiedDoBlocks = new Map();
  for (const s of statements) {
    if (!/^do\b/.test(s)) continue;
    const idxMatch = /\$(\d+)\$/.exec(s);
    if (!idxMatch) continue;
    const bodyIdx = Number(idxMatch[1]);
    doBodyIndices.add(bodyIdx);
    const entry = read.bodyEntries[bodyIdx];
    if (entry && RUNTIME_EXECUTE_RE.test(entry.sql)) {
      const verified = verifyAnchoredFunctionEditDoBlock(entry, read.strings);
      if (!verified.ok) return cannot(RUNTIME_EXECUTE_WHY);
      verifiedDoBlocks.set(bodyIdx, verified);
    }
  }
  for (let idx = 0; idx < read.bodyEntries.length; idx += 1) {
    if (doBodyIndices.has(idx)) continue;
    if (RUNTIME_EXECUTE_RE.test(read.bodyEntries[idx].sql)) {
      return cannot(RUNTIME_EXECUTE_WHY);
    }
  }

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
  const objects = qualifiedNames(raw);
  const add = (name) => {
    // Postgres reserves pg_ for its own; a project object spelled so is qualified.
    if (!SQL_WORDS.has(name) && !name.startsWith('pg_')) objects.add(name);
  };
  for (const verified of verifiedDoBlocks.values()) {
    defines.add(verified.targetFn);
    add(verified.targetFn);
  }
  // The rows a file writes are named by its one-word strings: an option, a key, a
  // table name passed to a function. A newer file with that word may be about them.
  const addStringsFrom = (code, strTable) => {
    for (const m of code.matchAll(/'(\d+)'/g)) {
      const word = /^'([a-z0-9_$]{4,})'$/.exec(strTable[Number(m[1])])?.[1];
      if (word) add(word);
    }
  };
  const addStrings = (code) => addStringsFrom(code, read.strings);
  const scanCodeObjects = (codeText) => {
    const withQueries = new Set([...codeText.matchAll(WITH_QUERY)].map((m) => m[1]));
    for (const m of codeText.matchAll(RELATION_POSITION))
      if (!(/^(?:from|join)\b/.test(m[0]) && withQueries.has(m[1]))) add(m[1]);
    for (const f of calledFunctions(codeText)) objects.add(f);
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
    const bodyIdx = Number(/\$(\d+)\$/.exec(s)?.[1]);
    const body = read.bodies[bodyIdx];
    if (body === undefined) return cannot('it has a DO block without a dollar-quoted body');
    const verifiedEdit = verifiedDoBlocks.get(bodyIdx);
    if (verifiedEdit) {
      for (const frag of verifiedEdit.stringLiterals) {
        for (const qn of qualifiedNames(frag)) add(qn);
        const parsedFrag = readCode(frag);
        if (parsedFrag) {
          scanCodeObjects(parsedFrag.code);
          addStringsFrom(parsedFrag.code, parsedFrag.strings);
        }
      }
      continue;
    }
    if (/\b(?:create|alter|drop|grant|revoke|truncate)\b/.test(body))
      return cannot('a DO block changes definitions');
    const writes = /\b(?:insert\s+into|update|delete\s+from|merge\s+into|copy)\b/.test(body);
    const foreign = [...calledFunctions(body)].filter((f) => !defines.has(f));
    if (newer && writes) return cannot('a DO block changes rows as it installs');
    if (newer && foreign.length > 0)
      return cannot(`a DO block runs ${foreign.slice(0, 3).join(', ')}, which it does not define`);
    if (writes || foreign.length > 0) addStrings(body);
  }
  scanCodeObjects(read.code);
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
