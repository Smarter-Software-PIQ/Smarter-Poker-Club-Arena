// @vitest-environment happy-dom
/**
 * A TEST THAT RUNS WITHOUT A PAGE FAILS WHEN IT NEEDED ONE (2026-12-25).
 *
 * Client test files that only read files or run scripts no longer build a
 * browser page. The danger is a file put there by mistake: `typeof window`
 * would answer "undefined" and the test would pass on the wrong path. So
 * nothing here trusts the list. These cases run the real no-page project on
 * files that need a page in every way we know, and each must FAIL, by name.
 *
 * Registry: docs/laws.d/a-test-without-a-page-says-so.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { commandLineExcludes, testsWithoutAPage } from '../scripts/ci/tests-without-a-page.mjs';
import { vitestUnitFiles } from '../scripts/ci/ui-test-selection.mjs';
import pageGlobals from './environment/pageGlobals.json';

vi.setConfig({ testTimeout: 180_000 });

const ROOT = resolve(__dirname, '..');
const VITEST = resolve(ROOT, 'node_modules/vitest/vitest.mjs');
const env = () => {
  const own: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(own)) if (/^VITEST/.test(key)) delete own[key];
  return own;
};

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'no-page-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('a test without a page says so', () => {
  it('every test file runs exactly once, in one of the two projects', () => {
    const out = join(dir, 'list.json');
    execFileSync(process.execPath, [VITEST, 'list', '--filesOnly', `--json=${out}`], {
      cwd: ROOT,
      env: env(),
      stdio: 'ignore',
    });
    const listed = JSON.parse(readFileSync(out, 'utf8')) as { file: string; projectName: string }[];
    const names = listed.map((t) => relative(ROOT, t.file)).sort();
    expect(names).toEqual([...new Set(names)]);
    expect(names).toEqual([...vitestUnitFiles(ROOT)].sort());
    const without = listed.filter((t) => t.projectName === 'no-page');
    expect(without.map((t) => relative(ROOT, t.file)).sort()).toEqual(testsWithoutAPage(ROOT));
    expect(listed.every((t) => ['page', 'no-page'].includes(t.projectName))).toBe(true);
    expect(without.length).toBeGreaterThan(1000);
  });

  it('anything not recognised gets the page', () => {
    mkdirSync(join(dir, 'tests/help'), { recursive: true });
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1;');
    writeFileSync(join(dir, 'tests/help/plain.ts'), "import 'node:fs';");
    writeFileSync(join(dir, 'tests/help/app.ts'), "export { a } from '../../src/a';");
    const files: Record<string, string> = {
      'plain.test.ts': "import { it } from 'vitest';\nimport './help/plain';",
      'app.test.ts': "import { a } from '../src/a';",
      'alias.test.ts': "import { a } from '@/a';",
      'far.test.ts': "import './help/app';",
      'computed.test.ts': 'const m = await import(name);',
      'package.test.ts': "import React from 'react';",
      'missing.test.ts': "import './not-there';",
      'word.test.ts': 'expect(window.a).toBe(1);',
      'address.test.ts': "const u = new URL('./x.py', import.meta.url);",
      'mock.test.ts': "vi.mock('../src/a', () => ({}));",
      'asked.test.ts': '// @vitest-environment happy-dom',
      'view.test.tsx': 'export {};',
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'tests', name), text);
    expect(testsWithoutAPage(dir)).toEqual(['tests/plain.test.ts']);
  });

  it('a file that needed a page fails, however it needed it', () => {
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    const app = join(ROOT, 'src/lib/pgrstRetryFetch.ts');
    const cases: Record<string, string> = {
      asks: "expect(typeof window === 'undefined' ? 'server' : 'page').toBe('server');",
      caught: 'let t = 0; try { t = document.title.length; } catch { t = 0; } expect(t).toBe(0);',
      optional: 'expect(globalThis.localStorage?.length ?? 0).toBe(0);',
      replaced: 'expect(typeof fetch).toBe("function");',
      navigator: 'expect(typeof navigator).not.toBe("string");',
      element: 'expect(typeof HTMLElement).toBe("undefined");',
      source: `await expect(import(${JSON.stringify(app)})).resolves.toBeDefined();`,
      swallowed: `await import(${JSON.stringify(app)}).catch(() => undefined);\n  expect(1).toBe(1);`,
      package: `const p = 'react-dom'; await import(/* @vite-ignore */ p);`,
    };
    const test = (body: string) =>
      `import { expect, it } from 'vitest';\nit('t', async () => {\n  ${body}\n});\n`;
    for (const [name, body] of Object.entries(cases))
      writeFileSync(join(dir, `${name}.test.ts`), test(body));
    writeFileSync(
      join(dir, 'fine.test.ts'),
      `import { parse } from 'yaml';\n${test('expect(new URL("http://a/b").pathname + parse("a: 1").a).toBe("/b1");')}`
    );
    const config = join(dir, 'vitest.config.mjs');
    writeFileSync(
      config,
      `import { refuseAppSource } from ${JSON.stringify(join(ROOT, 'scripts/ci/tests-without-a-page.mjs'))};
