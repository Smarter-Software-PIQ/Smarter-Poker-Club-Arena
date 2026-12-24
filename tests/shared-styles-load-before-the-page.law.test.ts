/**
 * SHARED STYLES LOAD BEFORE THE STYLES WRITTEN ON TOP OF THEM (2026-12-23).
 *
 * The Game Lobby lost its seats because the production build listed a shared
 * stylesheet AFTER the chunk that was written over it. The same reversal sat
 * under fourteen other surfaces (the age gate at 600px instead of 420px, the
 * staff two-factor prompt's backdrop, the cashier's balance figures). No test
 * could see it: the dev server, jsdom and every fixture use import order.
 *
 * So this runs the bundler. One small app, two on-demand pages sharing a kit,
 * built with and without the rule in vite.config.ts.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build, type Plugin } from 'vite';
import { sharedCssFirst, sharedCssFirstPlugins } from '../scripts/vite-shared-css-first.mjs';
import { sliceCssRule } from './helpers/sourceWindow';

const root = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const app = mkdtempSync(join(tmpdir(), 'shared-css-first-'));
afterAll(() => rmSync(app, { recursive: true, force: true }));

const files: Record<string, string> = {
  'index.html': '<!doctype html><script type="module" src="/main.js"></script>',
  'main.js': `globalThis.open = { a: () => import('./PageA.js'), b: () => import('./PageB.js') };`,
  'PageA.js': `import './kit.css'; import './PageA.css'; export default 'a';`,
  'PageB.js': `import './kit.css'; import './PageB.css'; export default 'b';`,
  'kit.css': '.kit { overflow: hidden }',
  'PageA.css': '.page-a { overflow: auto }',
  'PageB.css': '.page-b { overflow: auto }',
};
mkdirSync(app, { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(app, name), text);

/** The stylesheets the browser is told to load for one page, in order. */
async function sheetsFor(page: string, plugins: Plugin[]) {
  const result = await build({
    root: app,
    configFile: false,
    logLevel: 'silent',
    plugins,
    build: { write: false, minify: false },
  });
  const { output } = Array.isArray(result) ? result[0] : (result as { output: never[] });
  const chunks = (
    output as { type: string; name?: string; fileName: string; code?: string }[]
  ).filter((o) => o.type === 'chunk');
  const entry = chunks.find((c) => c.code?.includes('__vite__mapDeps'))!;
  const deps = JSON.parse(entry.code!.match(/\[("[^"]+\.(?:js|css)",?)+\]/)![0]) as string[];
  const call = entry
    .code!.slice(entry.code!.indexOf(`./${page}-`))
    .match(/mapDeps\(\[([0-9,]+)\]\)/)!;
  return {
    sheets: call[1]
      .split(',')
      .map((i) => deps[Number(i)])
      .filter((file) => file.endsWith('.css'))
      .map((file) => file.replace(/^.*\/|-[\w-]{8}\.css$/g, '')),
    names: chunks.map((c) => c.fileName),
  };
}

describe('the build puts a shared stylesheet before the page written over it', () => {
  it('a real build lists the kit first on every page that shares it', async () => {
    expect((await sheetsFor('PageA', sharedCssFirstPlugins())).sheets).toEqual(['kit', 'PageA']);
    expect((await sheetsFor('PageB', sharedCssFirstPlugins())).sheets).toEqual(['kit', 'PageB']);
  }, 60_000);

  it('and the bundler alone still reverses it, which is why the rule exists', async () => {
    // If this turns red Vite has fixed its order: retire the plugin with it.
    expect((await sheetsFor('PageA', [])).sheets).toEqual(['PageA', 'kit']);
  }, 60_000);

  it('gives reordered chunks new addresses, so no published file changes under its name', async () => {
    const plain = (await sheetsFor('PageA', [])).names;
    const ordered = (await sheetsFor('PageA', sharedCssFirstPlugins())).names;
    expect(ordered.filter((name) => plain.includes(name))).toEqual([]);
  }, 60_000);

  it('moves only the page sheet and keeps the shared ones in their order', () => {
    expect(sharedCssFirst(['own', 'a', 'b'], ['own'])).toEqual(['a', 'b', 'own']);
    expect(sharedCssFirst(['a', 'own'], ['own'])).toEqual(['a', 'own']);
    expect(sharedCssFirst(['a', 'b'], [])).toEqual(['a', 'b']);
  });

  it('the production config runs it', () => {
    expect(read('vite.config.ts')).toMatch(/^\s*\.\.\.sharedCssFirstPlugins\(\),$/m);
  });
});

describe('the session summary wears one skin', () => {
  it('its own sheet does not repeat the approved card and hero surfaces', () => {
    const own = read('src/components/session/SessionSummaryHost.css').replace(
      /\/\*[\s\S]*?\*\//g,
      ''
    );
    expect(own).not.toMatch(/\.ssh-overlay \.ssh-card\s*\{/);
    expect(own).not.toMatch(/\.ssh-card \.ssh-hero\s*\{/);
    expect(
      sliceCssRule(read('src/styles/postPlayResults.css'), '.ssh-overlay .ssh-card .ssh-hero')
    ).toMatch(/session-chips\.webp/);
  });
});
