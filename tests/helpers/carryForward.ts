import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { carriedPast } from './laterBodies';
import type { PromoStory } from './promoStory';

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

/** What the file with this suffix replaces (its own @replaces-md5 lines) or creates. */
export function functionsOf(suffix: string): { version: string; functions: string[] } {
  const files = readdirSync(DIR).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`${suffix}: ${files.length} files`);
  const sql = readFileSync(resolve(DIR, files[0]), 'utf8');
  const names = [
    ...sql.matchAll(/^-- @replaces-md5: ((?:public|smarter_private)\.\w+)\(/gm),
    ...sql.matchAll(/^CREATE (?:OR REPLACE )?FUNCTION ((?:public|smarter_private)\.\w+)\s*\(/gm),
  ].map((m) => m[1]);
  if (names.length === 0) throw new Error(`${suffix} leaves no function`);
  return { version: files[0].slice(0, 14), functions: [...new Set(names)] };
}

/** Plays what later migrations make of them. Returns the names of those that changed. */
export function carryForward(
  db: PromoStory,
  suffix: string,
  only: (name: string) => boolean = () => true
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
    const text = carriedPast(version, name.split('.')[1], now);
    if (text === now) continue;
    if (count !== 1)
      throw new Error(`${name} has ${count} versions here; name the one that changed`);
    db.play(`set check_function_bodies = off; ${text};`);
    if (Number(db.play(`select count(*) from pg_proc where pronamespace = ${where};`)) !== 1)
      throw new Error(`a later migration gives ${name} other arguments; play both`);
    changed.push(name);
  }
  return changed;
}
