/**
 * THE MIGRATION DIRECTORY IS READ FROM DISK BEFORE ANY TEST'S CLOCK STARTS (2026-12-25).
 *
 * supabase/migrations holds more than 8,000 files, and over thirty test files
 * open thousands of them one at a time. From memory that takes under a second.
 * From a cold, shared drive each open costs up to 25 ms: on 2026-12-25 one test
 * spent 57 seconds opening 2,309 files, and the first push from a new worktree
 * failed its 30 second limit on tests that pass everywhere else. Agents had
 * learned to read the files once by hand and push again.
 *
 * So a local run does that itself, once, before the first test: sixteen reads
 * at a time, outside every test limit, and only when a selected test names the
 * directory. No limit is raised and no test reads less. Hosted CI has just
 * written the files, so they are already in memory there and it does nothing.
 */
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TestProject } from 'vitest/node';

const ROOT = resolve(__dirname, '..', '..');
const READER = resolve(ROOT, 'scripts/ci/read-migration-corpus.mjs');
const READS_MIGRATIONS = /supabase\/migrations|migrationCorpus|helpers\/migrations|'migrations'/;

/** True when any of these test files names the migration directory or a helper that reads it. */
export function readsMigrations(
  files: readonly string[],
  read = (file: string) => readFileSync(file, 'utf8')
): boolean {
  return files.some((file) => READS_MIGRATIONS.test(read(file)));
}

/**
 * Read every migration once, for the operating system to keep. Returns the
 * number of files. `tick` is called every thirty seconds: the push gate ends a
 * Vitest run that prints nothing for four minutes, and a cold drive can take
 * that long (it did, on this change's own first push).
 */
export async function warmMigrations(
  directory = resolve(ROOT, 'supabase/migrations'),
  tick: () => void = () => undefined
): Promise<number> {
  const names = readdirSync(directory).filter((name) => name.endsWith('.sql'));
  const timer = setInterval(tick, 30_000);
  try {
    await new Promise<void>((done, fail) => {
      const child = spawn(process.execPath, [READER, directory, '--discard'], {
        stdio: ['pipe', 'ignore', 'inherit'],
        env: { ...process.env, UV_THREADPOOL_SIZE: '16' },
      });
      child.on('error', fail);
      child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`reader exit ${code}`))));
      child.stdin.on('error', () => undefined); // its exit code is the answer
      child.stdin.end(JSON.stringify(names));
    });
  } finally {
    clearInterval(timer);
  }
  return names.length;
}

/** vitest globalSetup. A drive that cannot be read is the tests' to report, never this. */
export default async function setup(project: TestProject): Promise<void> {
  if (process.env.CI) return;
  try {
    const { testFiles } = await project.globTestFiles(project.vitest.filenamePattern);
    if (!readsMigrations(testFiles)) return;
    const started = Date.now();
    const count = await warmMigrations(undefined, () => {
      const waited = Math.round((Date.now() - started) / 1000);
      process.stderr.write(
        `[tests] still reading the migrations from a cold drive (${waited} s)\n`
      );
    });
    const seconds = (Date.now() - started) / 1000;
    if (seconds >= 5)
      process.stderr.write(
        `[tests] read ${count} migrations from a cold drive in ${seconds.toFixed(0)} s, before any test's limit started.\n`
      );
  } catch (error) {
    process.stderr.write(`[tests] could not read the migrations ahead: ${String(error)}\n`);
  }
}
