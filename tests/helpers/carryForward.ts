import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { carriedPast } from './laterBodies';

/**
 * A PROOF GOES ON TO THE BODY PRODUCTION RUNS (2027-01-01).
 *
 * The audit of the December 31 fixes found nine whose proof installed the migration that made the fix
 * and stopped there, so a later migration that took the fix out stayed green. The audit of January 1
 * found five more, written the same night. This carries every function a migration leaves behind past
 * all later migrations, in the database the proof has built, so the same cases run on what they make
 * of it. The functions are read out of the migration itself: there is no list to forget.
 *
 * A later change this cannot read throws, and so does one that leaves the function as it was.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');

/** What this migration replaces (its own @replaces-md5 lines) or creates. */
export function functionsIn(sql: string): string[] {
  const names = [
    ...sql.matchAll(/^-- @replaces-md5: ((?:public|smarter_private)\.\w+)\(/gm),
    ...sql.matchAll(/^CREATE (?:OR REPLACE )?FUNCTION ((?:public|smarter_private)\.\w+)\s*\(/gm),
  ].map((m) => m[1]);
  return [...new Set(names)];
}

/** The same, of the file with this suffix. */
export function functionsOf(suffix: string): { version: string; functions: string[] } {
  const files = readdirSync(DIR).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`${suffix}: ${files.length} files`);
  const functions = functionsIn(readFileSync(resolve(DIR, files[0]), 'utf8'));
  if (functions.length === 0) throw new Error(`${suffix} leaves no function`);
  return { version: files[0].slice(0, 14), functions };
}

/** Anything that answers one value and runs statements on a scratch server. */
export interface Scratch {
  play(sql: string): string;
}

/**
 * What the new text calls or reads and the old one did not, that the database lacks. PostgreSQL finds
 * that out only when the line runs, and a function that catches its own errors then answers as if
 * nothing had happened (January 1: findings that opened no incident, in the proof only).
 */
function missing(db: Scratch, old: string, text: string): string[] {
  const names = (sql: string) =>
    new Set(
      sql
        .replace(/\/\*[\s\S]*?\*\/|--.*$/gm, '')
        .match(/\b(?:public|smarter_private)\.[a-z_]\w*/g) ?? []
    );
  const before = names(old);
  return [...names(text)].filter(
    (name) =>
      !before.has(name) &&
      db.play(
        `select to_regclass('${name}') is null and to_regtype('${name}') is null and not exists (
           select 1 from pg_proc p where p.pronamespace = to_regnamespace('${name.split('.')[0]}') and p.proname = '${name.split('.')[1]}');`
      ) === 't'
  );
}

/**
 * Plays what later migrations make of them. Returns the names of those that changed. `installed` are
 * the later files the proof has installed whole itself, by the end of their names.
 */
export function carryForward(
  db: Scratch,
  suffix: string,
  only: (name: string) => boolean = () => true,
  installed: string[] = []
): string[] {
  const { version, functions } = functionsOf(suffix);
  const changed: string[] = [];
  for (const name of functions.filter(only)) {
    const where = `to_regnamespace('${name.split('.')[0]}') and proname = '${name.split('.')[1]}'`;
    const read = () =>
      db.play(
        `select string_agg(pg_get_functiondef(oid), E'\\n' order by oid) from pg_proc where pronamespace = ${where};`
      );
    const count = Number(db.play(`select count(*) from pg_proc where pronamespace = ${where};`));
    const now = read();
    const text = carriedPast(version, name.split('.')[1], now, installed);
    if (text === now) continue;
    if (count !== 1)
      throw new Error(`${name} has ${count} versions here; name the one that changed`);
    const gone = missing(db, now, text);
    if (gone.length > 0)
      throw new Error(
        `a later migration makes ${name} use ${gone.join(', ')}, which this proof does not have; install that file whole first`
      );
    db.play(`set check_function_bodies = off; ${text};`);
    if (Number(db.play(`select count(*) from pg_proc where pronamespace = ${where};`)) !== 1)
      throw new Error(`a later migration gives ${name} other arguments; play both`);
    changed.push(name);
  }
  return changed;
}

/**
 * Plays what later migrations do to the triggers the file with this suffix creates: a drop, a new
 * shape, or a switch on its table. A trigger taken off leaves every function as it was, so the
 * function bodies alone cannot show it. Returns how many statements it played.
 */
export function carryTriggers(db: Scratch, suffix: string): number {
  const { version } = functionsOf(suffix);
  const code = (file: string) =>
    readFileSync(resolve(DIR, file), 'utf8').replace(/^\s*--.*$/gm, '');
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort(); // prettier-ignore
  const made = [
    ...code(files.find((f) => f.endsWith(suffix))!).matchAll(
      /^\s*CREATE (?:OR REPLACE )?(?:CONSTRAINT )?TRIGGER (\w+)[^;]*? ON (?:public\.)?([\w.]+)/gm
    ),
  ].map((m) => ({ name: m[1], table: m[2].replace('.', '\\.') }));
  if (made.length === 0) throw new Error(`${suffix} leaves no trigger`);
  const touches = made.map(
    ({ name, table }) =>
      `(?:CREATE (?:OR REPLACE )?(?:CONSTRAINT )?|DROP |ALTER )TRIGGER (?:IF EXISTS )?${name}\\b[^;]*;` +
      `|ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(?:public\\.)?${table}\\s[^;]*\\bTRIGGER (?:${name}|ALL|USER)\\b[^;]*;`
  );
  const any = new RegExp(touches.join('|'), 'gi');
  let played = 0;
  for (const file of files) {
    if (file.slice(0, 14) <= version) continue;
    for (const [statement] of code(file).matchAll(any)) {
      db.play(statement);
      played += 1;
    }
  }
  return played;
}
