/**
 * ONE WAY TO READ A JOB LOG THROUGH gh (2026-12-30).
 *
 * A job log carries terminal colour codes. gh from 2.97 (the hosted runner's) refuses
 * to print a body that is not JSON and holds them unless it is given
 * `--allow-escape-sequences`; an older gh (the Mac's) prints them and refuses the flag
 * ("unknown flag", before it makes any request). So a script that asks the plain way
 * works where it is written and is blind where it runs. It happened in November to the
 * readiness check and to the migration alert, was mended in each, and on December 30
 * four new scripts asked the plain way again.
 *
 * The flag is always asked for, and only the answer "unknown flag" selects the old
 * form. Any other failure is thrown as it is. The text is data here, never printed raw.
 * Law: tests/a-job-log-is-read-one-way.law.test.ts
 */
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

export const GH_ALLOW_ESCAPES_FLAG = '--allow-escape-sequences';

/** Pure. True when this gh is too old to know GH_ALLOW_ESCAPES_FLAG. */
export function ghRefusedTheFlag(error) {
  const text = `${error?.stderr ?? ''}\n${error?.message ?? ''}`;
  return text.includes('unknown flag') && text.includes(GH_ALLOW_ESCAPES_FLAG);
}

/** `run(file, args, options)` has execFileSync's shape, so a test can stand in for gh. */
export function ghApiText(endpoint, run = execFileSync, options = {}) {
  const all = {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    // stderr is captured so the "unknown flag" answer can be read off the error.
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  };
  try {
    return run('gh', ['api', endpoint, GH_ALLOW_ESCAPES_FLAG], all);
  } catch (error) {
    if (!ghRefusedTheFlag(error)) throw error;
    return run('gh', ['api', endpoint], all);
  }
}

const later = promisify(execFile);
/** The same without blocking, for a reader of many logs. `run` answers { stdout }. */
export async function ghApiTextLater(endpoint, run = later, options = {}) {
  const all = { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 60_000, ...options };
  try {
    return (await run('gh', ['api', endpoint, GH_ALLOW_ESCAPES_FLAG], all)).stdout;
  } catch (error) {
    if (!ghRefusedTheFlag(error)) throw error;
    return (await run('gh', ['api', endpoint], all)).stdout;
  }
}
