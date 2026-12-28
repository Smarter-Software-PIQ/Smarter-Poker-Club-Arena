import './setupProcess';
import { afterAll } from 'vitest';
import { quietAfterTheLastTest } from './helpers/quietAfterTheLastTest';

quietAfterTheLastTest();

/** tests/environment/noPage.ts throws at a read of a page global; this fails the file if the throw was caught. */
afterAll(() => {
  const touched = (globalThis as Record<symbol, unknown>)[
    Symbol.for('club-arena.no-page-touched')
  ] as string[];
  if (touched.length) throw new Error(touched[0]);
});
