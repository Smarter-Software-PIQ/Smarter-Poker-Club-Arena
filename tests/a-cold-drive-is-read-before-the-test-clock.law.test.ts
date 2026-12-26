/**
 * A COLD DRIVE IS READ BEFORE THE TEST CLOCK (2026-12-25).
 *
 * The first push from a new worktree failed 30 second limits on tests that open
 * thousands of migration files one at a time. See tests/helpers/migrationDiskWarm.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';
import setup, { readsMigrations, warmMigrations } from './helpers/migrationDiskWarm';

const ROOT = resolve(__dirname, '..');
const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const directory = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'warm-'));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};

describe('a cold drive is read before the test clock', () => {
  it('the test configuration runs it, and no limit was raised for it', () => {
    const config = readFileSync(join(ROOT, 'vitest.config.ts'), 'utf8');
    expect(config).toMatch(/globalSetup: \[[^\]]*'tests\/helpers\/migrationDiskWarm\.ts'/);
    expect(config).toContain('testTimeout: loadAwareTestTimeout(30_000)');
  });

  it('knows which tests read the directory', () => {
    const text: Record<string, string> = {
      a: "readdirSync('supabase/migrations')",
      b: "import { migrationCorpus } from './helpers/migrationCorpus';",
      c: 'expect(1).toBe(1); // tests/helpers/setup',
    };
    const read = (file: string) => text[file];
    expect(readsMigrations(['c'], read)).toBe(false);
    expect(readsMigrations(['c', 'a'], read)).toBe(true);
    expect(readsMigrations(['b'], read)).toBe(true);
  });

  it('really opens every migration: one that cannot be read is an error', async () => {
    const dir = directory({ '1_a.sql': 'a', '2_b.sql': 'b', 'notes.md': 'x' });
    expect(await warmMigrations(dir)).toBe(2);
    rmSync(join(dir, '2_b.sql'));
    execFileSync('ln', ['-s', join(dir, 'missing'), join(dir, '2_b.sql')]);
    await expect(warmMigrations(dir)).rejects.toThrow('reader exit 1');
  });

  it('says it is still reading before the push gate calls the run hung', () => {
    const src = readFileSync(join(ROOT, 'tests/helpers/migrationDiskWarm.ts'), 'utf8');
    const guard = readFileSync(join(ROOT, 'scripts/ops/vitest-stall-guard.mjs'), 'utf8');
    const every = Number(/setInterval\(tick, ([\d_]+)\)/.exec(src)![1].replaceAll('_', ''));
    expect(guard).toContain('output-inactivity');
    expect(every).toBeLessThanOrEqual(60_000);
    expect(src).toContain('still reading the migrations from a cold drive');
  });

  it('a hosted run does nothing, and a failure never fails the run', async () => {
    const calls: unknown[] = [];
    const project = {
      vitest: { filenamePattern: undefined },
      globTestFiles: async (...args: unknown[]) => {
        calls.push(args);
        throw new Error('no files');
      },
    } as unknown as TestProject;
    const before = process.env.CI;
    try {
      process.env.CI = 'true';
      await setup(project);
      expect(calls).toHaveLength(0);
      delete process.env.CI;
      await expect(setup(project)).resolves.toBeUndefined();
      expect(calls).toHaveLength(1);
    } finally {
      if (before === undefined) delete process.env.CI;
      else process.env.CI = before;
    }
  });
});
