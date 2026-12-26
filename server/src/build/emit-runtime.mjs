#!/usr/bin/env node
// Emit the engine runtime (server/tsconfig.emit.json) with memory bounded by
// the largest source file, not by the whole program.
//
// Until 2026-12-17 the image build ran `tsc --project tsconfig.emit.json`,
// one program holding every runtime file's syntax tree (1,336 files, 3.1M
// nodes) until the last file was written. Its heap grew with the program: 512
// MiB was outgrown on 2026-10-09, 924 on 2026-12-16, and the 1152 MiB bound
// would have been outgrown in days. The emit project already sets noCheck,
// noResolve and (through tsconfig.runtime.json) isolatedModules, so the output
// of every file depends only on that file and the compiler options. This
// script therefore runs the SAME compiler with the SAME parsed options over
// the SAME root files, one small batch at a time, and lets each batch's
// program be collected before the next starts. It runs on one thread: the
// image builder is held to one CPU (server/scripts/build-engine-image.sh), so
// threads would only add CPU time. Its host is created without forced parent
// pointers, as tsc's is: the parser sets them, and forcing them walks every
// tree a second time (about 1 s of CPU on this program). Only the default library
// files, which every batch needs and which never change, are parsed once and
// shared. rootDir is fixed to ./src in server/tsconfig.json, so the output
// layout does not depend on which files share a program.
//
// The output is byte-identical to `tsc --project tsconfig.emit.json`:
// tests/operations/engine-build-resource-proof.py builds the real image and
// compares every file it ships with the full typechecked CI build, and
// scripts/ci/engine-emit-heap-headroom.mjs runs this script under a fixed heap
// ceiling, so a batch that regrows fails CI before it fails a release.
//
// It lives under server/src because it decides every byte of the image's
// dist: a change to it is a runtime change to every release matcher, source
// identity and Resource CI trigger that already covers server/src. It is not
// TypeScript, so it is not itself a root of any program.
//
// Usage: node src/build/emit-runtime.mjs [--project tsconfig.emit.json] [--outDir <dir>]
import { createRequire } from 'node:module';
import { statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Source bytes per program. One file larger than this is emitted alone, so
 * the heap a batch needs is bounded by max(largest file, this budget) plus the
 * shared library files. Changing it is a measured edit: see
 * scripts/ci/engine-emit-heap-headroom.mjs.
 */
export const BATCH_SOURCE_BYTES = 1024 * 1024;

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Group files, in their given order, into batches of at most `budget` source bytes. */
export function batchesBySize(files, sizeOf, budget = BATCH_SOURCE_BYTES) {
  const batches = [];
  let current = [];
  let bytes = 0;
  for (const file of files) {
    const size = sizeOf(file);
    if (current.length > 0 && bytes + size > budget) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(file);
    bytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function parseArgs(argv) {
  const args = { project: 'tsconfig.emit.json', outDir: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if ((flag === '--project' || flag === '-p') && argv[i + 1]) args.project = argv[++i];
    else if (flag === '--outDir' && argv[i + 1]) args.outDir = argv[++i];
    else throw new Error(`emit-runtime: unknown or incomplete argument ${flag}`);
  }
  return args;
}

function loadTypeScript() {
  return createRequire(join(serverRoot, 'package.json'))('typescript');
}

function formatHost(ts, cwd) {
  return {
    getCanonicalFileName: (f) => f,
    getCurrentDirectory: () => cwd,
    getNewLine: () => ts.sys.newLine,
  };
}

/** The emit project's parsed command line, refused unless every file's output depends only on that file. */
export function readEmitProject({ project = 'tsconfig.emit.json', outDir, cwd = serverRoot } = {}) {
  const ts = loadTypeScript();
  const format = formatHost(ts, cwd);
  const configPath = isAbsolute(project) ? project : join(cwd, project);
  const extend = outDir ? { outDir: resolve(cwd, outDir) } : {};
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, extend, {
    ...ts.sys,
    getCurrentDirectory: () => cwd,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.formatDiagnostic(d, format));
    },
  });
  if (parsed.errors.length > 0) throw new Error(ts.formatDiagnostics(parsed.errors, format));
  const options = parsed.options;
  // The batched emit is exact only because no file's output can depend on
  // another file. Refuse to run if the project stops guaranteeing that.
  for (const required of ['noCheck', 'noResolve', 'isolatedModules']) {
    if (options[required] !== true) {
      throw new Error(`emit-runtime: ${project} must set ${required}; without it a file's output can depend on other files`);
    }
  }
  if (!options.rootDir) {
    throw new Error(`emit-runtime: ${project} must fix rootDir so the output layout does not depend on the batch`);
  }
  for (const spanning of ['outFile', 'out', 'declaration', 'composite', 'incremental', 'emitDeclarationOnly']) {
    if (options[spanning]) {
      throw new Error(`emit-runtime: ${project} sets ${spanning}, whose output spans files`);
    }
  }
  return parsed;
}

