/**
 * A SERVER TEST THAT READS CLIENT SOURCE IS REGISTERED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Some tests in this suite read a file of the CLIENT tree (`<repo>/src/...`)
 * and assert something about its text. That is a legitimate way to pin a
 * contract that spans both trees, with one trap: the server suite runs only
 * when a pull request touches the server (`scripts/ci/classify-ci-changes.mjs`,
 * added 2026-08-23 because 78% of pull requests never do). A pull request
 * that changes only the client file never ran the server test that reads it.
 *
 * On 2026-12-06 that is exactly what happened. #12814 changed one line of
 * `src/services/TableService.ts`; every check on it was green;
 * `BombPotPersistenceSkipsNoopWrites.test.ts` in this suite, which read that
 * line, was not run. The next engine commit failed engine prequalification on
 * it, and so would every engine build after it: nothing could be certified for
 * the following cutover until the test was repaired by hand (#12828).
 *
 * The cause was not the test. It was that the list of "client files the
 * server suite reads" existed nowhere, so the classifier could not know.
 *
 * So the list now exists: `scripts/ci/server-tests-client-inputs.json`. The
 * classifier runs the server suite when a pull request changes a path on it.
 * This setup file is what keeps the list complete, by measurement and not by
 * anybody remembering: it watches every file and directory read a test makes,
 * and a read of client source that is not on the list fails that test with
 * the line to add.
 *
 * Record mode, for rebuilding the list from a whole run:
 *
 *   cd server && SERVER_TEST_CLIENT_READS_RECORD=/tmp/reads.jsonl npx vitest run
 *   node scripts/ci/server-tests-client-inputs.mjs --write /tmp/reads.jsonl
 *
 * In record mode nothing fails; every client read is appended to the file.
 *
 * THE READER IS ON THE LIST TOO (2026-12-25). Since that date a pull request
 * that changes a listed client file, and nothing else server-bound, runs only
 * the tests the list names for it (`listedClientServerTests` in the
 * classifier), not the whole suite. So the names are now load-bearing: a test
 * that reads a listed path without being named under it would be left out of
 * exactly the run that exists for it. That read fails here as well, with the
 * line to add.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// server/src/testing/<this file>  ->  <repo>
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const CLIENT_SRC = resolve(REPO_ROOT, 'src');
const MANIFEST_PATH = resolve(REPO_ROOT, 'scripts', 'ci', 'server-tests-client-inputs.json');
const RECORD_PATH = process.env.SERVER_TEST_CLIENT_READS_RECORD || '';

type Manifest = { files?: Record<string, string[]> };

const realReadFileSync = fs.readFileSync;
const realAppendFileSync = fs.appendFileSync;

function loadRegistered(): Record<string, string[]> {
  try {
    const manifest = JSON.parse(realReadFileSync(MANIFEST_PATH, 'utf8')) as Manifest;
    const files = manifest.files ?? {};
    return Object.fromEntries(
      Object.entries(files).map(([entry, readers]) => [
        entry,
        Array.isArray(readers) ? readers.filter((r) => typeof r === 'string') : [],
      ])
    );
  } catch {
    // An unreadable list registers nothing, so every client read is refused
    // and says so. It never reads as "everything is registered".
    return {};
  }
}

const registered = loadRegistered();

/** `src/services/X.ts` for a path inside the client tree, else null. */
function clientPath(target: unknown): string | null {
  let raw: string;
  if (typeof target === 'string') raw = target;
  else if (target instanceof URL) raw = fileURLToPath(target);
  else if (Buffer.isBuffer(target)) raw = target.toString();
  else return null;
  const absolute = resolve(raw);
  if (absolute !== CLIENT_SRC && !absolute.startsWith(CLIENT_SRC + sep)) return null;
  return relative(REPO_ROOT, absolute).split(sep).join('/');
}

/** The listed entries that cover `path`: the file itself, or a listed directory above it. */
function entriesCovering(path: string): string[] {
  return Object.keys(registered).filter((entry) =>
    entry.endsWith('/') ? path === entry.slice(0, -1) || path.startsWith(entry) : path === entry
  );
}

function currentTestFile(): string {
  const worker = (globalThis as { __vitest_worker__?: { filepath?: string } }).__vitest_worker__;
  const file = worker?.filepath;
  return file ? relative(REPO_ROOT, file).split(sep).join('/') : '<unknown test file>';
}

function observe(kind: 'file' | 'dir', target: unknown): void {
  const path = clientPath(target);
  if (path === null) return;
  const entry = kind === 'dir' ? `${path}/` : path;
  if (RECORD_PATH) {
    realAppendFileSync(RECORD_PATH, JSON.stringify({ test: currentTestFile(), entry }) + '\n');
    return;
  }
  const covering = entriesCovering(entry);
  const reader = currentTestFile();
  if (covering.some((listed) => registered[listed].includes(reader))) return;
  if (covering.length > 0) {
    throw new Error(
      [
        '',
        `${reader} reads a listed client path without being named as its reader:`,
        '',
        `  ${entry}`,
        '',
        'A pull request that changes only that client file runs the server tests',
        'the list names for it and no others, so this test would not run on the',
        'change that can break it. Add it to',
        'scripts/ci/server-tests-client-inputs.json, under "files":',
        '',
        `  "${covering[0]}": [..., "${reader}"]`,
        '',
        "or rebuild the whole list from a recorded run (see this file's header).",
        '',
      ].join('\n')
    );
  }
  throw new Error(
    [
      '',
      `${currentTestFile()} reads client source that is not registered:`,
      '',
      `  ${entry}`,
      '',
      'The server suite does not run on a pull request that changes only the',
      'client, so a client change could break this test with every check green',
      '(2026-12-06, #12814 -> #12828). Register the read so the classifier runs',
      'the server suite when that path changes. Add to',
      'scripts/ci/server-tests-client-inputs.json, under "files":',
      '',
      `  "${entry}": ["${currentTestFile()}"]`,
      '',
      "or rebuild the whole list from a recorded run (see this file's header).",
      '',
    ].join('\n')
  );
}

type AnyFn = (...args: unknown[]) => unknown;

function wrap(owner: Record<string, unknown>, name: string, kind: 'file' | 'dir'): void {
  const original = owner[name];
  if (typeof original !== 'function') return;
  owner[name] = function observed(this: unknown, ...args: unknown[]): unknown {
    observe(kind, args[0]);
    return (original as AnyFn).apply(this, args);
  };
}

const fsModule = fs as unknown as Record<string, unknown>;
const fsPromises = fs.promises as unknown as Record<string, unknown>;

wrap(fsModule, 'readFileSync', 'file');
wrap(fsModule, 'readFile', 'file');
wrap(fsModule, 'createReadStream', 'file');
wrap(fsModule, 'openSync', 'file');
wrap(fsModule, 'readdirSync', 'dir');
wrap(fsModule, 'readdir', 'dir');
wrap(fsPromises, 'readFile', 'file');
wrap(fsPromises, 'open', 'file');
wrap(fsPromises, 'readdir', 'dir');

// `import { readFileSync } from 'node:fs'` is a live binding of the builtin;
// this publishes the wrapped functions to it.
syncBuiltinESMExports();
