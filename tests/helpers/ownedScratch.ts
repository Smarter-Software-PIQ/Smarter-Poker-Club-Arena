/**
 * A LOCAL RUN SAYS AT ONCE WHEN ITS TEMP FOLDER IS NOT AN OWNED SSD FOLDER (2026-12-18).
 *
 * AGENTS.md: before a test run, export TMPDIR to a folder of your own on the
 * SSD. Many tests enforce it on macOS and refuse to write to the boot drive
 * (`An explicit owned TMPDIR or hosted Linux RUNNER_TEMP is required`,
 * `Publisher receipt requires owned external SSD scratch`, a PermissionError
 * on /Volumes/SmarterWork/agent-work). On 2026-12-18 a full local run started
 * from a shell with no TMPDIR and, 27 minutes later, reported eight of its
 * failures from that alone, each looking like a different bug. vitest.config.ts
 * runs this once before any file, so the run says why up front.
 */
export const OWNED_SCRATCH_ROOT = '/Volumes/SmarterWork/agent-work/';

export function scratchWarning(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  if (platform !== 'darwin' || env.RUNNER_TEMP) return null;
  const tmp = env.TMPDIR ?? '';
  if (tmp.startsWith(OWNED_SCRATCH_ROOT)) return null;
  return (
    `[tests] TMPDIR is ${tmp ? `"${tmp}"` : 'unset'}, not an owned folder under ${OWNED_SCRATCH_ROOT}. ` +
    'Tests that refuse the boot drive will fail. Export TMPDIR to your own folder on the SSD ' +
    '(AGENTS.md, "Use your own temp folder") and run again.'
  );
}

/** vitest globalSetup: one line on stderr, never a failure. */
export default function setup(): void {
  // Vitest runs this for each project of vitest.config.ts; one run says it once.
  const said = Symbol.for('club-arena.owned-scratch-said');
  const run = process as unknown as Record<symbol, boolean>;
  if (run[said]) return;
  run[said] = true;
  const warning = scratchWarning(process.env, process.platform);
  if (warning) process.stderr.write(`${warning}\n`);
}
