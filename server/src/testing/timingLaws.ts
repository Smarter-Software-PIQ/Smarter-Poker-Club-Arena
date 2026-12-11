// ---------------------------------------------------------------------------
// A TIMING LAW IS MEASURED ALONE.
//
// Registry: docs/laws.d/a-timing-law-is-measured-alone.md
// Law:      tests/a-timing-law-is-measured-alone.law.test.ts (root project)
// History:  docs/changelog/2026-12-11-a-timing-law-is-measured-alone.md
//
// WHY THIS FILE EXISTS (2026-12-11). Between December 10 10:10 AM and December
// 11 7:11 AM Chicago, six engine release prequalification runs failed on a cost
// law of a commit that had not changed the measured code (3.1378 against 3,
// 3.062 against 3, 1.5167 against 1.5, and a tail of 2.01, 2.02 and 2.12
// against 2). Each of those laws times real work in its own process and
// asserts a quotient or a number of milliseconds. Inside the sharded run its
// worker shares a four-core runner with the other workers of the shard, their
// collectors and their compilers, so the reading is partly a reading of the
// neighbours.
//
// THE RULE. A server test file that measures real time is a TIMING LAW. A gate
// runs the timing laws first, in their own Vitest process, one file at a time
// in one worker, and leaves them out of the parallel run that follows, so each
// still runs exactly once per gate.
//
// THE SET IS DERIVED, NOT LISTED. A file is a timing law when its own text
// shows it measuring (timingMeasurement below). There is no manifest to
// append to and no file name to remember: a new cost law is in the set the
// moment it calls measureRelativeCost, and it cannot join the parallel run.
// The only list is NOT_MEASURED_HERE, which names the files that match the
// rule and are deliberately not in the set, each with its reason.
//
// THE SWITCH. SERVER_TIMING_LAWS, read by server/vitest.config.ts:
//   alone     only the timing laws, one worker, no file parallelism;
//   apart     everything except the timing laws, in parallel as before;
//   (unset)   every file together, as before: a developer running one file.
// Any other value is refused, so a misspelt gate does not run the wrong half.
// ---------------------------------------------------------------------------
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { surveyWallClockBounds } from './wallClockBoundSurvey.js';

export const TIMING_LAWS_VARIABLE = 'SERVER_TIMING_LAWS';

export type TimingLawsMode = 'alone' | 'apart' | 'together';

/** The mode this process was started in. Unset or empty is `together`; an unknown value is refused. */
export function timingLawsMode(env: Readonly<Record<string, string | undefined>>): TimingLawsMode {
  const value = env[TIMING_LAWS_VARIABLE];
  if (value === undefined || value === '') return 'together';
  if (value === 'alone' || value === 'apart') return value;
  throw new Error(
    `${TIMING_LAWS_VARIABLE} must be "alone" or "apart" (or unset), got ${JSON.stringify(value)}`
  );
}

/** Below this many milliseconds an absolute bound on real time is a measurement of the runner (the tight-bound law's own line). */
export const TIGHT_BOUND_MS = 1_000;

/** The house measuring helpers: relativeCost.ts and tailCost.ts. A call to one is a measurement. */
const MEASURING_HELPER = /\bmeasure(?:RelativeCost|TailCost|Once)\s*\(/;
/** The process or thread CPU clock, read directly. */
const CPU_CLOCK = /\b(?:cpuUsage|threadCpuUsage)\s*\(/;
const UPPER_BOUND = /\.toBeLessThan(?:OrEqual)?\(/;

/**
 * Why `source` (the text of one test file) is a timing law, or null when it is not one. Text analysis, the same
 * kind as wallClockBoundSurvey.ts and with the same reach:
 *
 *   helper   it calls measureRelativeCost, measureTailCost or measureOnce;
 *   bound    it holds an upper bound on real elapsed time that is relative (the bound is itself measured) or
 *            tighter than TIGHT_BOUND_MS, or whose size the file does not state as a number;
 *   cpu      it reads the CPU clock itself and holds an upper bound on something.
 *
 * A stated ceiling of a second or more only tells "returned" from "never returned" and is not a measurement.
 */
export function timingMeasurement(source: string): string | null {
  if (MEASURING_HELPER.test(source)) return 'helper: calls a measuring helper';
  const bound = surveyWallClockBounds(source, { relative: true }).find(
    (b) => b.relative === true || b.boundValue === null || b.boundValue < TIGHT_BOUND_MS
  );
  if (bound) return `bound: line ${bound.line} expect(${bound.key})`;
  if (CPU_CLOCK.test(source) && UPPER_BOUND.test(source)) return 'cpu: reads the CPU clock';
  return null;
}

const HANG_CEILING =
  'a ceiling of seconds that only stops a hang (kind "hang" in theServerSuiteAssertsNoTightWallClockBound): ';
const NOT_A_TIME =
  'the survey follows a name it took for elapsed time, and the value is not a time: ';

/**
 * Files that match timingMeasurement and are NOT in the set, each with the reason. Paths under server/.
 * An entry that no longer matches the rule, or names a file that is gone, fails the law: the list only shrinks.
 */
export const NOT_MEASURED_HERE: Readonly<Record<string, string>> = Object.freeze({
  'src/handlers/playerHudLoad.test.ts':
    'already alone: both workflows run it by name in its own Vitest process before shard 8 and exclude it by name ' +
    'from the parallel run (tests/a-hud-load-budget-runs-alone-before-engine-qualification.law.test.ts)',
  'src/testing/theServerSuiteAssertsNoTightWallClockBound.law.test.ts':
    'quotes the measured forms as fixtures for the survey and drives measureRelativeCost from a scripted clock; ' +
    'it reads no real time',
  'src/engine/HorseHoldemEliteOverhaul.test.ts': `${HANG_CEILING}12 s on a 50,000-hand benchmark`,
  'src/transport/aSilentPeerCannotHoldShutdown.law.test.ts': `${HANG_CEILING}the 3 s close grace plus 2 s`,
  'src/services/supabase/horseDealtHoleCards.test.ts': `${HANG_CEILING}500 microseconds a call over 20,000 calls is 10 s`,
  'src/tournament/AbandonedGenerationAdoption.test.ts': `${NOT_A_TIME}\`door\` is an index into the list of calls`,
  'src/tournament/aFreshAdoptionAsksTheDoorBeforeHoldingTheEvent.law.test.ts': `${NOT_A_TIME}\`door\` is an index into the list of calls`,
});

/** Every test file of the server project (server/vitest.config.ts `include`), as paths under `serverRoot`, sorted. */
export function serverTestFiles(serverRoot: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(join(dir, entry.name), path);
      } else if (
        entry.name.endsWith('.test.ts') ||
        (path.startsWith('src/testing/horseRegression/') && entry.name.endsWith('.test.mjs'))
      )
        found.push(path);
    }
  };
  walk(join(serverRoot, 'src'), 'src');
  return found.sort();
}

/** The timing laws of the tree under `serverRoot` (the directory holding vitest.config.ts): paths under it, sorted. */
export function timingLawFiles(serverRoot: string): string[] {
  return serverTestFiles(serverRoot).filter(
    (path) =>
      !Object.prototype.hasOwnProperty.call(NOT_MEASURED_HERE, path) &&
      timingMeasurement(readFileSync(join(serverRoot, path), 'utf8')) !== null
  );
}