function memoize(host, name) {
  const probe = host[name]?.bind(host);
  if (!probe) return;
  const known = new Map();
  host[name] = (path) => {
    if (!known.has(path)) known.set(path, probe(path));
    return known.get(path);
  };
}

/** Emit batches: the same compiler, options and root files as tsc, one program at a time. */
function emitBatches({ parsed, cwd, batches }) {
  const ts = loadTypeScript();
  const options = parsed.options;
  const host = ts.createCompilerHost(options);
  const readSourceFile = host.getSourceFile.bind(host);
  const libDir = dirname(host.getDefaultLibFileName(options));
  const shared = new Map();
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    if (!resolve(fileName).startsWith(libDir)) {
      return readSourceFile(fileName, languageVersion, onError, shouldCreate);
    }
    const key = `${fileName}\0${JSON.stringify(languageVersion)}`;
    let file = shared.get(key);
    if (!file) {
      file = readSourceFile(fileName, languageVersion, onError, shouldCreate);
      shared.set(key, file);
    }
    return file;
  };
  // Every program resolves the imports of its own files (noResolve keeps the
  // results but adds no files). tsc keeps one cache of those file-system
  // probes for its single program; keep one here for all batches, so a
  // package lookup made by every batch touches the disk once. The tree does
  // not change during the emit, so a remembered answer is the answer.
  memoize(host, 'fileExists');
  memoize(host, 'directoryExists');
  memoize(host, 'realpath');
  const readFile = host.readFile.bind(host);
  const packageJson = new Map();
  host.readFile = (fileName) => {
    if (!fileName.endsWith('/package.json')) return readFile(fileName);
    if (!packageJson.has(fileName)) packageJson.set(fileName, readFile(fileName));
    return packageJson.get(fileName);
  };
  const diagnostics = [];
  let emitted = 0;
  for (const rootNames of batches) {
    const program = ts.createProgram({
      rootNames,
      options,
      host,
      projectReferences: parsed.projectReferences,
      configFileParsingDiagnostics: parsed.errors,
    });
    // tsc --noCheck reports option and syntax errors and still emits; it
    // exits non-zero when any were found. Do the same.
    diagnostics.push(...program.getOptionsDiagnostics(), ...program.getSyntacticDiagnostics());
    const result = program.emit();
    diagnostics.push(...result.diagnostics);
    if (result.emitSkipped) {
      diagnostics.push({
        category: ts.DiagnosticCategory.Error,
        code: 0,
        file: undefined,
        start: undefined,
        length: undefined,
        messageText: `emit skipped for ${rootNames.length} file(s) starting at ${rootNames[0]}`,
      });
    }
    emitted += rootNames.length;
  }
  return {
    files: emitted,
    errors: diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error).length,
    text: ts.formatDiagnostics(diagnostics, formatHost(ts, cwd)),
  };
}

/** Emit the whole runtime: the root files in size-bounded batches, one program at a time. */
export function emitRuntime({ project = 'tsconfig.emit.json', outDir, cwd = serverRoot, log = () => {} } = {}) {
  const parsed = readEmitProject({ project, outDir, cwd });
  const batches = batchesBySize(parsed.fileNames, (f) => statSync(f).size);
  const result = emitBatches({ parsed, cwd, batches });
  if (result.files !== parsed.fileNames.length) {
    throw new Error(`emit-runtime: emitted ${result.files} of ${parsed.fileNames.length} root files`);
  }
  log(
    `emit-runtime: ${result.files} root files in ${batches.length} programs of at most ${BATCH_SOURCE_BYTES} source bytes (a larger file is emitted alone)`
  );
  return { ...result, programs: batches.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = emitRuntime({ ...parseArgs(process.argv.slice(2)), cwd: process.cwd(), log: (m) => console.log(m) });
  if (result.text) process.stderr.write(result.text);
  if (result.errors > 0) process.exitCode = 2;
}
