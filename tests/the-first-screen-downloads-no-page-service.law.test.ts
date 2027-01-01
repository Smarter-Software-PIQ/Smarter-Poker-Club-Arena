/**
 * THE FIRST SCREEN DOWNLOADS NO PAGE'S SERVICE (2026-12-30).
 *
 * Every player waits for the entry chunk. Two imports had put whole services in
 * it for one function each: the roster cache took ClubRosterService for its row
 * converter, and IdentityDNA took the achievements catalog to record a login.
 * With them the initial load reached its 320kB limit on main, and from then on
 * unrelated pull requests failed for a kilobyte they had not added.
 *
 * 2026-12-31: the union pages' service, the training service, the club operations tools and the
 * confirm and sign-up windows left it too, 24 kB in all. How the two windows behave before they
 * arrive is tests/a-question-waits-for-its-window.law.test.tsx.
 */
import { readFileSync, readdirSync } from 'node:fs';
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

  it('code on every page asks for a service when it needs it', () => {
    for (const [file, late] of [
      ['src/stores/useUnionStore.ts', 'services/UnionService'],
      ['src/components/navigation/ArenaSectionRail.tsx', 'services/UnionService'],
      ['src/stores/useArenaStore.ts', 'services/ArenaTrainingController'],
      ['src/components/navigation/ClubOperationsRail.tsx', 'config/clubOperationsNavigation'],
      ['src/components/common/confirmDialog.tsx', './ConfirmModal'],
      ['src/App.tsx', './components/tournament/signUpDialog'],
    ])
      expect(
        loadedWith(read(file)).filter((m) => m.endsWith(late)),
        file
      ).toEqual([]);
    expect(loadedWith(read('src/config/clubOperationRoutes.ts'))).toEqual([]);
    expect(loadedWith(read('src/config/arenaTrainingLevels.ts'))).toEqual([]);
  });

  it('the entry list no longer excuses them', () => {
    // The gate reads the base and every fragment, so a fragment can excuse one as well.
    const allowed = [
      'entry-chunk-baseline.json',
      ...readdirSync(join(__dirname, '../scripts/ci/entry-chunk.d'))
        .filter((name) => name.endsWith('.json'))
        .map((name) => `entry-chunk.d/${name}`),
    ].flatMap((file) => JSON.parse(read(`scripts/ci/${file}`)).modules as string[]);
    for (const gone of [
      'src/components/common/ConfirmModal.tsx',
      'src/components/console/SpadeConsole.tsx',
      'src/components/tournament/signUpDialog.tsx',
      'src/config/clubOperationsNavigation.ts',
      'src/services/ArenaTrainingController.ts',
      'src/services/UnionApiService.ts',
      'src/services/UnionService.ts',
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
