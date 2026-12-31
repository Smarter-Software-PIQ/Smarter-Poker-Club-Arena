/**
 * THE FIRST SCREEN DOWNLOADS NO PAGE'S SERVICE (2026-12-30).
 *
 * Every player waits for the entry chunk. Two imports had put whole services in
 * it for one function each: the roster cache took ClubRosterService for its row
 * converter, and IdentityDNA took the achievements catalog to record a login.
 * With them the initial load reached its 320kB limit on main, and from then on
 * unrelated pull requests failed for a kilobyte they had not added.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

/** Modules a file loads when it is loaded: static imports that are not type-only. */
const loadedWith = (source: string) =>
  [...source.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^;'"]*?from\s+)?['"]([^'"]+)['"]/gm)].map(
    (match) => match[1]
  );

describe('the first screen downloads no page service', () => {
  it('reads an import the way the bundler does', () => {
    expect(loadedWith("import { a } from './a';\nimport type { B } from './b';\n")).toEqual([
      './a',
    ]);
    expect(loadedWith("import {\n  a,\n} from './a';\nimport './c';\n")).toEqual(['./a', './c']);
    expect(loadedWith("  import('./lazy');\n")).toEqual([]);
  });

  it('the roster cache converts a row without loading the roster service', () => {
    expect(loadedWith(read('src/lib/rosterCache.ts')).filter((m) => /services\//.test(m))).toEqual(
      []
    );
    expect(loadedWith(read('src/lib/rosterRow.ts'))).toEqual(['../types/clubRoles']);
  });

  it('there is one row converter, and the service uses it', () => {
    const service = read('src/services/ClubRosterService.ts');
    expect(loadedWith(service)).toContain('../lib/rosterRow');
    expect(service).not.toMatch(/function (?:mapRosterRow|exactTwins|decimalText)\b/);
  });

  it('the identity owner loads the achievements code only to record a login', () => {
    const identity = read('src/core/IdentityDNA.ts');
    expect(loadedWith(identity).filter((m) => /Achievement/.test(m))).toEqual([]);
    expect(identity).toContain("import('../services/AchievementTriggerService')");
  });

  it('the entry list no longer excuses them', () => {
    const allowed = JSON.parse(read('scripts/ci/entry-chunk-baseline.json')).modules as string[];
    for (const gone of [
      'src/services/ClubRosterService.ts',
      'src/services/AchievementService.ts',
      'src/services/AchievementTriggerService.ts',
    ]) {
      expect(allowed).not.toContain(gone);
    }
  });

  it('says how much room is left before the limit is reached', () => {
    const script = read('scripts/ci/bundle-size.mjs');
    expect(script).toMatch(/INITIAL_GZ_LIMIT = 320;/);
    expect(script).toMatch(/INITIAL_GZ_WARNING_ROOM = \d+;/);
    expect(script).toContain('left <= INITIAL_GZ_WARNING_ROOM');
  });
});
