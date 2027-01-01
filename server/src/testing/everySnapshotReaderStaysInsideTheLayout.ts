/**
 * EVERY TEST THAT READS THE SWITCH SNAPSHOT STAYS INSIDE WHAT THE SWITCH TOOL LAYS OUT (2026-12-28).
 *
 * Before a Horse switch is written the tool runs every server test that reads docs/horse-option-switch-state.json in
 * a scratch folder that holds only some of the repository (scripts/ops/horse-option-switch-readers.mjs). On
 * 2026-12-24 #14035 gave one of those tests a read of supabase/migrations, which was not laid out. The test passed
 * in every suite, where the whole repository is there, and from then on the tool refused every switch to on or
 * shadow. Nobody saw it for four days, because nothing compared the two.
 *
 * This setup file does, on every server run: it watches each file and folder a snapshot reader opens, however the
 * path was built, and fails the reader when the path is not laid out, on the pull request that wrote it, naming the
 * reader and the folder. The list is scripts/ops/horse-option-switch-readers-layout.json, the same file the tool
 * lays out from. In the tool's own scratch folder the same watch runs, so a missing path is named there as well.
 *
 * WHERE IT STANDS DOWN. The Backup Engine's certificate runs engine tests in a container that holds server/ and
 * neither scripts/ nor docs/ (server/standby/qualify-tournament-freeze-fixes.py). There is no snapshot to read there
 * and no list to hold a reader to. On 2026-12-28 this file did not load there and every build was refused. It stands
 * down only when the snapshot AND all of scripts/ are absent. With either of them there, a missing file stops the run.
 * theSetupFilesLoadInTheCertificateContainer.law.test.ts runs every setup file in that container's layout.
 *
 * Not seen here: a file opened by a program the test starts, and a package installed only at the repository root.
 * theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts runs the whole step for real and covers those.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LAYOUT_FILE = 'scripts/ops/horse-option-switch-readers-layout.json';
const SNAPSHOT = 'docs/horse-option-switch-state.json';

const at = (path: string): string => resolve(REPOSITORY, path);
const standsDown = !fs.existsSync(at(SNAPSHOT)) && !fs.existsSync(at('scripts'));
if (!standsDown && !fs.existsSync(at(SNAPSHOT)))
  throw new Error(
    `${SNAPSHOT} is missing from a tree that holds scripts/: a reader of it cannot be judged`
  );
// Read before anything is watched. A list that cannot be read stops the run: it never means "everything is laid out".
const { laidOut, heavyDocs } = (
  standsDown ? { laidOut: [], heavyDocs: [] } : JSON.parse(fs.readFileSync(at(LAYOUT_FILE), 'utf8'))
) as { laidOut: string[]; heavyDocs: string[] };
// The selection the tool itself uses, from its own module, so the two cannot differ.
const selection = (
  standsDown
    ? null
    : await import(/* @vite-ignore */ pathToFileURL(at('scripts/ci/run-docs-readers.mjs')).href)
) as {
  readersOf(root: string, changedDocs: string[], tests: string[]): string[];
  docsLiterals(source: string): string[];
  declaredDocs(source: string): { reads: string[] };
};

const holds = (list: readonly string[], path: string): boolean =>
  list.some((entry) => path === entry || path.startsWith(`${entry}/`));

/** The repository path of a target outside server/, else null. Installed packages and git's own files do not count. */
function outside(target: unknown): string | null {
  let raw: string;
  if (typeof target === 'string') raw = target;
  else if (target instanceof URL && target.protocol === 'file:') raw = fileURLToPath(target);
  else if (Buffer.isBuffer(target)) raw = target.toString();
  else return null;
  const absolute = resolve(raw);
  if (!absolute.startsWith(REPOSITORY + sep)) return null;
  const path = relative(REPOSITORY, absolute).split(sep).join('/');
  if (path === 'server' || path.startsWith('server/')) return null;
  return /(?:^|\/)(?:node_modules|\.git)(?:\/|$)/.test(path) ? null : path;
}

/** The docs/ paths the current test names, when it is a snapshot reader; null when it is not one. */
let named: string[] | null | undefined;
function namedByReader(test: string): string[] | null {
  if (named !== undefined) return named;
  if (selection.readersOf(REPOSITORY, [SNAPSHOT], [test]).length === 0) return (named = null);
  const source = fs.readFileSync(resolve(REPOSITORY, test), 'utf8');
  return (named = [...selection.docsLiterals(source), ...selection.declaredDocs(source).reads]);
}

let checking = false;
function observe(target: unknown): void {
  if (checking) return;
  const path = outside(target);
  if (path === null) return;
  const worker = (globalThis as { __vitest_worker__?: { filepath?: string } }).__vitest_worker__;
  if (!worker?.filepath) return;
  const test = relative(REPOSITORY, worker.filepath).split(sep).join('/');
  checking = true;
  let docs: string[] | null;
  try {
    docs = namedByReader(test);
  } finally {
    checking = false;
  }
  if (docs === null) return;
  // a heavy docs folder is laid out only as far as a reader names it (docsPathsFor in the tool)
  if (holds(laidOut, path) && (!holds(heavyDocs, path) || holds(docs, path))) return;
  throw new Error(
    [
      '',
      `${test} reads the switch snapshot and opens a path the switch tool does not lay out:`,
      '',
      `  ${path}   (folder: ${path.split('/')[0]})`,
      '',
      'Before a Horse switch is written this test runs in a scratch folder without that path. It would fail',
      'there, and every switch to on or shadow would be refused. Add the folder to "laidOut" in',
      `${LAYOUT_FILE} (a heavy docs folder: name the path in the test).`,
      '',
    ].join('\n')
  );
}

type AnyFn = (...args: unknown[]) => unknown;
function watch(owner: object, names: readonly string[]): void {
  const functions = owner as Record<string, unknown>;
  for (const name of names) {
    const original = functions[name];
    if (typeof original !== 'function') continue;
    const observed = function (this: unknown, ...args: unknown[]): unknown {
      observe(args[0]);
      return (original as AnyFn).apply(this, args);
    };
    functions[name] = Object.assign(observed, original);
  }
}

const READS = [
  'readFile',
  'open',
  'readdir',
  'opendir',
  'copyFile',
  'cp',
  'stat',
  'lstat',
  'access',
  'realpath',
] as const;
if (!standsDown) {
  watch(fs, [...READS, ...READS.map((name) => `${name}Sync`), 'createReadStream', 'existsSync']);
  watch(fs.promises, READS);
  // `import { readFileSync } from 'node:fs'` is a live binding of the builtin; this publishes the watched functions to it.
  syncBuiltinESMExports();
}
