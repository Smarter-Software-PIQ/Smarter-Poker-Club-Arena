import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * WHAT THE MIGRATIONS LEAVE A FUNCTION SAYING (2026-12-31).
 *
 * A law that reads the migration a function was born in stays green after a
 * later migration takes the rule out: Phase 7 item 1 was removed on purpose
 * three days after it shipped and its law never noticed. This starts from the
 * newest migration that DEFINES the function and carries out every later EDIT
 * of it, in order. An edit in this repository is a DO block that reads the
 * function with pg_get_functiondef and executes the text with some of it
 * replaced, or a call that hands a list of old and new texts to a function the
 * file makes for itself; the replacements are literals, so they can be carried
 * out here.
 *
 * An edit this cannot carry out throws. It never answers with a body that is
 * older than the one the migrations install.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const read = new Map<string, string>();
let names: string[] | null = null;
const files = () =>
  (names ??= readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .reverse());
const sqlOf = (file: string) => {
  if (!read.has(file)) read.set(file, readFileSync(resolve(DIR, file), 'utf8'));
  return read.get(file)!;
};

/** The statement that defines `name`, whole, or null. The last one wins when a file has two. */
export function definitionIn(sql: string, name: string): string | null {
  const head = new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION (?:[a-z_]+\\.)?${name}\\s*\\(`, 'gim');
  let found: string | null = null;
  for (const m of sql.matchAll(head)) {
    const rest = sql.slice(m.index);
    const tag = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(rest);
    if (!tag) continue;
    const from = tag.index + tag[0].length;
    const close = rest.indexOf(tag[1], from);
    if (close > from) found = rest.slice(0, close + tag[1].length);
  }
  return found;
}

/**
 * `SELECT pg_temp.x('f(..)'::regprocedure, ARRAY[old, ..], ARRAY[new, ..]);` replaces each old text by
 * the new one at its place, through a function the file makes for itself. Each such statement about
 * `name`, as the replace() calls it stands for. One that is not two lists of literals is left out, so
 * a reader can count what it could not read.
 */
export function substitutionsIn(sql: string, name: string): Array<{ at: number; body: string }> {
  const out: Array<{ at: number; body: string }> = [];
  const call = new RegExp(
    `pg_temp\\.\\w+\\(\\s*'(?:[a-z_]+\\.)?${name}\\([^']*\\)'::regprocedure\\s*,`,
    'g'
  );
  for (const m of sql.matchAll(call)) {
    const all = tokens(sql.slice(m.index + m[0].length));
    let i = 0;
    const list = (): string[] | null => {
      if (all[i]?.value.toUpperCase() !== 'ARRAY' || all[i + 1]?.value !== '[') return null;
      const items: string[] = [];
      for (i += 2, items.push(''); all[i] && all[i].value !== ']'; i++) {
        const t = all[i];
        if (t.kind === 'text') items[items.length - 1] += t.value;
        else if (t.value === ',' && t.kind === 'mark') items.push('');
        else if (t.value !== '||') return null;
      }
      i++;
      return items;
    };
    const from = list();
    if (all[i++]?.value !== ',') continue;
    const to = list();
    // An empty text is a place this cannot tell from one it failed to read.
    if (!from || !to || from.length !== to.length || [...from, ...to].includes('')) continue;
    out.push({
      at: m.index,
      body: from
        .map(
          (old, n) =>
            `d := replace(d, $subst_old$${old}$subst_old$, $subst_new$${to[n]}$subst_new$);`
        )
        .join('\n'),
    });
  }
  return out;
}

