/**
 * A DROPPED NAME LEAVES THE SCHEMA CONTRACT (2026-12-25).
 *
 * The phantom gates read scripts/ci/supabase-schema-manifest.json and
 * supabase-columns-manifest.json. A migration that drops a function or a column
 * those files still name leaves the gates blessing a call production refuses.
 * Only the nightly Schema Integrity Audit saw it: is_vip, fn_purchase_vip_card
 * and two columns, dropped on December 23, kept it red on every run until
 * December 25, and a red that never clears hides the next one (#13720 did).
 *
 * The pull request that drops the name now fails instead. Remove the name from
 * the base file, or retire a function in a fragment ("removedFunctions").
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = resolve(__dirname, '..');
const CI = join(ROOT, 'scripts/ci');
const FROM = '20261223';
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

type Migration = { file: string; sql: string };

/** Names dropped by these migrations and not created again at or after the drop. */
export function droppedNames(migrations: Migration[]) {
  const functions = new Map<string, string>();
  const columns = new Map<string, string>();
  for (const { file, sql } of migrations) {
    const text = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, name] of text.matchAll(
      /\bDROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?public\.(\w+)/gi
    )) {
      functions.set(name.toLowerCase(), file);
    }
    for (const [, name] of text.matchAll(
      /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?(\w+)\s*\(/gi
    )) {
      functions.delete(name.toLowerCase());
    }
    for (const [, table, body] of text.matchAll(
      /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?public\.(\w+)([^;]*);/gi
    )) {
      for (const [, column] of body.matchAll(/\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?(\w+)/gi)) {
        columns.set(`${table}.${column}`.toLowerCase(), file);
      }
      for (const [, column] of body.matchAll(
        /\bADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)/gi
      )) {
        columns.delete(`${table}.${column}`.toLowerCase());
      }
    }
  }
  return { functions, columns };
}

const migrations = () =>
  readdirSync(join(ROOT, 'supabase/migrations'))
    .filter((file) => file.endsWith('.sql') && file >= FROM)
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(ROOT, 'supabase/migrations', file), 'utf8') }));

describe('a dropped name leaves the schema contract', () => {
  it('holds for every function and column dropped since December 23', () => {
    const base = new Set<string>(json(join(CI, 'supabase-schema-manifest.json')).functions);
    const columns: Record<string, string[]> = json(
      join(CI, 'supabase-columns-manifest.json')
    ).columns;
    const retired = new Set<string>(
      readdirSync(join(CI, 'schema-manifest.d'))
        .filter((file) => file.endsWith('.json'))
        .flatMap((file) => json(join(CI, 'schema-manifest.d', file)).removedFunctions ?? [])
    );
    const dropped = droppedNames(migrations());
    expect(dropped.functions.size).toBeGreaterThan(0);
    expect(dropped.columns.size).toBeGreaterThan(0);
    const blessed = [
      ...[...dropped.functions].filter(([name]) => base.has(name) && !retired.has(name)),
      ...[...dropped.columns].filter(([key]) => {
        const [table, column] = key.split('.');
        return columns[table]?.includes(column);
      }),
    ].map(([name, file]) => `${name} (dropped by ${file})`);
    expect(blessed, 'remove these names from the base manifest, or tombstone the function').toEqual(
      []
    );
  });

  it('sees a drop, and not one that is created again or only mentioned', () => {
    const { functions, columns } = droppedNames([
      {
        file: 'a.sql',
        sql: `-- DROP FUNCTION public.mentioned();
          DROP FUNCTION IF EXISTS public.gone(uuid); DROP FUNCTION public.changed(uuid);
          CREATE FUNCTION public.changed(a uuid, b int) RETURNS int LANGUAGE sql AS 'SELECT 1';
          ALTER TABLE public.t ADD COLUMN kept int, DROP COLUMN old, DROP COLUMN IF EXISTS back;`,
      },
      { file: 'b.sql', sql: 'ALTER TABLE public.t ADD COLUMN back int;' },
    ]);
    expect([...functions.keys()]).toEqual(['gone']);
    expect([...columns.keys()]).toEqual(['t.old']);
  });

  it('names no function that only exists in the private schema', () => {
    // fn_leaderboard_tournament_hands lives in smarter_private and was listed beside its public
    // neighbour on December 31, so the contract blessed a browser call production would refuse.
    const isPublic = new Set<string>();
    const isPrivate = new Set<string>();
    for (const { sql } of migrationCorpus())
      for (const [, schema, name] of sql.matchAll(
        /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?(\w+)"?\.)?"?(\w+)"?\s*\(/gi
      ))
        (schema?.toLowerCase() === 'smarter_private' ? isPrivate : isPublic).add(name);
    const named: string[] = json(join(CI, 'supabase-schema-manifest.json')).functions;
    expect(isPrivate.has('fn_leaderboard_tournament_hands')).toBe(true);
    expect(named.filter((name) => isPrivate.has(name) && !isPublic.has(name))).toEqual([]);
  });
});
