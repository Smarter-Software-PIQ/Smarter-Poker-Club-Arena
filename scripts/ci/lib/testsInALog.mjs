/**
 * WHICH TESTS A CI JOB LOG NAMES (2026-12-30). Playwright and vitest write the
 * same test differently in every run (counter, line, duration, project), so a
 * test is known here by `file › title` alone. Read by pipeline-watch.mjs and
 * scripts/ops/random-test-failures.mjs.
 */

/** A title comes from pull request code: it is shown to people, never obeyed. */
export const clean = (text) =>
  String(text ?? '')
    .replace(/[\u0000-\u001f\u007f`<>|\\@]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220)
    .trimEnd();

const LISTED = /\[[\w -]+\] › (\S+?):\d+:\d+ › (.+)$/;
const DURATION = /\s*\((?:\d+(?:\.\d+)?(?:ms|s|m)|retry #\d+)\)\s*$/;
const VITEST_FAIL =
  /^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\s+>\s+(.+))?/;
const VITEST_PASS = /^\s*✓\s+(?:\|[^|]+\|\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+\(\d+ tests?/;

const named = (file, title) => clean(title ? `${file} › ${title}` : file);
export const fileOf = (test) => test.split(' › ')[0];

/**
 * { main, failed, ran }: the commit of main this run was merged with, the tests
 * that failed, and every test or vitest file the log says ran and did not fail.
 */
export function testsInALog(log) {
  let main = null;
  const failed = new Set();
  const ran = new Set();
  for (const raw of String(log ?? '').split('\n')) {
    const line = raw

      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
      .replace(/^\ufeff?\d{4}-\d\d-\d\dT\S+Z /, '')
      .trimEnd();
    if (!main) main = /\bMerge [0-9a-f]{40} into ([0-9a-f]{40})\b/.exec(line)?.[1] ?? null;
    const listed = LISTED.exec(line);
    if (listed) {
      const test = named(listed[1], listed[2].replace(/[\s─]+$/, '').replace(DURATION, ''));
      (/^\s*\d+\) /.test(line) ? failed : ran).add(test);
      continue;
    }
    const fail = VITEST_FAIL.exec(line);
    if (fail) failed.add(named(fail[1], fail[2]));
    const pass = VITEST_PASS.exec(line);
    if (pass) ran.add(named(pass[1]));
  }
  for (const test of failed) ran.delete(test);
  return { main, failed: [...failed].sort(), ran: [...ran].sort() };
}
