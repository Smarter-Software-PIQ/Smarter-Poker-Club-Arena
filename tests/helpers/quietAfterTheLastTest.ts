import { afterAll } from 'vitest';

/**
 * A file stops printing after its last test (2026-12-27).
 *
 * vitest carries every console line to the main process and closes that road
 * when the file ends. A line printed while it closes, by a fetch or a timer the
 * file left running, fails the whole run ("Closing rpc while onUserConsoleLog
 * was pending", 7,476 tests passed). Nobody can read which test such a line
 * belongs to. Errors do not travel this way: a late one still fails the run.
 *
 * Called from the setup files, so this hook runs after every hook of the file.
 */
export function quietAfterTheLastTest() {
  afterAll(() => {
    for (const print of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const)
      console[print] = () => {};
  });
}
