/**
 * LAW: THE READINESS NOTE ASKS THE SAME QUESTION STAGE ASKS (2026-12-10).
 * ===========================================================================
 * stage-engine-release.yml offers a three-hourly cycle a release only when the
 * engine runtime (its `server/**` pathspec with tests, sim, qualification and
 * standby excluded) differs from what production serves; otherwise the cycle
 * keeps serving with reason `current`. On 2026-12-09 the 19:00 and 22:00 CST
 * readiness notes on issue #11599 said `READY 4d09606695f8`, a certified
 * commit with no engine change, and both cycles then kept serving. The
 * engine ran one image from the 10:00 seal to the 01:00 seal and the lane
 * read the READY lines as five failed cutovers.
 *
 * 1. scripts/release/three-hourly-readiness.py reads the runtime diff with
 *    the exact pathspec Stage uses (ENGINE_RUNTIME_PATHSPEC).
 * 2. Stage's readiness note prints NO CHANGE when that diff is empty.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const STAGE = read('.github/workflows/stage-engine-release.yml');
const READINESS = read('scripts/release/three-hourly-readiness.py');

function stagePathspec(): string[] {
  const m = STAGE.match(/LATEST_REQUIRED=\$\(git log "\$AFTER_SHA" -1 --format=%H -- \\\s*\n\s*((?:'[^']+'\s*)+)\)/);
  expect(m, 'Stage resolves LATEST_REQUIRED from one quoted pathspec').not.toBeNull();
  return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

function readinessPathspec(): string[] {
  const m = READINESS.match(/ENGINE_RUNTIME_PATHSPEC = \(\n([\s\S]*?)\n\)/);
  expect(m, 'the readiness script declares ENGINE_RUNTIME_PATHSPEC').not.toBeNull();
  return [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

describe('the readiness note asks whether an engine change is owed', () => {
  it('uses the exact engine-runtime pathspec Stage owes a release on', () => {
    expect(readinessPathspec()).toEqual(stagePathspec());
  });

  it('reads the runtime diff between the serving and control commits', () => {
    expect(READINESS).toMatch(/"diff", "--name-only", serving_sha, control_sha, "--", \*ENGINE_RUNTIME_PATHSPEC/);
    expect(READINESS).toMatch(/engineRuntimeChangedSinceServing"\) is False/);
  });

  it('prints NO CHANGE on the cutover log when no engine change is owed', () => {
    expect(STAGE).toContain(
      'elif (.git.engineRuntimeChangedSinceServing? // null) == false then\n' +
        '                    "NO CHANGE: protected main carries no engine change past the serving engine "'
    );
  });
});
