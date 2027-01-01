// @vitest-environment happy-dom
/**
 * A FINISHED TEST FILE CANNOT FAIL THE RUN (2026-12-27).
 *
 * Two changes went round again with every test passed, because something a file
 * left running looked for its page (tests/environment/page.ts) or printed
 * (tests/helpers/quietAfterTheLastTest.ts) after the file had ended. This runs
 * such files for real.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { builtinEnvironments, type Environment } from 'vitest/runtime';
import page from './environment/page';

const ROOT = resolve(__dirname, '..');
mkdirSync(join(ROOT, 'node_modules/.cache'), { recursive: true });
const folder = mkdtempSync(join(ROOT, 'node_modules/.cache/finished-file-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Runs one file whose background work goes on after its only test. */
function run(afterwards: string, { environment = 'happy-dom', quiet = false } = {}) {
  writeFileSync(
    join(folder, 'late.test.ts'),
    `import { it } from 'vitest';
     import { setImmediate as next } from 'node:timers';
     ${quiet ? `import { quietAfterTheLastTest } from ${JSON.stringify(join(ROOT, 'tests/helpers/quietAfterTheLastTest.ts'))}; quietAfterTheLastTest();` : ''}
     it('passes and leaves work behind', () => {
       const late = () => { next(late); ${afterwards} };
       next(late);
     });`
  );
  writeFileSync(
    join(folder, 'vitest.config.ts'),
    `export default { test: { root: ${JSON.stringify(folder)}, include: ['late.test.ts'], environment: ${JSON.stringify(environment)} } };`
  );
  const done = spawnSync(
    process.execPath,
    [
      join(ROOT, 'node_modules/vitest/vitest.mjs'),
      'run',
      '--config',
      join(folder, 'vitest.config.ts'),
    ],
    { cwd: folder, encoding: 'utf8', timeout: 60_000, env: { ...process.env, NO_COLOR: '1' } }
  );
  return {
    failed: done.status !== 0,
    out: done.stdout + done.stderr,
  };
}
const pageFile = join(ROOT, 'tests/environment/page.ts');

describe('work a finished file left running', () => {
  it('can still read its page, which plain happy-dom takes away', async () => {
    // Asked directly: how long a finished process lives differs from machine to machine.
    const afterClosing = async (environment: Environment) => {
      const scope = { console } as unknown as typeof globalThis;
      const { teardown } = await environment.setup(scope, {});
      expect('window' in scope).toBe(true);
      await teardown(scope);
      return 'window' in scope && 'document' in scope && typeof scope.window.location.href;
    };
    expect(await afterClosing(builtinEnvironments['happy-dom'])).toBe(false);
    expect(await afterClosing(page)).toBe('string');
  });

  it('can print without failing the run, five times of five', () => {
    for (let i = 0; i < 5; i += 1) {
      const ours = run("console.error('late');", { quiet: true });
      expect(ours.failed, ours.out).toBe(false);
    }
  }, 120_000);

  it('still fails the run when it breaks', () => {
    const ours = run("throw new Error('a real fault');", { environment: pageFile, quiet: true });
    expect(ours.failed).toBe(true);
    expect(ours.out).toContain('a real fault');
  }, 120_000);
});

it('every client test has both halves', () => {
  const config = readFileSync(join(ROOT, 'vitest.config.ts'), 'utf8');
  expect(config).toContain("environment: './tests/environment/page.ts'");
  expect(config).not.toMatch(/environment: 'happy-dom'/);
  for (const setup of ['setup.ts', 'setupNoPage.ts'])
    expect(readFileSync(join(ROOT, 'tests', setup), 'utf8'), setup).toMatch(
      /^quietAfterTheLastTest\(\);$/m
    );
});
