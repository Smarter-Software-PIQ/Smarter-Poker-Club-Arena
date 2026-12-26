#!/usr/bin/env node
// The engine image emit must fit its bounded heap with room to spare.
//
// server/Dockerfile compiles the engine with one RUN line,
// `node --max-old-space-size=<bound> ... src/build/emit-runtime.mjs --project
// tsconfig.emit.json` (until 2026-12-17: `tsc --project tsconfig.emit.json`),
// inside the bounded image builder. On 2026-11-24 main needed about 1001 MiB
// of that 1024 MiB bound and the next ~100 KB of engine source pushed the emit
// over it, so every engine pull request died in the release build. The cause
// was not the source: without isolatedModules the emit asked the checker for
// the constant value of every property access (const enum inlining), which
// type-checked those expressions and kept about 210 MiB of types and node
// links. tsconfig.runtime.json now sets isolatedModules and the emit needs
// about 790 MiB.
//
// This check runs the exact emit with a FIXED heap ceiling, EMIT_HEAP_CEILING_MIB
// (1024 MiB since 2026-12-16; 924 MiB, the original 1024 MiB compiler bound
// minus a 100 MiB margin, before that). The
// ceiling does not follow the Dockerfile: when release custody raises the
// compiler heap (#11934: 2048 MiB) the emit still fails here as soon as it
// grows past the ceiling, instead of being allowed to grow toward the new bound.
// Raising EMIT_HEAP_CEILING_MIB is a deliberate, reviewed edit of this file:
// first cut what the emit needs (the failure names the largest program files),
// and raise the ceiling only with a measured reason in the same pull request.
// It never exceeds the Dockerfile compiler heap minus the margin.
//
// 2026-12-16: the ceiling is 1024 MiB (it was 924) and the Dockerfile compiler
// heap is 1152 (it was 1024). Measured on main 33e864526fe with Node 22.23.3:
// the emit finishes at a 924 MiB limit and aborts at 922, so every engine
// pull request of the day had passed with under 2 MiB to spare, and the next
// one (a 600-line engine fix, #13500) needed 926 and could not merge. The cut
// was looked for first and is not there: of the program's 1,336 files only 57
// (382 KB of 30.5 MB of source, about 11 MiB of heap) are unreachable from
// index.ts, and most of those are the journal and corrective review tools
// that ops runs from dist. The program is the engine. The new ceiling keeps
// the 100 MiB margin under the new heap (1152 - 1024 = 128) and leaves about
// 100 MiB of growth before this check speaks again.
//
// 2026-12-17: the ceiling is 256 MiB and the Dockerfile compiler heap 384. The
// raise of the day before bought days, not a fix: the single tsc program held
// every runtime file's syntax tree until the last file was written, so its
// heap grew with the engine (924 MiB needed on 2026-12-16, 3.1M syntax nodes).
// The image now emits with server/src/build/emit-runtime.mjs, the same compiler
// and options over the same root files in batches of at most
// BATCH_SOURCE_BYTES of source, one program at a time, so the heap is bounded
// by the largest batch (the largest file, src/engine/HorseLogic.ts at 2.5 MB,
// is emitted alone) and not by the program. Measured on main 6bdce6a5e29 with
// Node 22.23.3 on 1,367 root files: tsc needs 924 MiB and peaks at 1,125 MiB
// RSS; the batched emit finishes at a 160 MiB limit, aborts at 144, holds 42
// to 78 MiB between batches whatever the count, and peaks at 526 MiB RSS at
// the 384 MiB image heap, in less CPU time than tsc (13.9 s against 14.8,
// medians of five alternating runs; the builder has one CPU). Its output tree
// is byte-identical to tsc's (2,708 files). The 256 MiB ceiling leaves about
// 96 MiB for a batch to regrow; when it does, cut the file the failure names
// (split the largest file) before raising anything. The observed peak printed
// below counts the whole heap, the 64 MiB semi-spaces included, so it reads
// above the old-space need; the ceiling is enforced by V8 on old space.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BATCH_SOURCE_BYTES } from '../../server/src/build/emit-runtime.mjs';

export const HEADROOM_MARGIN_MIB = 100;
export const EMIT_HEAP_CEILING_MIB = 256;
/**
 * Everything on the image's compile line after the heap flag. The check runs
 * exactly this, with the ceiling in place of the image heap.
 */
