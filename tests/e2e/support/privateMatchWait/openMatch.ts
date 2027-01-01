/** Opens the built scene (buildScene.mjs) on a page with one private match in memory. */
import { expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import type { MatchWorld } from './supabaseStub';

const ROOT = process.cwd();
const ORIGIN = 'http://private-match.fixture';
const TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
};

export async function openPrivateMatch(
  page: Page,
  scene: { js: string; css: string },
  match: Partial<MatchWorld> = {},
  query = ''
) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    // WebKit sends the page's own blob: pictures through here too. Aborting them kept the
    // table's loading cover up for its whole twelve seconds.
    if (url.protocol === 'blob:') return route.continue();
    if (url.pathname.endsWith('/health')) return route.fulfill({ json: { privateGameHolds: 1 } });
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/scene.css"><div id="root"></div>',
      });
    if (url.pathname === '/scene.css')
      return route.fulfill({ contentType: 'text/css', body: scene.css });
    const file = url.pathname.startsWith('/__repo/')
      ? resolve(ROOT, url.pathname.slice('/__repo/'.length))
      : resolve(ROOT, 'public', url.pathname.slice(1));
    return existsSync(file) && TYPES[extname(file)]
      ? route.fulfill({ body: readFileSync(file), contentType: TYPES[extname(file)] })
      : route.abort();
  });
  await page.addInitScript(
    ([hero, over]) => {
      localStorage.setItem('ca-first-visit', '1');
      window.__match = {
        seats: [hero],
        status: 'REGISTERING',
        creator: hero,
        closedByCreator: false,
        dueInMs: 95 * 60_000,
        refuse: null,
        calls: [],
        ...over,
      };
    },
    ['a0000000-0000-4000-8000-000000000002', match] as const
  );
  await page.goto(`${ORIGIN}/${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  await page.addScriptTag({ content: scene.js });
  // The table's own loading cover stands over everything until its art is in.
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 30_000 });
}
