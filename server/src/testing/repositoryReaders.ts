// ---------------------------------------------------------------------------
// WHICH ENGINE TESTS READ THE REPOSITORY OUTSIDE server/.
//
// Registry: docs/laws.d/a-database-change-runs-the-engine-tests-that-read-it.md
// Law:      tests/a-database-change-runs-the-engine-tests-that-read-it.law.test.ts
//
// WHY (2026-12-24). A pull request that changes one migration ran all 3,208
// engine test files on eight machines for 16 minutes each. Of the last 120
// merged pull requests, 52 ran them without changing one file under server/,
// and on half of all pull requests they were the last check to finish. A test
// that never opens a file outside server/ cannot notice such a change. The ones
// that do open one must run, so they have to be known exactly.
//
// THE SET IS DERIVED, NOT LISTED. A test file is a reader when its own code, or
// a test helper it imports, names a path outside server/, starts a process, or
// when anything it imports reaches a file outside server/. The rule is wide on
// purpose: a name that opens nothing costs seconds.
//
// THE SET IS PROVEN BY EVERY RUN. everyRepositoryReaderIsKnown.ts watches each
// file read in the suite and fails a test that opens a file outside server/
// without being in the set. Such a test adds one comment, @reads-repository,
// anywhere in the file. There is no shared list to edit.
//
// THE SWITCH. SERVER_TEST_SCOPE=repository-readers narrows server/vitest.config.ts
// to this set. Unset runs everything. Any other value is refused.
// ---------------------------------------------------------------------------
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export const SERVER_TEST_SCOPE_VARIABLE = 'SERVER_TEST_SCOPE';
export const READERS_SCOPE = 'repository-readers';
export const READER_MARK = '@reads-repository';

/** True when this process runs only the readers. An unknown value is refused. */
export function readersOnly(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[SERVER_TEST_SCOPE_VARIABLE];
  if (value === undefined || value === '') return false;
  if (value === READERS_SCOPE) return true;
  throw new Error(
    `${SERVER_TEST_SCOPE_VARIABLE} must be "${READERS_SCOPE}" or unset, got ${JSON.stringify(value)}`
  );
}

/** A comment that cites a path does not read it. */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

const NAMES_THE_REPOSITORY: readonly RegExp[] = [
  // Three levels up from server/src/<folder>/ is the repository.
  /(?:\.\.\/){3,}|(?:['"]\.\.['"]\s*,\s*){2,}['"]\.\.['"]/,
  /cwd\(\)\s*,\s*['"]\.\./,
  // The suite runs in server/, so this is the browser's source.
  /['"`]\.\.\/src\/|['"]\.\.['"]\s*,\s*['"]src['"]/,
  /supabase\/(?:migrations|components|accounting|functions|snapshots|config)|['"]supabase['"]\s*,/,
  /['"`/](?:scripts|docs|tests|infra|operations|\.github)[/'"]/,
  /REPO(?:SITORY)?_?ROOT|repo(?:sitory)?Root/i,
  // What a started program opens cannot be seen from here.
  /child_process/,
];

/** Test files and the helpers written for them. Engine source is not judged by the names it holds. */
const TEST_SIDE =
  /\.(?:test|spec|spots)\.|[\\/]testing[\\/]|fixture|harness|support|\.runtime\.|testutil|testkit|census/i;

const IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\(\s*|\bvi\.\w+\(\s*)['"](\.[^'"]+)['"]/g;

function resolveImport(from: string, specifier: string): string | null {
  const bare = resolve(dirname(from), specifier.replace(/\?.*$/, ''));
  for (const candidate of [
    bare,
    bare.replace(/\.js$/, '.ts'),
    bare.replace(/\.mjs$/, '.mts'),
    `${bare}.ts`,
    join(bare, 'index.ts'),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return null;
}

/** One answer per server directory; the sources read are kept, so a whole survey reads each file once. */
export function repositoryReaders(serverRoot: string): { isReader(testFile: string): boolean } {
  const inside = resolve(serverRoot) + sep;
  const files = new Map<string, { raw: string; named: boolean; imports: string[] }>();
  const read = (file: string) => {
    const known = files.get(file);
    if (known) return known;
    const raw = readFileSync(file, 'utf8');
    const code = withoutComments(raw);
    const imports = [...code.matchAll(IMPORT)]
      .map((match) => resolveImport(file, match[1]))
      .filter((path): path is string => path !== null);
    const facts = { raw, named: NAMES_THE_REPOSITORY.some((rule) => rule.test(code)), imports };
    files.set(file, facts);
    return facts;
  };
  return {
    isReader(testFile) {
      const start = resolve(serverRoot, testFile);
      if (read(start).raw.includes(READER_MARK)) return true;
      const seen = new Set([start]);
      const queue = [start];
      for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
        const { named, imports } = read(file);
        if (named && TEST_SIDE.test(file)) return true;
        for (const next of imports) {
          if (!next.startsWith(inside)) return true;
          if (seen.has(next) || !/\.[cm]?[jt]s$/.test(next)) continue;
          seen.add(next);
          queue.push(next);
        }
      }
      return false;
    },
  };
}

/** Every server test file, as server/vitest.config.ts includes them, relative to server/. */
export function serverTestFiles(serverRoot: string): string[] {
  const out: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
        continue;
      }
      const name = relative(serverRoot, path).split(sep).join('/');
      if (
        name.endsWith('.test.ts') ||
        (name.startsWith('src/testing/horseRegression/') && name.endsWith('.test.mjs'))
      )
        out.push(name);
    }
  };
  walk(join(serverRoot, 'src'));
  return out.sort();
}

/** The readers, relative to server/. */
export function repositoryReaderFiles(serverRoot: string): string[] {
  const readers = repositoryReaders(serverRoot);
  return serverTestFiles(serverRoot).filter((file) => readers.isReader(file));
}
