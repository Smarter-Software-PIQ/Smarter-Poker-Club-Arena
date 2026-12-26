/**
 * The environment of a client test that needs no browser page.
 *
 * Not "node with the page missing": code that asks `typeof window` would then
 * quietly take its other path and a test could pass while checking something
 * else. Here every global a page adds or replaces (pageGlobals.json, held to the
 * real page by tests/a-test-without-a-page-says-so.law.test.ts) throws when repository
 * code reads it, `typeof` included. The read is also kept, and
 * tests/setupNoPage.ts fails the file for it, so a try/catch cannot hide one.
 *
 * Packages and Node itself see what plain Node has.
 */
import type { Environment } from 'vitest/runtime';
import pageGlobals from './pageGlobals.json';

const TOUCHED = Symbol.for('club-arena.no-page-touched');

/** Where `getter` was read from; '' only for a file of a package or of Node. Anything unclear is ours. */
function repositoryCaller(getter: () => unknown): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 1;
  const at: { stack?: string } = {};
  Error.captureStackTrace(at, getter);
  Error.stackTraceLimit = limit;
  const caller = (at.stack ?? '').split('\n').at(-1)?.trim() ?? '';
  const elsewhere =
    /^at (?:[^()]* \()?(?:node:|(?:file:\/\/)?\/[^()]*\/node_modules\/)[^()]*:\d+:\d+\)?$/;
  return elsewhere.test(caller) ? '' : caller || 'an unknown caller';
}

export default {
  name: 'no-page',
  // As happy-dom: modules resolve exactly as they do for a test with a page.
  viteEnvironment: 'client',
  setup(global) {
    const touched: string[] = [];
    Object.defineProperty(global, TOUCHED, { value: touched, configurable: true });
    const before = new Map<string, PropertyDescriptor | undefined>();
    for (const key of pageGlobals) {
      const own = Object.getOwnPropertyDescriptor(global, key);
      if (own && !own.configurable) continue;
      before.set(key, own);
      const get = () => {
        const caller = repositoryCaller(get);
        if (caller) {
          const message =
            `This test runs without a browser page and read \`${key}\` (${caller}). ` +
            'Put "// @vitest-environment happy-dom" at the top of the test file to give it one.';
          touched.push(message);
          throw new Error(message);
        }
        return own?.get ? own.get.call(global) : own?.value;
      };
      Object.defineProperty(global, key, {
        configurable: true,
        enumerable: own?.enumerable ?? false,
        get,
        set(value: unknown) {
          Object.defineProperty(global, key, {
            value,
            configurable: true,
            writable: true,
            enumerable: true,
          });
        },
      });
    }
    return {
      teardown() {
        for (const [key, own] of before) {
          if (own) Object.defineProperty(global, key, own);
          else Reflect.deleteProperty(global, key);
        }
      },
    };
  },
} satisfies Environment;
