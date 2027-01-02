import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyEdit, definitionIn, editsIn, substitutionsIn } from './newestFunctionText';

/**
 * WHAT LATER MIGRATIONS MAKE OF A FUNCTION A PROOF HAS INSTALLED (2027-01-01).
 *
 * A proof that installs one migration and stops there stays green after a later one rewrites the
 * function: the words a law looks for can all still be there while the behaviour is gone. This takes
 * the text the proof has installed and carries every later definition and edit onto it, so the same
 * assertions run on what the migrations really leave. A change it cannot read throws.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
let all: Array<{ file: string; sql: string }> | null = null;
const migrations = () =>
  (all ??= readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, sql: readFileSync(resolve(DIR, file), 'utf8') })));

/**
 * `text`, as the migrations after `version` leave it. `name` has no schema; a body ends with no semicolon.
 * `installed` names later files the proof has installed whole, by the end of their names: they are in `text`.
 */
export function carriedPast(
  version: string,
  name: string,
  text: string,
  installed: string[] = []
): string {
  let now = text;
  for (const later of migrations()) {
    if (later.file.slice(0, 14) <= version || !later.sql.includes(name)) continue;
    if (installed.some((file) => later.file.endsWith(file))) continue;
    const definition = definitionIn(later.sql, name);
    const rest = definition
      ? later.sql.slice(later.sql.lastIndexOf(definition) + definition.length)
      : later.sql;
    now = definition?.replace(/^CREATE FUNCTION/i, 'CREATE OR REPLACE FUNCTION') ?? now;
    // A file that rewrites it through a function of its own is read when it lists the old and new texts.
    const calls =
      rest.match(new RegExp(`pg_temp\\.\\w+\\(\\s*'(?:[a-z_]+\\.)?${name}\\(`, 'g')) ?? [];
    if (calls.length !== substitutionsIn(rest, name).length)
      throw new Error(`${later.file} rewrites ${name} in a way this proof cannot read`);
    try {
      for (const edit of editsIn(rest, name)) now = applyEdit(now, edit, name);
    } catch (e) {
      throw new Error(`${later.file}: ${(e as Error).message}`);
    }
  }
  return now;
}
