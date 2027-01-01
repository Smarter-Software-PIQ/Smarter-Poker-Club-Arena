import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clubNameProblem, isGeneratedClubName } from '../src/utils/clubName';

/**
 * A CLUB IS NAMED BY ITS OWNER (owner order, January 1, 2027). Create A Club
 * wrote "Poker Club" and eight characters of a request id when the name was
 * blank, and players met it in search.
 */
const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

const GENERATED = ['Poker Club 344050e9', ' poker club 41AABFEC ', 'POKER  CLUB 00000000'];
const CHOSEN = [
  'Friday Night Aces',
  'Poker Club',
  'Poker Club Austin',
  'Poker Club 344050e',
  'Poker Club 344050e99',
  'My Poker Club 344050e9',
  'Rainout Rescue Poker Club',
  'Crest Cert Template ba0126df',
  'Cert RH 65929844',
];

describe('a club is named by its owner', () => {
  it('tells a generated name from a chosen one', () => {
    for (const name of GENERATED) expect(isGeneratedClubName(name), name).toBe(true);
    for (const name of CHOSEN) {
      expect(isGeneratedClubName(name), name).toBe(false);
      expect(clubNameProblem(name), name).toBeNull();
    }
    for (const name of ['', '   ', 'AB', 'x'.repeat(31), null, undefined])
      expect(clubNameProblem(name), String(name)).toBeTruthy();
  });

  it('holds the same pattern in the app and on the server', () => {
    const app = read('src/utils/clubName.ts').match(/GENERATED_CLUB_NAME = \/(.+)\/i;/)![1];
    const sql = read(
      'supabase/migrations/20270101163402_a_club_is_given_a_real_name_by_its_owner.sql'
    ).match(/~\* '([^']+)'/)![1];
    expect(sql).toBe(app);
  });

  it('never builds a club name in the app', () => {
    const found = spawnSync('git', ['grep', '-nE', 'Poker Club (\\$\\{|[\'"] *[+])', '--', 'src'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    // git grep: 0 found, 1 found nothing, anything else could not look.
    expect(found.status, found.stdout + found.stderr).toBe(1);
  });
});
