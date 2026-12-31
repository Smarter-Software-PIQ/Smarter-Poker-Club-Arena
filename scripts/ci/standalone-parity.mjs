#!/usr/bin/env node
/**
 * A STANDALONE CLUB DOES WHATEVER A CLUB IN THE MIDWAY UNION DOES (owner, 2026-12-31).
 *
 * Three gaps reached production because each was built and watched through Midway:
 *   1. only the Union page could switch a recurring tournament off;
 *   2. the cash stake ceiling read Midway's id and refused every other club above 2/5;
 *   3. the Lightning category read Midway's id and gave 0.50/1 to Midway alone.
 * Nothing in review asks "and a club on its own?", so this does. It reads three things:
 *
 *   branches   every condition in the client, the engine and the edge functions that asks
 *              whether a club is in a union, or names Midway or one of its clubs, and every
 *              settings file (.json) they ship that does the same
 *   surfaces   every service, database and API call, route and shared part that only union
 *              screens use
 *   functions  every function, policy, trigger or constraint written by a migration that was
 *              not merged by 2026-12-31 (MERGED, whatever number it carries), compared with
 *              the version before it, for the same two questions
 *
 * Each one that exists is written down in docs/standalone-parity.d with why it is there and
 * what a standalone club gets instead. A new one fails until it is either removed (the
 * usual answer) or written down. Taking one out never fails. Line numbers are not read, so
 * moving code is silent. Run: node scripts/ci/standalone-parity.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const REGISTRY = 'docs/standalone-parity.d';
/** Migrations from this version on are judged. Older ones were read by hand on 2026-12-31. */
export const BASELINE = '20261231000000';
/**
 * The older ones that were here that day, three bytes of each name's hash. A migration can be
 * numbered in October and merged in January, so a number alone excuses nothing. This list is
 * closed: nothing is ever added to it, so no two branches can meet in it.
 */
const MERGED = new Set(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'standalone-parity.merged'), 'utf8')
    .replace(/\s/g, '')
    .match(/.{4}/g)
);
export const mark = (name) =>
  createHash('sha256').update(name).digest().subarray(0, 3).toString('base64');
const isLate = (name) => name < BASELINE && !MERGED.has(mark(name));

export const UNION_IDS = Object.freeze({
  'fade0000-0000-0000-0000-000000000001': 'Midway Union',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4': 'KINGS CLUB',
  'a0000000-0000-0000-0000-000000000001': 'Club JAQK',
  '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3': 'Deep Stack Society',
});

/** The same text is read once: the law judges many trees that differ by one file. */
const once = (read) => {
  const known = new Map();
  return (text) => {
    if (!known.has(text)) known.set(text, read(text));
    return known.get(text);
  };
};

const S = ts.SyntaxKind;
/** isInUnion, in_union, hasUnion, standaloneMint, MIDWAY_UNION_ID, isMidwayFreeBuy ... */
const ASKS =
  /^(?:is|has)?_?(?:club)?_?(?:in|has)_?union$|standalone|midway|^(?:kings|shark|jaqk|dss)_club/i;
/** unionId, union_id, clubUnionId, resolvedUnionId: a question only when tested for being there. */
const UNION_ID = /^(?:[a-z]+_?)?union_?id$/i;
/** KINGS_CLUB_UUID, MIDWAY_UNION_ID: a Midway club's id under a name. */
const CLUB_ID = /^(?:midway|kings|jaqk|dss)_\w*_(?:uu)?id$/i;
/** "Standalone" as in an installed app, an unembedded page or a drawing pass. */
const ANOTHER_SENSE = /standalone(?:pwa|displaymode|tablekey|equity|shortcut)|^standalone$/i;

const nameOf = (node) =>
  ts.isIdentifier(node)
    ? node.text
    : ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isCallExpression(node)
        ? nameOf(node.expression)
        : null;
const bare = (node) => {
  let n = node;
  while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n))
    n = n.expression;
  return n;
};
const isNothing = (node) =>
  node.kind === S.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined');
