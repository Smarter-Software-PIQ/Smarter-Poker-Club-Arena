/**
 * LAW (2026-12-28): THE SWITCH TOOL'S READER STEP PASSES ON A TREE IN WHICH NOTHING IS SWITCHED.
 *
 * Before a Horse switch is written, scripts/ops/horse-option-switch-readers.mjs lays out part of the repository in a
 * scratch folder and runs every server test that reads the switch snapshot there. From 2026-12-24 10:11 PM to
 * 2026-12-28 it failed with no option changed at all: one of those tests read a folder that was not laid out, and
 * every switch was refused. The step had only ever been run on a fixture repository and by a person about to switch.
 *
 * Here it runs for real on the commit under test, with a row that is already on set to on again. It is the control
 * for every refusal of the step: a step that is red with nothing changed says nothing about a switch. It needs no
 * database and no network and writes no switch. Root cause:
 * docs/horse-root-causes.d/the-switch-check-lacked-a-folder-its-readers-open.md.
 *
 * It costs a hosted runner about six minutes, so it runs on a change that touches the step (STEP_FILES), and whenever
 * the change cannot be read. Every other change reaches the step only through its readers, and each of those is held in
 * its own run: to the laid out paths (everySnapshotReaderStaysInsideTheLayout.ts) and to a recorded time that keeps all
 * of them under half of the budget (tests/unit/horseOptionSwitchSnapshotReaders.test.ts).
 *
 * It judges the step's verdict, not its speed: a hosted runner has four cores and other tests beside this one, and the
 * budget is for the machine a switch is made on. This file does not name the snapshot, on purpose: a file that does is a
 * reader, and the step would start itself.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// The scripts are written in two pieces: a test that names a script which names the snapshot is a reader (readersOf).
const STEP_FILES = [
  ...['horse-option-switch-readers.mjs', 'horse-option-switch-readers-layout.json'].map(
    (file) => `scripts/ops/${file}`
  ),
  `scripts/ops/${'horse-option-switch-lib.mjs'}`,
  `scripts/ci/${'run-docs-readers.mjs'}`,
  'server/vitest.config.ts',
  'server/src/testing/everySnapshotReaderStaysInsideTheLayout.ts',
  'server/src/testing/theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts',
];
/** Twenty minutes for four shared cores; a step that does not end in them is red. */
const LIMIT_MS = 1_200_000;

/** True when this change touches the step, or when what it touches cannot be read. */
function stepChanged(): boolean {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: REPOSITORY, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    const base = git('merge-base', 'origin/main', 'HEAD');
    const changed = git('diff', '--name-only', base).split('\n');
    return STEP_FILES.some((file) => changed.includes(file));
  } catch {
    return true;
  }
}

interface Outcome {
  ran: boolean;
  reason?: string;
  files?: string[];
  total?: number;
  failed?: Array<{ file: string; tests: string[]; message: string }>;
}
const step = (await import(
  /* @vite-ignore */ pathToFileURL(
    resolve(REPOSITORY, 'scripts/ops/horse-option-switch-readers.mjs')
  ).href
)) as {
  SWITCH_STATE_FILE: string;
  defaultRunSnapshotReaders(o: Record<string, unknown>): Promise<Outcome>;
  evaluateSnapshotReaders(o: Outcome, at: Record<string, string>): { reason: string } | null;
};

describe('the reader step of the switch tool, on the tree under test', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.runIf(stepChanged())(
    'is green with nothing changed and runs every reader',
    async () => {
      const rows = JSON.parse(readFileSync(resolve(REPOSITORY, step.SWITCH_STATE_FILE), 'utf8'))
        .rows as Record<string, { state: string }>;
      const option = Object.keys(rows).find((name) => rows[name].state === 'on')!;
      const at = { option, targetState: 'on' };
      // the step starts its own test runs: which half of a gate this one is does not concern them
      vi.stubEnv('VITEST_MAX_FORKS', '2');
      for (const name of ['SERVER_TIMING_LAWS', 'SERVER_TEST_SCOPE', 'VITEST', 'VITEST_MODE'])
        vi.stubEnv(name, undefined);
      const outcome = await step.defaultRunSnapshotReaders({
        ...at,
        repoRoot: REPOSITORY,
        ref: 'HEAD',
        budgetMs: LIMIT_MS,
      });
      expect(step.evaluateSnapshotReaders(outcome, at)?.reason ?? 'green').toBe('green');
      expect(outcome.files!.length).toBeGreaterThanOrEqual(30);
      expect(outcome.files).toContain(
        'server/src/engine/anAllInOrFoldDecisionIsPricedOnMeasuredRanges.law.test.ts'
      );
      expect(outcome.files!.filter((file) => file.includes('theSwitchReaderStep'))).toEqual([]);
    },
    LIMIT_MS + 60_000
  );
});
