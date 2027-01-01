/**
 * Mounts scene.tsx for the small case files beside sceneCases.ts: offline, on
 * its own origin, with the table's real stylesheets and settled layout.
 */
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';
import { buildSeatScene } from './buildScene.mjs';
import type { SeatScene } from './scene';
import { settle } from './sceneCases';

/** A real phone's table: laid out 600px wide and scaled by the browser
 * (PHONE_TABLE_LAYOUT_WIDTH_PX). This is the shortest one, an iPhone SE with
 * its browser bars showing. */
export const PHONE = { width: 600, height: 885 };

const ORIGIN = 'http://seat-scene.fixture';

/** Returns the page's uncaught errors, filled in as they happen. */
export async function mountLightScene(
  page: Page,
  scene: Partial<SeatScene>,
  viewport: { width: number; height: number }
): Promise<string[]> {
  const bundle = await buildSeatScene(resolve(process.cwd()));
  await page.setViewportSize(viewport);
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    if (url !== `${ORIGIN}/`) return route.abort();
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>${bundle.css}</style><div id="root"></div>`,
    });
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((s) => Object.assign(window, { __SEAT_SCENE: s }), scene);
  await page.addScriptTag({ content: bundle.js });
  await page.locator('.seat').first().waitFor();
  await settle(page, 8000, errors);
  return errors;
}
