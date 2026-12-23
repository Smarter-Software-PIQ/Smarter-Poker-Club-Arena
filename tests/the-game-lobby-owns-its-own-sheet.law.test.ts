/**
 * THE GAME LOBBY OWNS ITS OWN SHEET (Dan 2026-12-23).
 *
 * "the lightning games lobby has regressed and broken, you can't see who is at
 * what table, and how many chips they have".
 *
 * The lobby wore the tournament popup's tlm-* classes and overrode them from
 * its own file at EQUAL specificity. That works only while the browser loads
 * the lobby's file second. #13476 split both popups into their own chunks, and
 * for a stylesheet two chunks share Vite lists it AFTER the chunk's own, so the
 * tournament rules won: no scrolling, every table squashed to one row of seats.
 *
 * Source order inside one file is a promise. Load order between two is not. So
 * a table popup that loads on demand never styles itself by overriding a sheet
 * another on-demand popup also loads. The painted result is measured by
 * tests/e2e/support/mustMoveLobbyRosterCases.ts in both load orders.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { sliceCssRule } from './helpers/sourceWindow';

const root = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const LOBBY = 'src/components/table/MustMoveLobbyModal';
const TOURNAMENT = 'src/components/table/TournamentLobbyModal';

/** The stylesheets one module imports for their side effect, as repo paths. */
const sheetsOf = (rel: string, source = read(rel)): string[] =>
  [...source.matchAll(/^\s*import\s+['"](\.[^'"]+\.css)['"]/gm)].map((m) =>
    join(dirname(rel), m[1])
  );

const sources = (readdirSync(join(root, 'src'), { recursive: true }) as string[])
  .map((file) => join('src', file))
  .filter((file) => /\.(?:tsx?|css)$/.test(file));

describe('the game lobby and the tournament lobby share no styling', () => {
  it('the game lobby imports its own sheet and no other', () => {
    expect(sheetsOf(`${LOBBY}.tsx`)).toEqual([`${LOBBY}.css`]);
  });

  it('each lobby sheet is imported by its own component alone', () => {
    for (const owner of [LOBBY, TOURNAMENT]) {
      const importers = sources.filter(
        (file) => /\.tsx?$/.test(file) && read(file).includes(`${basename(owner)}.css'`)
      );
      expect(importers, owner).toEqual([`${owner}.tsx`]);
    }
  });

  it('neither wears or styles the class names of the other', () => {
    expect(read(`${LOBBY}.tsx`)).not.toMatch(/\btlm-/);
    expect(noComments(read(`${LOBBY}.css`))).not.toMatch(/\.tlm-/);
    expect(noComments(read(`${TOURNAMENT}.css`))).not.toMatch(/\.mml-/);
    const strays = sources.filter(
      (file) =>
        file.endsWith('.css') &&
        file !== `${LOBBY}.css` &&
        /\.mml-[a-z]/.test(noComments(read(file)))
    );
    expect(strays).toEqual([]);
  });
});

describe('the lobby scrolls and never squeezes a table', () => {
  const css = noComments(read(`${LOBBY}.css`));

  it('the body is the one scroller', () => {
    const body = sliceCssRule(css, '.mml-body');
    expect(body).toMatch(/overflow-y:\s*auto/);
    expect(body).toMatch(/flex:\s*1 1 auto/);
    expect(body).toMatch(/min-height:\s*0/);
    expect(css.match(/\.mml-body[^{}]*\{[^}]*overflow(?:-y)?:\s*hidden/g)).toBeNull();
  });

  it('a section and a table keep their full height', () => {
    expect(css).toMatch(/\.mml-body > \*,\s*\.mml-table \{\s*flex: 0 0 auto;\s*\}/);
  });

  it('the sheet carries the whole geometry the panel needs', () => {
    expect(sliceCssRule(css, '.mml-overlay')).toMatch(/position:\s*fixed;\s*inset:\s*0/);
    const panel = sliceCssRule(css, '.mml-panel');
    expect(panel).toMatch(/flex-direction:\s*column/);
    expect(panel).toMatch(/height:\s*100%/);
    expect(css).toMatch(/height:\s*75vh;\s*height:\s*75dvh/);
  });
});

describe('no on-demand table popup overrides a sheet another one loads', () => {
  const page = read('src/pages/TablePage.tsx');
  const popups = [
    ...page.matchAll(/lazyWithRetry\(\s*\(\)\s*=>\s*import\('\.\.\/(components\/[^']+)'\)/g),
  ].map((m) => `src/${m[1]}.tsx`);

  it('reads the real list of on-demand popups', () => {
    expect(popups.length).toBeGreaterThan(10);
    expect(popups).toContain(`${LOBBY}.tsx`);
    expect(popups).toContain(`${TOURNAMENT}.tsx`);
  });

  it('a popup with its own sheet borrows none from another popup', () => {
    const loaders = new Map<string, string[]>();
    for (const popup of popups)
      for (const sheet of sheetsOf(popup))
        loaders.set(sheet, [...(loaders.get(sheet) ?? []), popup]);
    const borrowed = popups.flatMap((popup) => {
      const sheets = sheetsOf(popup);
      if (sheets.length < 2) return [];
      return sheets
        .filter((sheet) => (loaders.get(sheet) ?? []).length > 1)
        .map((sheet) => `${basename(popup)} borrows ${basename(sheet)}`);
    });
    expect(borrowed).toEqual([]);
  });
});