export default {
  root: ${JSON.stringify(dir)},
  server: { fs: { strict: false } },
  plugins: [refuseAppSource(${JSON.stringify(ROOT)})],
  test: {
    environment: ${JSON.stringify(join(ROOT, 'tests/environment/noPage.ts'))},
    setupFiles: [${JSON.stringify(join(ROOT, 'tests/setupNoPage.ts'))}],
    include: ['*.test.ts'],
  },
};
`
    );
    const out = join(dir, 'out.json');
    const run = spawnSync(
      process.execPath,
      [VITEST, 'run', '--config', config, '--reporter=json', `--outputFile=${out}`],
      { cwd: dir, env: env(), encoding: 'utf8' }
    );
    const results = JSON.parse(readFileSync(out, 'utf8')).testResults as {
      name: string;
      status: string;
      message: string;
      assertionResults: { failureMessages: string[] }[];
    }[];
    const verdict = Object.fromEntries(
      results.map((r) => [r.name.replace(/^.*\/|\.test\.ts$/g, ''), r])
    );
    expect(verdict.fine?.status, run.stderr).toBe('passed');
    for (const name of Object.keys(cases)) {
      const r = verdict[name];
      expect(r?.status, name).toBe('failed');
      const why = [r.message, ...r.assertionResults.flatMap((a) => a.failureMessages)].join('\n');
      expect(why, name).toContain('@vitest-environment happy-dom');
    }
  });

  it('knows every global a page adds or replaces', () => {
    const plain = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '-e',
          'console.log(JSON.stringify(Object.fromEntries(Object.getOwnPropertyNames(globalThis).map((k) => { let v; try { v = globalThis[k]; } catch {} return [k, typeof v === "function" ? String(v) : typeof v]; }))))',
        ],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      )
    ) as Record<string, string>;
    const now = globalThis as unknown as Record<string, unknown>;
    const known = new Set(pageGlobals);
    // Vitest's and React's own, set with a page or without; URL keeps Node's behaviour and gains two statics.
    const notThePage =
      /^(?:__\w+__|IS_REACT_ACT_ENVIRONMENT|VITEST\w*|vi|vitest|expect|expectTypeOf|assert|assertType|chai|suite|test|describe|it|(?:before|after|around)(?:All|Each)|onTest\w+|URL|jest)$/;
    const missed = Object.getOwnPropertyNames(globalThis).filter((key) => {
      if (known.has(key) || notThePage.test(key)) return false;
      if (!(key in plain)) return true;
      const value = now[key];
      return typeof value === 'function' && String(value) !== plain[key];
    });
    expect(missed).toEqual([]);
    // Newer Node versions have some of these themselves, so the comparison above cannot see them there.
    for (const key of [
      'window',
      'document',
      'navigator',
      'localStorage',
      'sessionStorage',
      'fetch',
    ])
      expect(known.has(key), key).toBe(true);
  });

  it('--exclude still leaves a file out of both projects', () => {
    expect(commandLineExcludes(['run', '--exclude', 'a', '--exclude=b', 'c'])).toEqual(['a', 'b']);
    const [plain] = testsWithoutAPage(ROOT);
    const page = 'tests/a-test-without-a-page-says-so.law.test.ts';
    const out = join(dir, 'list.json');
    const list = (...args: string[]) => {
      execFileSync(
        process.execPath,
        [VITEST, 'list', '--filesOnly', `--json=${out}`, plain, page, ...args],
        { cwd: ROOT, env: env(), stdio: 'ignore' }
      );
      return (JSON.parse(readFileSync(out, 'utf8')) as { file: string }[])
        .map((t) => relative(ROOT, t.file))
        .sort();
    };
    expect(list()).toEqual([plain, page].sort());
    expect(list('--exclude', plain)).toEqual([page]);
    expect(list('--exclude', page)).toEqual([plain]);
  });
});
