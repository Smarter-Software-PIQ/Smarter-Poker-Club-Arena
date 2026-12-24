/**
 * EVERY TEST THAT READS THE REPOSITORY IS KNOWN TO BE A READER (2026-12-24).
 *
 * A pull request that changes nothing under server/ runs only the engine tests
 * that read files outside it (repositoryReaders.ts, beside this file). This
 * setup file proves that set on every full run: a test that opens or lists
 * something outside server/ and is not in the set fails here, on the pull
 * request that wrote it, and is told the one comment to add. Without this a
 * new way of building a path would leave a test out of the set in silence, and
 * main would go red on somebody else's pull request.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { READER_MARK, repositoryReaders } from './repositoryReaders.js';

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPOSITORY = dirname(SERVER_ROOT);

/** The repository path of a target outside server/, else null. Installed packages do not count. */
function outside(target: unknown): string | null {
  let raw: string;
  if (typeof target === 'string') raw = target;
  else if (target instanceof URL && target.protocol === 'file:') raw = fileURLToPath(target);
  else if (Buffer.isBuffer(target)) raw = target.toString();
  else return null;
  const absolute = resolve(raw);
  if (!absolute.startsWith(REPOSITORY + sep)) return null;
  if (absolute === SERVER_ROOT || absolute.startsWith(SERVER_ROOT + sep)) return null;
  const path = relative(REPOSITORY, absolute).split(sep).join('/');
  return /(?:^|\/)node_modules(?:\/|$)/.test(path) ? null : path;
}

let known: boolean | undefined;
function currentTestIsKnown(file: string): boolean {
  known ??= repositoryReaders(SERVER_ROOT).isReader(file);
  return known;
}

let checking = false;
function observe(target: unknown): void {
  if (checking) return;
  const path = outside(target);
  if (path === null) return;
  const worker = (globalThis as { __vitest_worker__?: { filepath?: string } }).__vitest_worker__;
  if (!worker?.filepath) return;
  checking = true;
  try {
    if (currentTestIsKnown(worker.filepath)) return;
  } finally {
    checking = false;
  }
  throw new Error(
    [
      '',
      `${relative(REPOSITORY, worker.filepath)} reads a file outside server/:`,
      '',
      `  ${path}`,
      '',
      'A pull request that changes only that file runs just the engine tests known to read the',
      'repository, and this one is not known, so it would not run. Add this comment to the test:',
      '',
      `  // ${READER_MARK}`,
      '',
      '(server/src/testing/repositoryReaders.ts says how the others are found.)',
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

const READS = ['readFile', 'open', 'readdir', 'opendir', 'copyFile', 'cp'] as const;
const SYNC_READS = READS.map((name) => `${name}Sync`);
watch(fs, [...READS, ...SYNC_READS, 'createReadStream', 'existsSync']);
watch(fs.promises, READS);

// `import { readFileSync } from 'node:fs'` is a live binding of the builtin;
// this publishes the watched functions to it.
syncBuiltinESMExports();