const asks = (node) => {
  const name = nameOf(node);
  if (!name || !ASKS.test(name)) return false;
  if (!ANOTHER_SENSE.test(name)) return true;
  // opts.standalone and standalone(club) are about a club; navigator.standalone is not.
  return /^standalone$/i.test(name) && !/navigator|^nav\b/.test(node.getText());
};
const holdsUnionId = (node) => {
  const name = nameOf(node);
  return !!name && !ts.isCallExpression(node) && UNION_ID.test(name) && !ASKS.test(name);
};

const DATA = /\.json$/;
/** unionOnly, requiresUnion, "union_only": a setting that says who it is for. */
const FOR_A_UNION = /^(?:in_?)?unions?_?only$|^(?:requires?|needs?|only)_?(?:in_?)?_?unions?$/i;
/** The same two questions of a settings file: a union club's id, or a setting for union clubs. */
function readSettings(text) {
  const found = new Map();
  const add = (key) => found.set(key, (found.get(key) ?? 0) + 1);
  for (const [, words, key] of text.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?/g)) {
    for (const [id, name] of Object.entries(UNION_IDS)) if (words.includes(id)) add(`id: ${name}`);
    if (FOR_A_UNION.test(words) || (key && ASKS.test(words) && !ANOTHER_SENSE.test(words)))
      add(words);
  }
  return found;
}

/** What each condition asks about union membership: Map of the question's text to how often. */
const branchesOf = once(() => new Map());
export function branchesIn(file, text) {
  const known = branchesOf(text);
  if (!known.has(file)) known.set(file, readBranches(file, text));
  return known.get(file);
}
function readBranches(file, text) {
  const found = new Map();
  if (!/union|midway|standalone|(?:kings|shark|jaqk|dss)_club|[0-9a-f]{8}-/i.test(text))
    return found;
  if (DATA.test(file)) return readSettings(text);
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    /[jt]sx$/.test(file)
      ? ts.ScriptKind.TSX
      : /js$/.test(file)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS
  );
  const counted = new Set();
  const add = (node, label) => {
    if (counted.has(node.pos + ':' + node.end)) return;
    counted.add(node.pos + ':' + node.end);
    const key = label ?? node.getText().replace(/\s+/g, ' ');
    found.set(key, (found.get(key) ?? 0) + 1);
  };
  const question = (node) => {
    const e = bare(node);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === S.AmpersandAmpersandToken || op === S.BarBarToken) {
        question(e.left);
        question(e.right);
      } else if (
        [
          S.EqualsEqualsToken,
          S.EqualsEqualsEqualsToken,
          S.ExclamationEqualsToken,
          S.ExclamationEqualsEqualsToken,
        ].includes(op)
      ) {
        const sides = [bare(e.left), bare(e.right)];
        if (
          sides.some(asks) ||
          sides.some((x) => ts.isStringLiteralLike(x) && /^(?:midway|standalone)$/i.test(x.text)) ||
          (sides.some(holdsUnionId) && sides.some(isNothing))
        )
          add(e);
      }
      return;
    }
    if (ts.isPrefixUnaryExpression(e) && e.operator === S.ExclamationToken)
      return question(e.operand);
    if (ts.isCallExpression(e) && nameOf(e.expression) === 'Boolean')
      return e.arguments.forEach(question);
    if (asks(e) || holdsUnionId(e)) add(e);
  };
  const visit = (node) => {
    if (ts.isIfStatement(node) || ts.isWhileStatement(node)) question(node.expression);
    else if (ts.isConditionalExpression(node)) question(node.condition);
    else if (ts.isBinaryExpression(node) || ts.isPrefixUnaryExpression(node)) question(node);
    else if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer)) {
      const e = node.initializer.expression && bare(node.initializer.expression);
      // disabled={isInUnion}: the answer itself switches something. unionId={unionId} only passes it on.
      if (
        e &&
        asks(e) &&
        node.name.getText() !== nameOf(e) &&
        /^(?:disabled|hidden|readOnly)$/.test(node.name.getText())
      )
        add(e);
    } else if (ts.isStringLiteralLike(node)) {
      for (const [id, name] of Object.entries(UNION_IDS))
        if (node.text.includes(id)) add(node, `id: ${name}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // The id of a Midway club brought in by name, and sent somewhere instead of compared: the
  // whole file is that club's.
  for (const statement of source.statements) {
    const names = ts.isImportDeclaration(statement) && statement.importClause?.namedBindings;
    if (!names || !ts.isNamedImports(names)) continue;
    for (const one of names.elements) {
      const name = (one.propertyName ?? one.name).text;
      if (CLUB_ID.test(name) && ![...found.keys()].some((key) => key.includes(one.name.text)))
        add(one, `uses: ${name}`);
    }
  }
  return found;
}

// ── What only union screens can do ─────────────────────────────────────────

const unionScreen = (file) => /(?:^|\/)(?:use)?Unions?[A-Z][^/]*$|\/union\//.test(file);

// A type is not a mount: `import type` from a club screen puts nothing on it.
const importsOf = once((text) =>
  [
    ...text
      .replace(/\b(?:import|export)\s+type\b[^;'"]*['"][^'"]*['"]/g, '')
      .matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]((?:\.|@\/)[^'"]+)['"]/g),
  ].map((m) => m[1])
);

/** Union screens, and every component or hook that nothing but a union screen mounts. */
function unionScreens(files) {
  const known = new Set(files.map(([path]) => path));
  const importers = new Map();
  for (const [path, text] of files)
    for (const from of importsOf(text)) {
      const base = from.startsWith('@/') ? `src/${from.slice(2)}` : posix.join(dirname(path), from);
      const at = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}.jsx`].find((p) =>
        known.has(p)
      );
      if (at) importers.set(at, (importers.get(at) ?? new Set()).add(path));
    }
  const screens = new Set([...known].filter(unionScreen));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [path, by] of importers)
      if (
        !screens.has(path) &&
        /^src\/(?:components|hooks)\//.test(path) &&
        [...by].every((p) => screens.has(p))
      )
        grew = !!screens.add(path);
  }
  return screens;
}

