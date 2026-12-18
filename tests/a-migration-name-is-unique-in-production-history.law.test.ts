/**
 * A MIGRATION'S NAME IS ITS OWN (2026-12-18).
 *
 * The database's applier claim trigger
 * (smarter_private.fn_ca_migration_applier_claim_admit) refuses any install
 * whose name, or its first 55 characters, is already recorded in
 * supabase_migrations.schema_migrations, whatever the version. #13635 taught
 * the CI scripts that a same-name row under ANOTHER committed file's version
 * is not this file's install, but the trigger still refused:
 * 20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais
 * shared its 60-character name with 20261214041555, so at 22:12 Chicago on
 * Dec 17 it was REFUSED with migration_already_applied, and older-first held
 * every newer file behind it (Home Games 20261218015901 and 020023 among
 * them). The file was renamed to a name no other file carries.
 *
 * From CUTOFF on, every committed migration's name must differ from every
 * other committed migration's name in its first 55 characters, so the
 * trigger can never take one file's row for another's. Older pairs are the
 * recorded apply-time stamps and superseded twins the scripts already handle.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'fs';
import { resolve } from 'path';

const CUTOFF = '20261217162721';
const DIR = resolve(__dirname, '..', 'supabase/migrations');
const files = readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f));
const key = (f: string) =>
  f
    .replace(/^\d{14}_/, '')
    .replace(/\.sql$/, '')
    .slice(0, 55);

export function collisions(names: string[], cutoff = CUTOFF): string[] {
  const byKey = new Map<string, string[]>();
  for (const f of names) byKey.set(key(f), [...(byKey.get(key(f)) || []), f]);
  const out: string[] = [];
  for (const f of names) {
    if (f.slice(0, 14) < cutoff) continue;
    const others = (byKey.get(key(f)) || []).filter((o) => o !== f);
    if (others.length) out.push(`${f} shares its name with ${others.join(', ')}`);
  }
  return out;
}

describe('a migration name is unique in production history', () => {
  it('refuses the Dec 17 pair as it was merged', () => {
    expect(
      collisions([
        '20261214041555_horse_option_register_holdem_tournament_opener_facing_rerais.sql',
        '20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql',
      ])
    ).toHaveLength(1);
    expect(
      collisions([
        '20261214041555_horse_option_register_holdem_tournament_opener_facing_rerais.sql',
        '20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais_more.sql',
      ])
    ).toHaveLength(1);
  });

  it('holds for every committed migration from the cutoff on', () => {
    expect(collisions(files)).toEqual([]);
  });
});
