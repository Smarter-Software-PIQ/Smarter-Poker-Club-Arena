#!/usr/bin/env node
// Emit the engine image's JavaScript, a batch of files at a time.
//
//   node [--max-old-space-size=N] scripts/emit-engine.mjs --project tsconfig.emit.json [--outDir DIR]
//
// WHY NOT `tsc` (2026-12-25). `tsc --project tsconfig.emit.json` keeps every source file of the program, its text and
// its syntax tree, in memory until the last file is written. The emit needs none of that: the project says noCheck,
// noResolve and isolatedModules, so one file's JavaScript depends on that file alone. The whole program needed about
// 1,020 MiB of a 1,024 MiB ceiling and grew with every engine line, until any engine pull request could fail the image
// build. In batches the need is the largest batch, not the program: about a quarter of that, and it stays there.
//
// WHAT STAYS THE SAME. The same compiler, the same config, the same emitter (ts.createProgram + emit, which is what
// tsc runs); only how many files one program holds. Every emitted file is byte for byte what tsc writes: the hosted
// job "Engine Build Resource Containment" compares the image's dist with the full type-checked build on every engine
// change (tests/operations/engine-build-resource-proof.py), and tests/the-engine-emit-is-batched.law.test.ts does so
// on a sample here. The full type check stays where it was, in CI.
//
// IT FAILS CLOSED: a config error, a syntax error, an emit error, or a file of the project with no output written
// exits 1. A project that is not noCheck + noResolve + isolatedModules is refused, because then a file's output may
// depend on another file and a batch could write something else than tsc.
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** One batch holds files up to this many bytes of source; a larger file goes alone. */
export const EMIT_BATCH_SOURCE_BYTES = 1024 * 1024;

const server = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Files in their given order, cut into batches of at most `limit` bytes (a larger file is its own batch). Pure. */
export function batchesOf(files, sizeOf, limit = EMIT_BATCH_SOURCE_BYTES) {
  const out = [];
  let batch = [];
  let bytes = 0;
  for (const file of files) {
    const size = sizeOf(file);
    if (batch.length > 0 && bytes + size > limit) {
      out.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += size;
  }
  if (batch.length > 0) out.push(batch);
  return out;
}

/** Why a project cannot be emitted file by file, or null. Pure. */
export function notFileByFile(options) {
  for (const key of ['noCheck', 'noResolve', 'isolatedModules'])
    if (options[key] !== true) return `the project does not set ${key}: true`;
  for (const key of ['declaration', 'composite', 'incremental', 'outFile', 'noEmit'])
    if (options[key]) return `the project sets ${key}`;
  return null;
}

/** Emit `project`; returns { files, written, batches }. Throws with the compiler's own words on any problem. */
export function emitProject(ts, project, { outDir, batchBytes = EMIT_BATCH_SOURCE_BYTES } = {}) {
  const say = {
    getCanonicalFileName: (f) => f,
    getCurrentDirectory: () => server,
    getNewLine: () => '\n',
  };
  const refuse = (diagnostics) => {
    if (diagnostics.length > 0) throw new Error(ts.formatDiagnostics(diagnostics, say));
  };
  const parsed = ts.getParsedCommandLineOfConfigFile(project, outDir ? { outDir } : {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => refuse([d]),
  });
  refuse(parsed.errors);
  const why = notFileByFile(parsed.options);
  if (why) throw new Error(`${project}: ${why}, so its files cannot be emitted in batches`);
  if (parsed.fileNames.length === 0) throw new Error(`${project}: no files`);

  // the library declarations are the same for every batch: read them once
  const host = ts.createCompilerHost(parsed.options);
  const read = host.getSourceFile.bind(host);
  const libraries = dirname(ts.getDefaultLibFilePath(parsed.options));
  const library = new Map();
  host.getSourceFile = (file, ...rest) => {
    if (dirname(resolve(file)) !== resolve(libraries)) return read(file, ...rest);
    if (!library.has(file)) library.set(file, read(file, ...rest));
    return library.get(file);
  };
  const written = new Set();
  const write = host.writeFile.bind(host);
  host.writeFile = (file, ...rest) => {
    if (written.has(resolve(file))) throw new Error(`${file} was written twice`);
    written.add(resolve(file));
    write(file, ...rest);
  };

  const batches = batchesOf(parsed.fileNames, (f) => statSync(f).size, batchBytes);
  for (const rootNames of batches) {
    const program = ts.createProgram({ rootNames, options: parsed.options, host });
    refuse([
      ...program.getConfigFileParsingDiagnostics(),
      ...program.getOptionsDiagnostics(),
      ...program.getSyntacticDiagnostics(),
    ]);
    const result = program.emit();
    refuse(result.diagnostics);
    if (result.emitSkipped) throw new Error(`the compiler skipped a batch (${rootNames[0]} ...)`);
  }

  const missing = [];
  for (const file of parsed.fileNames) {
    if (/\.d\.[cm]?ts$/.test(file)) continue;
    for (const output of ts.getOutputFileNames(parsed, file, !ts.sys.useCaseSensitiveFileNames))
      if (!written.has(resolve(output)) || !existsSync(output)) missing.push(output);
  }
  if (missing.length > 0)
    throw new Error(
      `${missing.length} file(s) were not written: ${missing.slice(0, 5).join(', ')}`
    );
  return { files: parsed.fileNames.length, written: written.size, batches: batches.length };
}

function main(argv) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    return i < 0 ? undefined : argv[i + 1];
  };
  const project = value('--project');
  const known = new Set(['--project', '--outDir']);
  if (!project || argv.length % 2 !== 0 || argv.some((a, i) => i % 2 === 0 && !known.has(a)))
    throw new Error('usage: emit-engine.mjs --project <tsconfig> [--outDir <dir>]');
  const outDir = value('--outDir');
  const ts = createRequire(resolve(server, 'package.json'))('typescript');
  const started = Date.now();
  const r = emitProject(ts, resolve(project), { outDir: outDir && resolve(outDir) });
  console.log(
    `[emit-engine] ${r.written} files written from ${r.files} in ${r.batches} batches, ${((Date.now() - started) / 1000).toFixed(1)} s, peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[emit-engine] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