/** The edits of `name` a file makes in place, in the order of the file. */
export function editsIn(sql: string, name: string): string[] {
  const out = substitutionsIn(sql, name);
  const named = new RegExp(`'(?:[a-z_]+\\.)?${name}\\([^']*\\)'`);
  // Asked about, not taken to be rewritten: to_regprocedure('f(..)'), md5(pg_get_functiondef('f(..)' ...,
  // strpos(pg_get_functiondef('f(..)' ..., position(x IN pg_get_functiondef('f(..)' ...
  const asked =
    /(?:to_regprocedure\(|(?:md5\(|strpos\(|\bIN\s+)(?:pg_catalog\.)?pg_get_functiondef\()\s*'[^']*'/gi;
  for (const m of sql.matchAll(/^DO (\$[A-Za-z0-9_]*\$)/gm)) {
    const from = m.index + m[0].length;
    const close = sql.indexOf(m[1], from);
    if (close < 0) continue;
    const body = sql.slice(from, close);
    if (
      named.test(body.replace(asked, '')) &&
      body.includes('pg_get_functiondef') &&
      /\breplace\s*\(/.test(body) &&
      /\bEXECUTE\b/.test(body)
    )
      out.push({ at: m.index, body });
  }
  return out.sort((a, b) => a.at - b.at).map((edit) => edit.body);
}

type Token = { kind: 'text' | 'word' | 'mark'; value: string };

/** Enough of the language to read assignments and replace() calls: strings, words, marks. */
function tokens(body: string): Token[] {
  const out: Token[] = [];
  const next =
    /--[^\n]*|\/\*[\s\S]*?\*\/|(\$[A-Za-z0-9_]*\$)([\s\S]*?)\1|([eE]?)'((?:[^']|'')*)'|([A-Za-z_][A-Za-z0-9_.]*)|(:=|\|\||\S)/g;
  for (const m of body.matchAll(next)) {
    if (m[1] !== undefined) out.push({ kind: 'text', value: m[2] });
    else if (m[4] !== undefined) {
      const plain = m[4].replace(/''/g, "'");
      out.push({ kind: 'text', value: m[3] ? plain.replace(/\\n/g, '\n') : plain });
    } else if (m[5] !== undefined) out.push({ kind: 'word', value: m[5] });
    else if (m[6] !== undefined) out.push({ kind: 'mark', value: m[6] });
  }
  return out;
}

/** What one edit replaces, in order. `to` is null where the new text is not made of literals. */
export function replacementsIn(body: string): Array<{ from: string; to: string | null }> {
  const all = tokens(body);
  const known = new Map<string, string>();
  /** literal | variable, joined with ||, up to one of `ends`; null when it is anything else. */
  const term = (at: number, ends: string[]): { value: string | null; end: number } => {
    let value: string | null = '';
    let depth = 0;
    let i = at;
    for (; i < all.length; i++) {
      const t = all[i];
      if (t.kind === 'mark') {
        if (depth === 0 && ends.includes(t.value)) break;
        if (t.value === '(') depth++;
        if (t.value === ')') depth--;
        if (t.value !== '||') value = null;
        continue;
      }
      const part = t.kind === 'text' ? t.value : known.get(t.value);
      value = value === null || part === undefined ? null : value + part;
    }
    return { value, end: i };
  };
  const pairs: Array<{ from: string; to: string | null }> = [];
  for (let i = 0; i < all.length; i++) {
    const t = all[i];
    if (t.kind === 'mark' && t.value === ':=') {
      // `name := x`, `name text := x`, `name constant text := x`
      let j = i - 1;
      if (all[j]?.value.toLowerCase() === 'text') j--;
      if (all[j]?.value.toLowerCase() === 'constant') j--;
      const { value } = term(i + 1, [';']);
      if (all[j]?.kind === 'word' && value !== null) known.set(all[j].value, value);
      continue;
    }
    if (t.kind !== 'word' || t.value.toLowerCase() !== 'replace' || all[i + 1]?.value !== '(')
      continue;
    const subject = term(i + 2, [',']);
    const from = term(subject.end + 1, [',']);
    const to = term(from.end + 1, [')']);
    // replace(x, y, '') is how these blocks count an anchor.
    if (to.value === '') continue;
    if (from.value !== null) pairs.push({ from: from.value, to: to.value });
  }
  return pairs;
}

/** Carries out one edit on `text`. Throws when nothing it replaces is there. */
export function applyEdit(text: string, body: string, name: string): string {
  let out = text;
  let applied = 0;
  for (const { from, to } of replacementsIn(body)) {
    // A replacement for another function of the same block is not in this text.
    if (!out.includes(from)) continue;
    if (to === null)
      throw new Error(`an edit of ${name} replaces text with something this helper cannot read`);
    out = out.split(from).join(to);
    applied++;
  }
  if (applied === 0) throw new Error(`an edit of ${name} could not be carried out`);
  return out;
}

export interface FunctionNow {
  /** The migration that last defined or edited it. */
  file: string;
  text: string;
}

const answers = new Map<string, FunctionNow>();

/**
 * Newest migration first, back to the one that defines it; then every edit since, in order.
 * `before` stops short of a migration version: the function as it stood until then.
 */
export function functionNow(name: string, before = ''): FunctionNow {
  const key = `${name} ${before}`;
  const known = answers.get(key);
  if (known) return known;
  const later: Array<{ file: string; body: string }> = [];
  for (const file of files()) {
    if (before && file >= before) continue;
    const sql = sqlOf(file);
    if (!sql.includes(name)) continue;
    const definition = definitionIn(sql, name);
    // In the file that defines it, only what comes after the definition is an edit of it.
    const after = definition ? sql.slice(sql.lastIndexOf(definition) + definition.length) : sql;
    later.unshift(...editsIn(after, name).map((body) => ({ file, body })));
    if (!definition) continue;
    const now = { file, text: definition };
    for (const edit of later) {
      try {
        now.text = applyEdit(now.text, edit.body, name);
      } catch (e) {
        throw new Error(`${edit.file}: ${(e as Error).message}`);
      }
      now.file = edit.file;
    }
    answers.set(key, now);
    return now;
  }
  throw new Error(`no migration defines ${name}`);
}

/** The function as the migrations leave it. */
export const newestFunctionText = (name: string): string => functionNow(name).text;

/**
 * A statement that installs that function over whatever a proof has installed. A proof that stops
 * at the migration it was written for stays green after a later one takes the fix out (2026-12-31).
 */
export const installNewest = (name: string, before = ''): string =>
  `${functionNow(name, before).text.replace(/^CREATE FUNCTION/i, 'CREATE OR REPLACE FUNCTION')};\n`;

/** The same edit as a statement, for a function only the database holds the text of. */
function editStatement(name: string, body: string, file: string): string {
  const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
  const steps = replacementsIn(body).map(({ from, to }) =>
    [
      `  IF strpos(d, ${literal(from)}) > 0 THEN`,
      to === null
        ? `    RAISE EXCEPTION '${file} replaces text of ${name} with something the proof cannot read';`
        : `    d := replace(d, ${literal(from)}, ${literal(to)}); n := n + 1;`,
      '  END IF;',
    ].join('\n')
  );
  return `SET standard_conforming_strings = on;
DO $later_edit$
DECLARE
  d text := pg_get_functiondef((SELECT p.oid FROM pg_proc p WHERE p.proname = '${name}'));
  n integer := 0;
BEGIN
${steps.join('\n')}
  IF n = 0 THEN RAISE EXCEPTION 'the edit of ${name} in ${file} could not be carried out'; END IF;
  EXECUTE d;
END
$later_edit$;
`;
}

/**
 * What the migrations after `file` make of a function that `file` edited in a way this helper cannot
 * read: the newest later definition, then every later edit, as statements the database carries out
 * on the text it holds. '' when nothing later touches it.
 */
export function installSince(name: string, file: string): string {
  const steps: string[] = [];
  for (const later of files().filter((f) => f > file)) {
    const sql = sqlOf(later);
    if (!sql.includes(name)) continue;
    const definition = definitionIn(sql, name);
    const after = definition ? sql.slice(sql.lastIndexOf(definition) + definition.length) : sql;
    steps.unshift(...editsIn(after, name).map((body) => editStatement(name, body, later)));
    if (definition) {
      steps.unshift(`${definition.replace(/^CREATE FUNCTION/i, 'CREATE OR REPLACE FUNCTION')};\n`);
      break;
    }
  }
  return steps.join('');
}
