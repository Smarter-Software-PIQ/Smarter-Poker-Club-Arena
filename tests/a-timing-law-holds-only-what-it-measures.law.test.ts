/**
 * LAW: a timing law holds only what it measures (2026-12-30, push and publish pipeline).
 *
 * Registry: docs/laws.d/a-timing-law-holds-only-what-it-measures.md
 * History:  docs/changelog/2026-12-30-a-timing-law-holds-only-what-it-measures.md
 *
 * A server test file that measures real time runs alone, one file at a time in one worker
 * (tests/a-timing-law-is-measured-alone.law.test.ts). Everything else written in that file runs alone with it. On
 * 2026-12-30 one nine-second cost check held 838 seconds of exhaustive comparison in the single worker: that file by
 * itself set the length of every database, script and workflow pull request (26 minutes, against 9 to 18 for the
 * other machines of the same matrix).
 *
 * The rule, on the text and the recorded time of every timing law:
 *   1. none has a recorded time above three minutes;
 *   2. one with no recorded time yet, a new file, gives no test more than 15 minutes: a test that asks for longer is a
 *      comparison, not a measurement. Once the file is timed, its time answers and not its ceiling.
 * The repair is to move the comparison, unchanged, to a law file of its own beside it. There is no exemption list.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseMeasuredDurations } from '../server/src/testing/measuredShards';
import { timingLawFiles } from '../server/src/testing/timingLaws';

const SERVER = join(__dirname, '..', 'server');
const LONGEST_TEST_MS = 900_000;
const LONGEST_FILE_MS = 180_000;

/** The largest timeout a test of `source` states as a number: `}, 1_500_000);`. */
function longestStatedTimeout(source: string): number {
  return Math.max(
    0,
    ...[...source.matchAll(/^\s*\},\s*([\d_]+),?\s*\);/gm)].map((m) =>
      Number(m[1].replaceAll('_', ''))
    )
  );
}
const tooMuch = (source: string, recordedMs: number | undefined): string | null => {
  if (recordedMs !== undefined)
    return recordedMs > LONGEST_FILE_MS ? `takes ${recordedMs} ms` : null;
  const stated = longestStatedTimeout(source);
  if (stated > LONGEST_TEST_MS) return `is not timed yet and gives one test ${stated} ms`;
  return null;
};

describe('a timing law holds only what it measures', () => {
  it('no file that runs alone carries a long comparison', () => {
    const durations = parseMeasuredDurations(
      readFileSync(join(SERVER, 'src/testing/measuredTestDurations.json'), 'utf8')
    )!;
    const laws = timingLawFiles(SERVER);
    expect(laws.length).toBeGreaterThanOrEqual(100);
    const refused = laws.flatMap((path) => {
      const why = tooMuch(readFileSync(join(SERVER, path), 'utf8'), durations[path]);
      return why === null
        ? []
        : [
            `${path} ${why}: move the comparison to a law file of its own; it runs in parallel there`,
          ];
    });
    expect(refused).toEqual([]);
  }, 240_000);

  it('the rule refuses the file that held the gate, by its text and by its time', () => {
    const file = (ms: string) => `it('x', () => {\n  measureRelativeCost(a, b);\n}, ${ms});\n`;
    expect(tooMuch(file('5_000_000'), undefined)).toMatch(/5000000/);
    expect(tooMuch(file('1_500_000'), undefined)).toMatch(/1500000/);
    expect(tooMuch(file('900_000'), undefined)).toBeNull();
    expect(tooMuch(file('600_000'), 349_706)).toMatch(/349706/);
    expect(tooMuch(file('600_000'), 7_006)).toBeNull();
    // A generous ceiling on a file that is known to be quick is not a long comparison.
    expect(tooMuch(file('1_800_000'), 7_006)).toBeNull();
  });
});
