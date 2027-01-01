/**
 * LAW: A CLUB'S MESSAGE AND SETTINGS ARE READ THROUGH THEIR OWN DOOR
 * (2027-01-01)
 *
 * `clubs` answers anybody about any club: the join page, club search and an
 * invitation need its name, picture and description. A read of `clubs` that also
 * names `lobby_message` or `settings` tells a stranger what the club writes to
 * its own members, and it keeps the database from ever closing those columns,
 * because a closed column fails the whole read on every phone that names it.
 *
 * So the app asks fn_club_private_details (20270101063252), through
 * src/services/clubPrivateDetails.ts, and no read or write-back of `clubs` in
 * src/ names them.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(__dirname, '../src');
const PRIVATE = /\b(lobby_message|lobby_message_updated_at|message_revision|settings)\b/;

/** What every select of `clubs`, direct or embedded in another read, names. */
function clubReads(source: string): string[] {
  const names = new Map(
    [...source.matchAll(/const (\w+)\s*(?::\s*string\s*)?=\s*(['"`])([^'"`]*)\2/g)].map((m) => [
      m[1],
      m[3],
    ])
  );
  const direct = source
    .split(/\.from\(\s*['"`]clubs['"`]\s*\)/)
    .slice(1)
    .flatMap((rest) => {
      const statement = rest.split(/;|\.from\(/)[0];
      return [...statement.matchAll(/\.select\(\s*(?:(['"`])([\s\S]*?)\1|(\w+))/g)].map(
        (m) => m[2] ?? names.get(m[3]) ?? ''
      );
    });
  const embedded = [...source.matchAll(/\bclubs(?:![\w]+)*\s*\(([^()]*)\)/g)].map((m) => m[1]);
  return [...direct, ...embedded];
}

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, source: readFileSync(join(SRC, file), 'utf8') }));

describe('a club’s message and settings', () => {
  it('are named by no read of clubs in the app', () => {
    const offenders = files.flatMap(({ file, source }) =>
      source.includes('clubs')
        ? clubReads(source)
            .filter((columns) => PRIVATE.test(columns) || columns.trim() === '*')
            .map((columns) => `${file}: ${columns.slice(0, 80)}`)
        : []
    );
    expect(offenders).toEqual([]);
  });

  it('come from the one door that asks who is calling', () => {
    const callers = files
      .filter(({ source }) => source.includes("rpc('fn_club_private_details'"))
      .map(({ file }) => file);
    expect(callers).toEqual(['services/clubPrivateDetails.ts']);
  });

  it('would be caught in every shape a read takes', () => {
    for (const source of [
      `supabase.from('clubs').select('id, settings').eq('id', x)`,
      `supabase\n.from("clubs")\n.update({ a })\n.eq('id', x)\n.select(\n'id, lobby_message')`,
      `const fields = 'id, settings';\nsupabase.from('clubs').select(fields)`,
      "supabase.from('tables').select(`id, club:clubs!fk_tables_club_id(id, settings), name`)",
    ])
      expect(
        clubReads(source).some((columns) => PRIVATE.test(columns)),
        source
      ).toBe(true);
    expect(
      clubReads(`supabase.from('clubs').select('id'); supabase.from('tables').select('settings')`)
    ).toEqual(['id']);
  });
});
