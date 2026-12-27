/**
 * The environment of a client test with a browser page: happy-dom, whose closed
 * page can still be read.
 *
 * vitest deletes `window` when a file is finished, and a socket that was still
 * asking for its token then came back to "window is not defined": the whole run
 * failed with 8,151 tests passed (2026-12-27). A real browser never does that to
 * running code. The page is closed exactly as before, its timers and fetches
 * with it; only the names stay until the process that held them ends.
 * The other half is tests/helpers/quietAfterTheLastTest.ts.
 */
import { builtinEnvironments, type Environment } from 'vitest/runtime';

const happyDom = builtinEnvironments['happy-dom'];

export default {
  name: 'page',
  viteEnvironment: 'client',
  async setup(global, options) {
    const page = await happyDom.setup(global, options);
    return {
      async teardown(closing) {
        const open = Object.entries(Object.getOwnPropertyDescriptors(closing));
        await page.teardown(closing);
        for (const [key, value] of open)
          if (!(key in closing)) Object.defineProperty(closing, key, value);
      },
    };
  },
} satisfies Environment;
