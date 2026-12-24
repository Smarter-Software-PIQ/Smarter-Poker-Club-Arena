/**
 * A SETTLEMENT NEVER BLOCKS THE HAND SAVES (2026-12-24)
 *
 * Every hand save takes KEY SHARE on its club row. FOR UPDATE on that row
 * blocks it; FOR NO KEY UPDATE does not. A settlement rehearsal that locked two
 * clubs FOR UPDATE held up every hand save for 21 seconds and deadlocked two.
 * Migrations from 20261224041211 on may not run it at install time.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');

/** The DO blocks of a migration: what runs while it installs, not function bodies. */
function installBlocks(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, '');
  return [...code.matchAll(/\bDO\s+(\$[a-z0-9_]*\$)([\s\S]*?)\1/gi)].map((m) => m[2]);
}

const locksAClub = (sql: string) =>
  installBlocks(sql).some((block) =>
    block.split(';').some((q) => /\bFROM\s+(?:public\.)?clubs\b[\s\S]*\bFOR\s+UPDATE\b/i.test(q))
  );

describe('a settlement never blocks the hand saves', () => {
  it('no migration locks a club row FOR UPDATE while it installs', () => {
    const offenders = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f >= '20261224041211')
      .filter((f) => locksAClub(readFileSync(join(DIR, f), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('catches the lock and allows the one that does not block', () => {
    const block = (lock: string) =>
      `DO $x$ BEGIN PERFORM 1 FROM public.clubs WHERE id = v ${lock}; END $x$;`;
    expect(locksAClub(block('FOR UPDATE'))).toBe(true);
    expect(locksAClub(block('FOR NO KEY UPDATE'))).toBe(false);
  });
});
