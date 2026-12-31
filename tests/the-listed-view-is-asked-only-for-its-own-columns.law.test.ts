import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE LISTED VIEW IS ASKED ONLY FOR ITS OWN COLUMNS (2026-12-30).
 *
 * The tournament result card asked `ca_listed_profiles` for `player_number`,
 * which only `profiles` has. PostgREST refuses the whole read for one unknown
 * column (42703), so the card came up with no player name and no portrait.
 * These are the profile columns the view does not carry.
 */
const SRC = resolve(__dirname, '../src');
const NOT_IN_THE_VIEW = ['player_number', 'full_name', 'first_name', 'last_name', 'email', 'phone'];

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

/** The text of the select that follows each read of the view. */
function listedSelects(source: string): string[] {
  return [
    ...source.matchAll(
      /\.from\(\s*'ca_listed_profiles'\s*\)\s*\.select\(\s*(`[^`]*`|'[^']*'|"[^"]*")/g
    ),
  ].map((m) => m[1]);
}

describe('ca_listed_profiles reads', () => {
  it('the check finds the read that broke the result card', () => {
    const broken = ".from('ca_listed_profiles')\n .select(`${NAMES}, player_number`)";
    expect(listedSelects(broken)).toHaveLength(1);
    expect(listedSelects(broken)[0]).toContain('player_number');
  });

  it('no read names a column the view does not have', () => {
    let reads = 0;
    const wrong: string[] = [];
    for (const file of files(SRC)) {
      for (const select of listedSelects(readFileSync(file, 'utf8'))) {
        reads += 1;
        for (const column of NOT_IN_THE_VIEW)
          if (new RegExp(`\\b${column}\\b`).test(select)) wrong.push(`${file}: ${column}`);
      }
    }
    expect(reads).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
  });
});
