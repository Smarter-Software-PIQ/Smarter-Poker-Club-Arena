/**
 * A REVIEWED NOTE REACHES THE ENGINE CUTOVER LOG (2026-12-31).
 *
 * The custodian checklist says every custody decision is posted on issue
 * #11599 (docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md, rule 9). An agent's own
 * token is refused there ("Resource not accessible by personal access token
 * (addComment)"); only a workflow's job token can comment. So the owner-ordered
 * hand restart of 2026-12-30 21:25 Chicago went into the runbook and never
 * onto the log the other lanes read.
 *
 * .github/workflows/engine-cutover-log-note.yml posts one file from
 * docs/cutover-log-notes/ on main, once. The dispatch form takes the file's
 * name and nothing else, so no unreviewed text can reach the issue, and
 * scripts/ci/cutover-log-note.mjs refuses a note that could be read as a
 * cycle result, holds a mention, or is already posted.
 *
 * The behaviour is in tests/operations/cutover-log-note.test.mjs (node:test);
 * this law runs it on every pull request and keeps the workflow out of the
 * release-control projection, so adding a note never costs a certificate.
 *
 * Registry: docs/laws.d/tests-a-reviewed-note-reaches-the-engine-cutover-log.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(__dirname, '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

describe('a reviewed note reaches the engine cutover log', () => {
  it('passes its behaviour harness', () => {
    const result = spawnSync(
      process.execPath,
      // One reporter everywhere: node picks another by itself when it has no terminal.
      [
        '--test',
        '--test-reporter=tap',
        resolve(ROOT, 'tests/operations/cutover-log-note.test.mjs'),
      ],
      { encoding: 'utf8', timeout: 120_000 }
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^# tests 12$/m);
    expect(result.stdout).toMatch(/^# pass 12$/m);
    expect(result.stdout).toMatch(/^# fail 0$/m);
  }, 130_000);

  it('is not a release control, and is not one of the release workflows', async () => {
    const { isReleaseControlPath, controlLists } =
      await import('../scripts/ci/release-control-paths.mjs');
    for (const path of [
      '.github/workflows/engine-cutover-log-note.yml',
      'scripts/ci/cutover-log-note.mjs',
      'docs/cutover-log-notes/2026-12-30-owner-ordered-hand-restart.md',
    ]) {
      expect(isReleaseControlPath(path), path).toBe(false);
    }
    // The answer above came from the real lists, not from the fallback.
    expect(controlLists().fallback).toBeUndefined();
  });

  it('is where the custodian checklist sends a note', () => {
    const checklist = read('docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md');
    expect(checklist).toContain('engine-cutover-log-note.yml');
    expect(checklist).toContain('docs/cutover-log-notes/');
    expect(read('docs/cutover-log-notes/README.md')).not.toMatch(/\u2014/);
  });
});
