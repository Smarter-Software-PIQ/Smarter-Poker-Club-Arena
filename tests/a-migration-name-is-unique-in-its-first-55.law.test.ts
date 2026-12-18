/**
 * LAW: NO TWO MIGRATIONS SHARE THEIR NAME'S FIRST 55 CHARACTERS (2026-12-17).
 *
 * The applier answers ALREADY-APPLIED for a file when schema_migrations holds
 * its version, its name, or its name cut to 55 characters (Supabase stamped
 * some older rows by name). Two files whose names agree in their first 55
 * characters are therefore one file to it.
 *
 * #13561 merged 20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais:
 * its generated name was cut to the same 55 characters as 20261214041555's,
 * which registers a different option. The applier matched the old row, sent
 * nothing, and holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer was never
 * registered. The Backup release check compares by version, so it refused every
 * build that carried the file and the 10:00 PM CST cutover had nothing to ship.
 *
 * scripts/new-migration.mjs now ends a colliding name in its version's time of
 * day; this law refuses a collision however the file was made.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
// The first version the applier's older-first rule trusts (install-older-merged-first.mjs ORDER_FLOOR).
const FLOOR = '20261110000000';
// Merged before this law. 20261118030451 is the recorded one and redefines the
// same function as 20261118025205; neither is sent again.
const GRANDFATHERED = new Set(['madness_plo5_vpip_floor_is_forty']);

describe('a migration name is unique in its first 55 characters', () => {
  it('no two migrations since the floor share a 55-character name', () => {
    const owners = new Map<string, string[]>();
    for (const file of readdirSync(DIR)) {
      const m = /^(\d{14})_([a-z0-9_]+)\.sql$/.exec(file);
      if (!m || m[1] < FLOOR) continue;
      const key = m[2].slice(0, 55);
      owners.set(key, [...(owners.get(key) ?? []), file]);
    }
    const collisions = [...owners.entries()].filter(
      ([key, files]) => files.length > 1 && !GRANDFATHERED.has(key)
    );
    expect(
      collisions,
      'Two migrations agree in the first 55 characters of their names, so the applier\n' +
        'will answer ALREADY-APPLIED for the second and never run it. Rename the newer\n' +
        'file (and the name it passes to any register call); scripts/new-migration.mjs\n' +
        'does this for you.'
    ).toEqual([]);
  });

  it('the version reserver makes a colliding name unique where the applier compares', () => {
    const src = readFileSync(join(ROOT, 'scripts/new-migration.mjs'), 'utf8');
    expect(src).toContain('const NAME_PREFIX = 55;');
    expect(src).toContain('takenNames.has(slug.slice(0, NAME_PREFIX))');
    expect(src).toMatch(/`\$\{version\}_\$\{name\}\.sql`/);
    expect(src).not.toMatch(/`\$\{version\}_\$\{slug\}\.sql`/);
  });

  it('the renamed register file names itself in its register call', () => {
    const file = '20261217162721_horse_option_register_every_answer_opener_facing_reraise';
    const sql = readFileSync(join(DIR, `${file}.sql`), 'utf8');
    expect(sql).toContain(
      `fn_ca_horse_option_register('holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer', 'plain', false, 'shadow', '${file}')`
    );
  });
});
