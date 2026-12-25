/**
 * A FUNCTION THAT IS A LIST NEVER LOSES A NAME BY ACCIDENT (2026-12-23).
 *
 * Some functions are nothing but a list: `SELECT ARRAY['a', 'b']::text[]`. Each
 * new name redefines the whole list, so a file written from an old copy drops
 * whatever was added since, and reads as a normal change. That is how
 * 20261223065841 dropped a name of fn_ca_horse_option_trial_refused.
 *
 * A name an earlier migration listed may leave the list only when the file that
 * drops it says so, one line per name, before BEGIN:
 *   -- @drops-from-list: public.fn_name 'the name' why
 */

/** Files before this version were written before the rule. */
export const LIST_CHECKED_FROM = '20261223000000';

const BODY =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\s*\(([^)]*)\)[^$;]*?\bAS\s+(\$[A-Za-z0-9_]*\$)([\s\S]*?)\4/gi;
const LITERAL = /'((?:[^']|'')*)'/g;

/** SELECT ARRAY[...]::text[], or the same list through unnest, with nothing else in the body. */
const ARRAY_FRAME =
  /^selectarray(\[\](::(text|varchar)\[\])?|\(.{0,40}unnest\(array\[\](::text\[\])?\).{0,40}\))$/;
const VALUES_FRAME = /^values(\(\))+$/;

/**
 * Map of `schema.function(args)` to its entries, for every function in the file whose body is one literal list:
 * an array's names, or a VALUES list's rows (written `a, b`).
 */
export function listFunctions(sql) {
  const out = new Map();
  for (const [, schema = 'public', name, args, , body] of sql.matchAll(BODY)) {
    const code = body.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const literals = (text) => [...text.matchAll(LITERAL)].map((m) => m[1].replace(/''/g, "'"));
    const frame = code
      .replace(LITERAL, '')
      .replace(/[\s,;]+/g, '')
      .toLowerCase();
    let entries = [];
    if (ARRAY_FRAME.test(frame)) entries = literals(code);
    else if (VALUES_FRAME.test(frame))
      entries = [...code.matchAll(/\(((?:\s*'(?:[^']|'')*'\s*,?)+)\)/g)].map((m) =>
        literals(m[1]).join(', ')
      );
    if (entries.length)
      out.set(`${schema}.${name}(${args.replace(/\s+/g, ' ').trim()})`.toLowerCase(), entries);
  }
  return out;
}

export function declaredDrops(sql) {
  return [...sql.matchAll(/^--[ \t]*@drops-from-list:[ \t]*(\S+)[ \t]+'([^']+)'[ \t]+\S/gm)].map(
    ([, fn, name]) => `${fn.toLowerCase()} ${name}`
  );
}

/** Every undeclared drop in files at or after `from`. `files`: { name, sql }, any order. */
export function droppedNames(files, from = LIST_CHECKED_FROM) {
  const problems = [];
  const last = new Map();
  for (const { name: file, sql } of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!/\bSELECT\s+ARRAY\s*[[(]|\bVALUES\s*\(/i.test(sql)) continue;
    const allowed = new Set(declaredDrops(sql));
    for (const [fn, names] of listFunctions(sql)) {
      const before = last.get(fn);
      last.set(fn, { file, names });
      if (!before || file.slice(0, 14) < from) continue;
      for (const lost of before.names.filter((n) => !names.includes(n)))
        if (!allowed.has(`${fn.split('(')[0]} ${lost}`))
          problems.push(`${file} drops '${lost}' from ${fn}, which ${before.file} lists`);
    }
  }
  return problems;
}
