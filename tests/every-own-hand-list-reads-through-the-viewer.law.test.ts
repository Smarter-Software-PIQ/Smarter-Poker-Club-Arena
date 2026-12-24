/**
 * LAW: EVERY LIST OF A PLAYER'S OWN HANDS IS READ THROUGH THE VIEWER (2026-12-24).
 *
 * fn_ca_hand_for_viewer replaces the other seats' account ids at an anonymous
 * table. ca_own_hand_history_by_club was changed to use it on 2026-12-08; its
 * sibling with a game mode was missed for 16 days. So the rule is on the whole
 * family, a new sibling included, not on the names known today.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(__dirname, '../supabase/migrations');
const DEFINITION =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?(ca_own_hand_history\w*)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi;

/** The last body each function was given, by migration order. */
function installedBodies(files: Array<{ name: string; sql: string }>) {
  const bodies = new Map<string, { file: string; body: string }>();
  for (const { name, sql } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const match of sql.matchAll(DEFINITION)) {
      bodies.set(match[1].toLowerCase(), { file: name, body: match[3].replace(/--.*$/gm, '') });
    }
  }
  return bodies;
}

const readsHands = (body: string) => /\bhand_history\b/.test(body);
const throughViewer = (body: string) =>
  /\bfn_ca_hand_for_viewer\s*\(/.test(body) || /\bhand_history_for_viewer\b/.test(body);

describe('a list of own hands never returns a stored row', () => {
  const bodies = installedBodies(
    readdirSync(DIR)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => ({ name, sql: readFileSync(join(DIR, name), 'utf8') }))
      .filter(({ sql }) => sql.includes('ca_own_hand_history'))
  );

  it('finds the two lists the browser calls', () => {
    expect([...bodies.keys()]).toEqual(
      expect.arrayContaining([
        'ca_own_hand_history_by_club',
        'ca_own_hand_history_separated_by_club',
      ])
    );
  });

  it('each one reads through the viewer', () => {
    const raw = [...bodies]
      .filter(([, { body }]) => readsHands(body) && !throughViewer(body))
      .map(([name, { file }]) => `${name} (${file})`);
    expect(raw).toEqual([]);
  });

  it('a comment that names the viewer does not count', () => {
    const [entry] = installedBodies([
      {
        name: '1.sql',
        sql: `CREATE FUNCTION public.ca_own_hand_history_new() RETURNS jsonb AS $f$
          -- fn_ca_hand_for_viewer(h)
          SELECT to_jsonb(h) FROM public.hand_history h $f$;`,
      },
    ]).values();
    expect(readsHands(entry.body) && !throughViewer(entry.body)).toBe(true);
  });
});