export const EMIT_COMMAND = [
  '--max-semi-space-size=64',
  '--single-threaded-gc',
  'src/build/emit-runtime.mjs',
  '--project',
  'tsconfig.emit.json',
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const server = join(root, 'server');

/** The compiler heap the image build grants: the only RUN line that sets one. */
export function boundFromDockerfile(text) {
  const heaps = [...text.matchAll(/^RUN .*--max-old-space-size=(\d+)/gm)].map((m) => Number(m[1]));
  if (heaps.length !== 1 || !Number.isInteger(heaps[0]) || heaps[0] <= 0) {
    throw new Error(
      `server/Dockerfile must size exactly one compiler RUN heap, found ${JSON.stringify(heaps)}`
    );
  }
  return heaps[0];
}

/** The image's compile line must be the emit this check measures, with only the heap differing. */
export function assertDockerfileRunsMeasuredEmit(text) {
  const bound = boundFromDockerfile(text);
  const expected = `RUN ulimit -c 0 && node --max-old-space-size=${bound} ${EMIT_COMMAND.join(' ')}`;
  const lines = text.split('\n').filter((line) => line.startsWith('RUN ') && line.includes('--max-old-space-size='));
  if (lines.length !== 1 || lines[0] !== expected) {
    throw new Error(
      `server/Dockerfile must compile with exactly \`${expected}\`, the emit scripts/ci/engine-emit-heap-headroom.mjs measures; found ${JSON.stringify(lines)}`
    );
  }
  return bound;
}

/** Largest pre-collection heap V8 reported in --trace-gc output, in MiB. */
export function peakFromTraceGc(text) {
  let peak = 0;
  for (const m of text.matchAll(
    /(?:Mark-Compact|Scavenge|Mark-sweep)[^\n]*?\s(\d+(?:\.\d+)?)\s*\(\d+(?:\.\d+)?\)\s*->/g
  )) {
    peak = Math.max(peak, Number(m[1]));
  }
  return peak;
}

function largestProgramFiles(count) {
  const require = createRequire(join(server, 'package.json'));
  const ts = require('typescript');
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(server, 'tsconfig.emit.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      },
    }
  );
  const rows = [];
  for (const file of parsed.fileNames) {
    if (!file.endsWith('.ts')) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.ES2022,
      false
    );
    let nodes = 0;
    const walk = (node) => {
      nodes += 1;
      ts.forEachChild(node, walk);
    };
    walk(source);
    rows.push({ file: relative(root, file), nodes });
  }
  const total = rows.reduce((sum, row) => sum + row.nodes, 0);
  return {
    total,
    files: rows.length,
    largest: rows.sort((a, b) => b.nodes - a.nodes).slice(0, count),
  };
}

function main() {
  const bound = assertDockerfileRunsMeasuredEmit(readFileSync(join(server, 'Dockerfile'), 'utf8'));
  if (EMIT_HEAP_CEILING_MIB > bound - HEADROOM_MARGIN_MIB) {
    throw new Error(
      `EMIT_HEAP_CEILING_MIB ${EMIT_HEAP_CEILING_MIB} leaves less than ${HEADROOM_MARGIN_MIB} MiB under the ${bound} MiB compiler heap in server/Dockerfile`
    );
  }
  const limit = EMIT_HEAP_CEILING_MIB;
  const outDir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'engine-emit-headroom-'));
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    [
      `--max-old-space-size=${limit}`,
      '--trace-gc',
      ...EMIT_COMMAND,
      '--outDir',
      outDir,
    ],
    { cwd: server, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
  );
  rmSync(outDir, { recursive: true, force: true });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const peak = peakFromTraceGc(output);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const facts = `fixed ceiling ${limit} MiB (Dockerfile compiler heap ${bound} MiB), observed peak heap ${peak.toFixed(0)} MiB, ${seconds} s`;
  const summary = /^emit-runtime: .*$/m.exec(output)?.[0];
  if (result.status === 0 && summary) {
    console.log(summary);
    console.log(`ENGINE_EMIT_HEAP_HEADROOM ok: ${facts}`);
    console.log(`ENGINE_EMIT_HEAP_PEAK_MIB=${peak.toFixed(0)}`);
    return;
  }
  const { total, files, largest } = largestProgramFiles(15);
  console.error(
    [
      `ENGINE_EMIT_HEAP_HEADROOM failed: the engine image emit (server/src/build/emit-runtime.mjs --project tsconfig.emit.json) did not finish inside ${limit} MiB of heap,`,
      `the fixed ceiling EMIT_HEAP_CEILING_MIB in scripts/ci/engine-emit-heap-headroom.mjs. ${facts}; exit ${result.status ?? result.signal}.`,
      `The emit holds one batch of at most ${BATCH_SOURCE_BYTES} source bytes (or one larger file alone) at a time, so the cause is the largest file or batch, not the size of the program: split the file named first below. Raising the ceiling is a deliberate, reviewed edit with a measured reason, and raising the Dockerfile heap is a release-control change.`,
      `Program: ${files} TypeScript files, ${total} syntax nodes. Largest by syntax nodes:`,
      ...largest.map((row) => `  ${String(row.nodes).padStart(8)}  ${row.file}`),
      '--- last compiler output ---',
      output
        .split('\n')
        .filter((line) => !/^\[\d+:/.test(line) && !/^\s*\d+: 0x/.test(line))
        .slice(-25)
        .join('\n'),
    ].join('\n')
  );
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
