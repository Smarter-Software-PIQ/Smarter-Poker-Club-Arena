import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { expect, it } from 'vitest';

const workflow = parse(readFileSync('.github/workflows/production-integrity-audit.yml', 'utf8'));
const steps = workflow.jobs.migrations_are_live.steps;
const script = steps.find((step: { id?: string }) => step.id === 'live').run;
const carry = steps.at(-1).run;
it.each([
  ['clean', 0, 1],
  ['installed', 0, 2],
  ['missing', 1, 2],
  ['unknown', 2, 1],
  ['unknownAfter', 2, 2],
  ['mixed', 1, 1],
  ['crash', 1, 1],
] as const)('production migration audit %s', (scenario, expected, reads) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-read-'));
  try {
    const result = spawnSync(
      'bash',
      [
        '-ec',
        `
 node() {
   test "$*" = "scripts/ci/check-migrations-are-live.mjs" || return 9
   echo read >>count
   case "$SCENARIO-$(wc -l <count | tr -d ' ')" in
    clean-*|installed-2) return 0;;
    unknown-*|unknownAfter-2) return 2;;
    crash-*) return 1;;
   esac
   echo '[migrations-are-live] MERGED BUT NOT LIVE:'
   echo '      missing function public.example'
   if [ "$SCENARIO" = mixed ]; then echo '      proof false: example'; fi
   return 1
 }
 sleep() { test "$*" = 60; }
 ${script}
 source "$GITHUB_OUTPUT"
 CODE=$code
 ${carry}
 `,
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: join(dir, 'result'),
          SCENARIO: scenario,
        },
      }
    );
    expect(result.status, result.stderr).toBe(expected);
    expect(readFileSync(join(dir, 'count'), 'utf8')).toBe('read\n'.repeat(reads));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
