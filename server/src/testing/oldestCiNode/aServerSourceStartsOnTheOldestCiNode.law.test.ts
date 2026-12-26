/**
 * LAW: EVERY SERVER SOURCE STARTS ON THE OLDEST NODE THE HOSTED CHECKS RUN (node20fix, 2026-12-26;
 * docs/horse-root-causes.d/a-test-helper-ran-only-on-new-node.md).
 *
 * #14550 added a test helper with `import { registerHooks } from 'node:module'` (Node 22.15+). Its own pull request ran
 * the law that spawns it on Node 22 and was green. The step "A docs change runs the tests that read it" runs the same
 * law on Node 20 for a docs-only pull request, where that import is a SyntaxError: every pull request that changed
 * docs/horse-option-authority.d was refused from 4:18 AM Dec 26 until this fix. Nothing compared a source with the
 * oldest Node that will ever run it.
 *  1. No source under server/src imports from a built-in module a name, or a whole module, that the oldest Node lacks,
 *     or calls a static method it lacks. What that Node has is builtinExports.json, written by that Node itself.
 *  2. The reader sees the import that broke, renamed or re-exported, a missing module and a missing static method, and
 *     passes the ways that are safe (a namespace import and a feature test, a type, an old name).
 *  3. The list is the oldest Node's: its major is the lowest `node-version:` of every workflow, and on that Node the
 *     list equals what the running Node exports. (On a newer Node the second half cannot be asked; the lane's
 *     prove-candidate step server-node20 and any hosted Node 20 run ask it.)
 * What it cannot see is in oldestCiNode.ts. A source that must use a newer name asks for it on a namespace import and
 * falls back, as numberReadHook.mjs does.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OLDEST_NODE_EXPORTS, absentOnOldestNode, nodeMajorsOf } from './oldestCiNode.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..');
const WORKFLOWS = join(SRC, '..', '..', '.github', 'workflows');

/** A source that runs only where a newer Node is certain, and why. May only shrink: an entry with no finding fails. */
const NEWER_NODE_ONLY: Readonly<Record<string, string>> = {};

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(?:ts|mts|cts|mjs|cjs|js)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

describe('LAW: every server source starts on the oldest Node the hosted checks run', () => {
  it('1. no source under server/src names a built-in the oldest Node lacks', () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(1000);
    const found: Record<string, string[]> = {};
    for (const file of files) {
      const absent = absentOnOldestNode(file, readFileSync(file, 'utf8'));
      const name = relative(SRC, file).split('\\').join('/');
      if (NEWER_NODE_ONLY[name]) {
        expect(absent, `${name} no longer needs a newer Node: take it off the list`).not.toEqual(
          []
        );
        continue;
      }
      if (absent.length > 0) found[name] = absent.map((a) => `line ${a.line}: ${a.what}`);
    }
    expect(
      found,
      `Node ${OLDEST_NODE_EXPORTS.node} runs these in the hosted checks and does not have what they name. ` +
        'Import the module as a namespace, test for the name, and fall back (numberReadHook.mjs)'
    ).toEqual({});
  }, 120_000);

  it('2. it sees the import that broke on 2026-12-26, and passes the safe ways to ask', () => {
    const what = (source: string): string[] =>
      absentOnOldestNode('planted.mjs', source).map((a) => a.what);
    // numberReadHook.mjs line 11 as #14550 merged it
    expect(what(`import { registerHooks } from 'node:module';\nregisterHooks({});`)).toEqual([
      'node:module { registerHooks }',
    ]);
    expect(what(`import { createRequire, registerHooks as hooks } from 'module';`)).toEqual([
      'node:module { registerHooks }',
    ]);
    expect(what(`export { registerHooks } from 'node:module';`)).toEqual([
      'node:module { registerHooks }',
    ]);
    expect(what(`import { DatabaseSync } from 'node:sqlite';`)).toEqual([
      'node:sqlite (the whole module)',
    ]);
    expect(what(`const byGame = Object.groupBy(rows, (r) => r.game);`)).toEqual([
      'Object.groupBy()',
    ]);
    // safe: the fix's own shape, an old name, a type, a module that is not Node's, and a name in a comment or string
    expect(
      what(
        `import * as nodeModule from 'node:module';\nif (typeof nodeModule.registerHooks === 'function') nodeModule.registerHooks({});\nelse nodeModule.register('./loader.mjs', import.meta.url);`
      )
    ).toEqual([]);
    expect(
      what(
        `import { createRequire, register } from 'node:module';\nimport type { RegisterHooksOptions } from 'node:module';\nimport { test } from 'node:test';\nimport { registerHooks } from './own.js';\n// import { registerHooks } from 'node:module'\nconst s = "Object.groupBy(";`
      )
    ).toEqual([]);
  });

  it("3. the list is the oldest hosted Node's own", () => {
    const majors = readdirSync(WORKFLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .flatMap((f) => nodeMajorsOf(readFileSync(join(WORKFLOWS, f), 'utf8')));
    expect(majors.length).toBeGreaterThan(10);
    expect(
      Math.min(...majors),
      'the oldest Node of the workflows moved: write builtinExports.json again with it (writeBuiltinExports.mjs)'
    ).toBe(OLDEST_NODE_EXPORTS.major);
    expect(Number(OLDEST_NODE_EXPORTS.node.slice(1).split('.')[0])).toBe(OLDEST_NODE_EXPORTS.major);
    // a list taken from a newer Node would pass everything: it must not know the name that broke
    expect(OLDEST_NODE_EXPORTS.modules.module).toContain('register');
    expect(OLDEST_NODE_EXPORTS.modules.module).not.toContain('registerHooks');
    if (Number(process.versions.node.split('.')[0]) !== OLDEST_NODE_EXPORTS.major) return;
    // on the oldest Node itself: nothing the list names is missing here (a later patch release may add, never remove)
    // (require, not import(): vitest cannot import a built-in whose name it reads from a variable)
    const builtin = createRequire(import.meta.url);
    for (const [mod, names] of Object.entries(OLDEST_NODE_EXPORTS.modules)) {
      const live = Object.keys(builtin(`node:${mod}`) as Record<string, unknown>);
      expect(
        names.filter((n) => n !== 'default' && !live.includes(n)),
        `node:${mod}`
      ).toEqual([]);
    }
    for (const [call, present] of Object.entries(OLDEST_NODE_EXPORTS.staticCalls)) {
      const [owner, method] = call.split('.') as [string, string];
      const there =
        typeof (globalThis as Record<string, Record<string, unknown> | undefined>)[owner]?.[
          method
        ] === 'function';
      if (present) expect(there, call).toBe(true);
    }
  });
});
