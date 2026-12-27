import './setupProcess';
import { afterAll } from 'vitest';
import { registerDiscoverSeo, registerHelpFaq } from '../src/lib/seo';
import { PUBLIC_PAGE_META } from '../src/seo/publicPageMeta';
import { FAQ_ITEMS } from '../src/pages/helpContent';

registerDiscoverSeo(PUBLIC_PAGE_META);
registerHelpFaq(FAQ_ITEMS);

/** tests/environment/noPage.ts throws at a read of a page global; this fails the file if the throw was caught. */
afterAll(() => {
  const touched = (globalThis as Record<symbol, unknown>)[
    Symbol.for('club-arena.no-page-touched')
  ] as string[];
  if (touched.length) throw new Error(touched[0]);
});