/** [service calls, database and API calls] written in one file. */
const callsIn = once((text) => {
  const all = (pattern, name) => [...text.matchAll(pattern)].map(name);
  return [
    all(
      /\b(\w*[sS]ervice)\s*\.\s*(\w+)\s*\(/g,
      (m) => `${m[1][0].toLowerCase()}${m[1].slice(1)}.${m[2]}`
    ),
    [
      ...all(/\.\s*rpc\(\s*['"`](\w+)['"`]/g, (m) => `rpc ${m[1]}`),
      ...all(/\.\s*from\(\s*['"`](\w+)['"`]/g, (m) => `table ${m[1]}`),
      ...all(/\.\s*invoke\(\s*['"`]([\w-]+)['"`]/g, (m) => `function ${m[1]}`),
      ...all(/['"`](\/api\/[^'"`?\s]+)/g, (m) => `api ${m[1]}`),
    ],
  ];
});

/** Every call and every shared part used by union screens and by nothing else. */
export function unionOnlyCalls(files) {
  const callers = new Map();
  const screens = unionScreens(files);
  for (const [file, text] of files) {
    if (!file.startsWith('src/')) continue;
    const [services, direct] = callsIn(text);
    // A union service's own calls are judged by who calls the service.
    const own = /^src\/services\//.test(file) && unionScreen(file);
    for (const what of own ? services : [...services, ...direct])
      callers.set(what, (callers.get(what) ?? new Set()).add(file));
  }
  const calls = [...callers]
    .filter(([, where]) => [...where].every((path) => screens.has(path)))
    .map(([what]) => what);
  // A part that is not named for a union was made for any club. It may call nothing at all.
  const parts = [...screens].filter((path) => !unionScreen(path)).map((path) => `part ${path}`);
  return [...calls, ...parts].sort();
}

/** Union routes with no club route of the same name. */
export function unionOnlyRoutes(app) {
  const routes = (kind) =>
    new Set(
      [...app.matchAll(new RegExp(`path="/?${kind}s/:${kind}Id(/[^"]*)?"`, 'g'))].map(
        (m) => m[1] ?? '/'
      )
    );
  const club = routes('club');
  return [...routes('union')]
    .filter((path) => !club.has(path))
    .map((p) => `route ${p}`)
    .sort();
}

// ── What a migration writes ────────────────────────────────────────────────

const uncommented = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const CREATES =
  /CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+((?:"?\w+"?\s*\.\s*)?"?\w+"?)\s*\(/gi;
const plainName = (raw) =>
  raw
    .replace(/["\s]/g, '')
    .replace(/^public\./, '')
    .toLowerCase();

/** [name, body] of every function in a migration, and the statements outside them that make a rule. */
export const rulesIn = once((sql) => {
  const functions = [];
  const spans = [];
  for (const m of sql.matchAll(CREATES)) {
    const rest = sql.slice(m.index);
    const open = /\bAS\s+(\$\w*\$)/i.exec(rest);
    const next = rest
      .slice(m[0].length)
      .search(/CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i);
    if (!open || (next >= 0 && next + m[0].length < open.index)) continue;
    const from = open.index + open[0].length;
    const to = rest.indexOf(open[1], from);
    if (to < 0) continue;
    functions.push([plainName(m[1]), uncommented(rest.slice(from, to))]);
    spans.push([m.index, m.index + to + open[1].length]);
  }
  let outside = '';
  let at = 0;
  for (const [from, to] of spans) {
    if (from < at) continue;
    outside += sql.slice(at, from) + ';';
    at = to;
  }
  outside = uncommented(outside + sql.slice(at));
  const rules = [];
  const rewritten = [];
  // A function rewritten from its own live text: the words of the change are the rule.
  for (const m of outside.matchAll(/\bDO\s+(\$\w*\$)([\s\S]*?)\1/gi))
    if (
      /pg_get_functiondef/i.test(m[2]) &&
      /\bEXECUTE\b/i.test(m[2]) &&
      /\breplace\s*\(/i.test(m[2])
    )
      rewritten.push(m[2]);
  const statements = outside.replace(/\bDO\s+(\$\w*\$)[\s\S]*?\1/gi, ' ');
  for (const statement of statements.split(';')) {
    const policy = /CREATE\s+POLICY\s+("[^"]+"|\w+)/i.exec(statement);
    const trigger = /CREATE\s+(?:CONSTRAINT\s+)?TRIGGER\s+("[^"]+"|\w+)/i.exec(statement);
    const check = /ADD\s+CONSTRAINT\s+("[^"]+"|\w+)\s+CHECK/i.exec(statement);
    const found = policy ?? trigger ?? check;
    if (found) rules.push([plainName(found[1]), statement]);
  }
  return { functions, rules, rewritten };
});

/** Where the answer turns somebody away. Choosing whose bank or board to read is not a limit. */
const TURNS_AWAY =
  /\bRAISE\s+EXCEPTION\b|'(?:ok|success|allowed|eligible|available)'\s*,\s*false\b|\bRETURN\s+(?:false|NULL)\b/i;

/** The questions one rule asks: Map of question to how often. */
export function questionsInSql(body, reads = 'refusals') {
  const found = new Map();
  const add = (key) => found.set(key, (found.get(key) ?? 0) + 1);
  for (const [id, name] of Object.entries(UNION_IDS))
    for (let i = body.indexOf(id); i >= 0; i = body.indexOf(id, i + 1)) add(`id: ${name}`);
  for (const m of body.matchAll(/\b\w*is_midway\w*/gi)) add(m[0].toLowerCase());
  // A function rewritten by replace() checks its own edit with IF ... RAISE: only names count there.
  if (reads === 'names') return found;
  // IF <condition> THEN <what happens>, up to the next branch.
  const branches =
    reads === 'everything'
      ? [body]
      : [
          ...body.matchAll(
            /\b(?:ELS)?IF\b([\s\S]*?)\bTHEN\b([\s\S]*?)(?=\bELSE\b|\bELSIF\b|\bEND\s+IF\b)/gi
          ),
        ]
          .filter((m) => TURNS_AWAY.test(m[2]))
          .map((m) => m[1]);
  for (const condition of branches) {
    for (const m of condition.matchAll(/\b((?!p_)\w*union(?:_id)?)\s+IS\s+(NOT\s+)?NULL/gi))
      add(`${m[1].toLowerCase()} is ${m[2] ? 'not ' : ''}null`);
    for (const m of condition.matchAll(/\b(\w*(?:in_union|standalone)\w*)\b/gi))
      add(m[1].toLowerCase());
    for (const m of condition.matchAll(
      /(NOT\s+)?EXISTS\s*\(\s*SELECT\s+[^;]{0,80}?\bFROM\s+(?:public\s*\.\s*)?union_clubs\b/gi
    ))
      add(`${m[1] ? 'not ' : ''}exists in union_clubs`);
  }
  return found;
}

/** `-- @standalone-clubs: <why it differs, and what a standalone club gets>` in the migration. */
const answered = (sql) => /^--\s*@standalone-clubs:\s*\S.{20,}/m.test(sql);

const written = once((sql) => [...sql.matchAll(CREATES)].map((m) => plainName(m[1])));

const more = (now, before) =>
  [...now].filter(([key, n]) => n > (before?.get(key) ?? 0)).map(([key, n]) => [key, n]);

/** migrations: [name, sql] in version order. Every question a judged migration adds to a rule. */
export function newSqlQuestions(migrations) {
  const added = [];
  const late = migrations.filter(([name]) => isLate(name));
  const judged = [...late, ...migrations.filter(([name]) => name >= BASELINE)];
  // A late one runs after everything merged before it, so it is compared with the newest of those.
  if (late.length)
    migrations = [...migrations.filter(([name]) => name < BASELINE && !isLate(name)), ...judged];
  const wanted = new Set();
  const parsed = new Map();
  for (const [name, sql] of judged) {
    const rules = rulesIn(sql);
    parsed.set(name, rules);
    rules.functions.forEach(([fn]) => wanted.add(fn));
  }
  const last = new Map();
  for (const [name, sql] of migrations) {
    if (!parsed.has(name)) {
      if (!wanted.size) continue;
      if (!written(sql).some((fn) => wanted.has(fn))) continue;
      for (const [fn, body] of rulesIn(sql).functions)
        if (wanted.has(fn)) last.set(fn, questionsInSql(body));
      continue;
    }
    const { functions, rules, rewritten } = parsed.get(name);
    const settled = answered(sql);
    for (const [fn, body] of functions) {
      const now = questionsInSql(body);
      for (const [question, times] of more(now, last.get(fn)))
        if (!settled) added.push({ where: name, rule: fn, question, times });
      last.set(fn, now);
    }
    for (const [rule, body] of rules)
      for (const [question, times] of questionsInSql(body, 'everything'))
        if (!settled) added.push({ where: name, rule, question, times });
    for (const body of rewritten)
      for (const [question, times] of questionsInSql(body, 'names'))
        if (!settled) added.push({ where: name, rule: 'a rewritten function', question, times });
  }
  return added;
}

// ── The register ───────────────────────────────────────────────────────────

const said = (value) => typeof value === 'string' && value.trim().length >= 12;

/**
 * One JSON file per entry: { path | screens | migration, asks?, why, standaloneGets }.
 * `untilMigration` marks a known gap: the entry stops counting once that migration is here.
 * No two names may be equal when lowercased.
 */
export function readRegister(entries, here = []) {
  const problems = [];
  const paths = new Map();
  const whole = [];
  const migrations = new Map();
  const surfaces = new Set();
  const names = new Map();
  for (const [name, entry] of entries) {
    // Entries are named after paths, and Horse* and horse* are two paths but one file on a Mac.
    const same = names.get(name.toLowerCase());
    if (same)
      problems.push(
        `${REGISTRY}/${name}: a Mac cannot tell it from ${same}; add a word to one of the names`
      );
    names.set(name.toLowerCase(), name);
    if (entry.untilMigration && here.some(([m]) => m.startsWith(entry.untilMigration))) continue;
    const groups = entry.screens ?? [entry];
    for (const group of groups)
      if (!said(group.why) || !said(group.standaloneGets))
        problems.push(
          `${REGISTRY}/${name}: say why it is there, and what a standalone club gets instead`
        );
    if (entry.screens) entry.screens.forEach((g) => g.calls.forEach((call) => surfaces.add(call)));
    else if (entry.migration) migrations.set(entry.migration, entry.asks ?? {});
    else if (entry.asks) paths.set(entry.path, entry.asks);
    else if (entry.path)
      whole.push(
        new RegExp(`^${entry.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
      );
    else problems.push(`${REGISTRY}/${name}: names nothing`);
  }
  return { problems, paths, whole, migrations, surfaces };
}

const ANSWER =
  'A standalone club does whatever a club in the Midway Union does (owner, 2026-12-31). Make the rule the same for both; ' +
  `if it truly cannot be, record it in ${REGISTRY} with why, and what a standalone club gets instead. ` +
  'A migration says it in its own header: -- @standalone-clubs: <why, and what a standalone club gets>';

export function judge({ files, app, migrations, register }) {
  const { problems, paths, whole, surfaces } = register;
  const refused = [...problems];
  for (const [file, text] of files) {
    if (whole.some((pattern) => pattern.test(file))) continue;
    const known = paths.get(file) ?? {};
    for (const [question, n] of branchesIn(file, text))
      if (n > (known[question] ?? 0))
        refused.push(
          `${file}: ${question.startsWith('id: ') ? `names ${question.slice(4)} by its id` : question.startsWith('uses: ') ? `works for one Midway club, ${question.slice(6)}` : `\`${question}\` asks whether a club is in a union`}` +
            (known[question] ? ` ${n} times, ${known[question]} recorded` : '')
        );
  }
  for (const what of [...unionOnlyCalls(files), ...unionOnlyRoutes(app)])
    if (!surfaces.has(what))
      refused.push(
        `${what}: only a union's screens ${what.startsWith('part ') ? 'show' : 'can do'} this`
      );
  for (const { where, rule, question, times } of newSqlQuestions(migrations))
    if (times > (register.migrations.get(where)?.[`${rule}: ${question}`] ?? 0))
      refused.push(
        `supabase/migrations/${where}: ${rule} now ${question.startsWith('id: ') ? `names ${question.slice(4)} by its id` : `turns somebody away on \`${question}\``}`
      );
  return refused;
}

const CODE = /\.[cm]?[jt]sx?$/;
const NOT_SHIPPED =
  /\.test\.|\.test-support\.|\.d\.[cm]?ts$|\/(?:__tests__|testing|fixtures|__fixtures__|certification)\/|[.-]fixture\.json$/;
export function read(root) {
  const files = [];
  const walk = (dir, code = true) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const { name } = entry;
      const path = `${dir}/${name}`;
      if (name === 'node_modules' || name === 'dist') continue;
      if (entry.isDirectory()) walk(path, code);
      else if ((DATA.test(name) || (code && CODE.test(name))) && !NOT_SHIPPED.test(path))
        files.push([path, readFileSync(join(root, path), 'utf8')]);
    }
  };
  walk('src');
  walk('server/src');
  walk('supabase/functions');
  walk('public', false);
  const sql = join(root, 'supabase/migrations');
  const migrations = readdirSync(sql)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => [name, readFileSync(join(sql, name), 'utf8')]);
  const at = join(root, REGISTRY);
  const entries = existsSync(at)
    ? readdirSync(at)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => [name, JSON.parse(readFileSync(join(at, name), 'utf8'))])
    : [];
  return {
    files,
    app: readFileSync(join(root, 'src/App.tsx'), 'utf8'),
    migrations,
    register: readRegister(entries, migrations),
    entries,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const refused = judge(read(process.cwd()));
  if (refused.length) {
    refused.forEach((line) => console.log(`::error::${line}`));
    console.log(`\n${ANSWER}`);
    process.exit(1);
  }
  console.log('Nothing here gives a standalone club less than a club in the Midway Union.');
}
