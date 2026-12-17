/**
 * LOBBY FIXTURES SHIP THEIR ART AS FILES (2026-12-17).
 *
 * The compact lobby rows and game lobby card fixtures bundled every tournament
 * picture (274 WebP files, about 9.6 MB) into the page script as data URLs,
 * and rebuilt that 12.8 to 13.9 MB script for every test, injecting it up to
 * four times per case. On busy Linux runners WebKit spent most of the 30 s
 * test budget parsing it, so "tournament titles share one size ..." timed out
 * in CSS Beat general shard 9 on pull requests that never touched it.
 *
 * The root fix: tests/e2e/support/fixtureBundle.ts builds each fixture once
 * per worker, emits the pictures as files served by a Playwright route, and
 * keeps each script under a fixed budget. This law holds that shape.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FIXTURE_ARTWORK_ORIGIN,
  FIXTURE_SCRIPT_BUDGET_BYTES,
  gameLobbyCardBundle,
  lobbyRowsBundle,
} from './e2e/support/fixtureBundle';

const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('lobby fixtures ship their art as files', () => {
  it.each([
    ['compact lobby rows', lobbyRowsBundle],
    ['game lobby card', gameLobbyCardBundle],
  ])(
    'the %s script stays under budget and inlines no picture',
    async (_name, make) => {
      const bundle = await make();
      expect(Buffer.byteLength(bundle.script)).toBeLessThan(FIXTURE_SCRIPT_BUDGET_BYTES);
      // App code may name a data: scheme; an inlined picture is base64.
      expect(bundle.script).not.toMatch(/data:image\/[a-z+.-]+;base64,/);
      expect(bundle.assets.size).toBeGreaterThan(0);
      expect(bundle.script).toContain(FIXTURE_ARTWORK_ORIGIN);
      // Built once per worker: the second call is the same object.
      expect(await make()).toBe(bundle);
    },
    60_000
  );

  it.each([
    'tests/e2e/support/compactLobbyRowsCases.ts',
    'tests/e2e/support/gameLobbyCardCases.ts',
  ])('%s builds through fixtureBundle and serves its art', (path) => {
    const source = read(path);
    expect(source).toContain("from './fixtureBundle'");
    expect(source).toContain('serveFixtureArtwork(page,');
    expect(source).not.toMatch(/from 'esbuild'/);
    expect(source).not.toContain('dataurl');
  });

  it('fixtureBundle emits pictures as files, never data URLs', () => {
    const source = read('tests/e2e/support/fixtureBundle.ts');
    expect(source).not.toContain("'dataurl'");
    expect(source).toMatch(/'\.webp':\s*'file'/);
  });
});
