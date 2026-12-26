#!/usr/bin/env node
// The engine image emit must fit its bounded heap with room to spare.
//
// server/Dockerfile compiles the engine with one RUN line,
// `node --max-old-space-size=<bound> ./scripts/emit-engine.mjs --project tsconfig.emit.json`
// (until 2026-12-25: `... tsc --project tsconfig.emit.json`),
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
// 2026-12-25: the 100 MiB lasted nine days. main needed about 1,020 MiB and
// #14475 could not build. The program was never the need: one `tsc` program
// holds every source file until the last one is written, and this emit
// (noCheck, noResolve, isolatedModules) needs one file at a time. The image
// now emits in batches (server/scripts/emit-engine.mjs; same compiler, same
// bytes out) and finishes in under 200 MiB, whatever the engine's size. The
// ceiling stays 1024. What was missing was a word BEFORE the ceiling, so the
// check now runs the emit at EMIT_HEAP_WARN_MIB first: a pull request that
// needs more than that passes with a warning that says what to do, long
// before the ceiling refuses anybody's.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HEADROOM_MARGIN_MIB = 100;
export const EMIT_HEAP_CEILING_MIB = 1024;
/** Half the ceiling, and over twice what the batched emit needs (150 MiB on 2026-12-25). Above it: a warning, no refusal. */
export const EMIT_HEAP_WARN_MIB = 512;
/** The command the image runs after `node --max-old-space-size=<bound>`; the Dockerfile RUN line must be this one. */
export const EMIT_COMMAND = './scripts/emit-engine.mjs --project tsconfig.emit.json';

/** What to do when the emit needs more than it should: printed by the warning and by the refusal. */
export const WHAT_TO_DO = [
  'The need is one batch of files, not the engine, so find what made a batch large:',
  '(1) server/scripts/emit-engine.mjs no longer runs in batches, or EMIT_BATCH_SOURCE_BYTES grew: put it back;',
  '(2) one source file became very large (listed below): move its table to a JSON file read at start, or split it;',
  '(3) the project lost noCheck, noResolve or isolatedModules, so the emit asks the checker again.',
  'Do not raise EMIT_HEAP_CEILING_MIB or the Dockerfile heap.',
].join(' ');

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

/** Run the image's own emit at a heap limit. */
function emitAt(limit) {
  const outDir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'engine-emit-headroom-'));
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    [`--max-old-space-size=${limit}`, '--trace-gc', ...EMIT_COMMAND.split(' '), '--outDir', outDir],
    { cwd: server, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
  );
  rmSync(outDir, { recursive: true, force: true });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  return {
    ok: result.status === 0,
    exit: result.status ?? result.signal,
    peak: peakFromTraceGc(output),
    seconds: ((Date.now() - started) / 1000).toFixed(1),
    tail: output
      .split('\n')
      .filter((line) => !/^\[\d+:/.test(line) && !/^\s*\d+: 0x/.test(line))
      .slice(-25)
      .join('\n'),
  };
}

/** The verdict of the two runs: 'ok' (fits the warning limit), 'warn' (fits only the ceiling), 'fail'. Pure. */
export function verdictOf(atWarn, atCeiling) {
  if (atWarn.ok) return 'ok';
  return atCeiling?.ok ? 'warn' : 'fail';
}

function main() {
  const bound = boundFromDockerfile(readFileSync(join(server, 'Dockerfile'), 'utf8'));
  if (EMIT_HEAP_CEILING_MIB > bound - HEADROOM_MARGIN_MIB) {
    throw new Error(
      `EMIT_HEAP_CEILING_MIB ${EMIT_HEAP_CEILING_MIB} leaves less than ${HEADROOM_MARGIN_MIB} MiB under the ${bound} MiB compiler heap in server/Dockerfile`
    );
  }
  const low = emitAt(EMIT_HEAP_WARN_MIB);
  const high = low.ok ? undefined : emitAt(EMIT_HEAP_CEILING_MIB);
  const verdict = verdictOf(low, high);
  const run = high ?? low;
  const facts = `warning at ${EMIT_HEAP_WARN_MIB} MiB, fixed ceiling ${EMIT_HEAP_CEILING_MIB} MiB (Dockerfile compiler heap ${bound} MiB), observed peak heap ${run.peak.toFixed(0)} MiB, ${run.seconds} s`;
  if (verdict === 'ok') {
    console.log(`ENGINE_EMIT_HEAP_HEADROOM ok: ${facts}`);
    console.log(`ENGINE_EMIT_HEAP_PEAK_MIB=${run.peak.toFixed(0)}`);
    return;
  }
  const { total, files, largest } = largestProgramFiles(15);
  const program = [
    `Program: ${files} TypeScript files, ${total} syntax nodes. Largest by syntax nodes:`,
    ...largest.map((row) => `  ${String(row.nodes).padStart(8)}  ${row.file}`),
  ];
  if (verdict === 'warn') {
    const text = `the engine image emit needs more than ${EMIT_HEAP_WARN_MIB} MiB of heap (${facts}). Nothing is blocked yet; at ${EMIT_HEAP_CEILING_MIB} MiB every engine pull request is. ${WHAT_TO_DO}`;
    console.log(`ENGINE_EMIT_HEAP_HEADROOM warning: ${text}`);
    console.log(program.join('\n'));
    if (process.env.GITHUB_ACTIONS === 'true')
      console.log(`::warning title=The engine image emit is growing::${text}`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### The engine image emit is growing\n\n${text}\n`
      );
    return;
  }
  console.error(
    [
      `ENGINE_EMIT_HEAP_HEADROOM failed: the engine image emit (node ${EMIT_COMMAND}) did not finish inside ${EMIT_HEAP_CEILING_MIB} MiB of heap,`,
      `the fixed ceiling EMIT_HEAP_CEILING_MIB in scripts/ci/engine-emit-heap-headroom.mjs. ${facts}; exit ${run.exit}.`,
      WHAT_TO_DO,
      ...program,
      '--- last compiler output ---',
      run.tail,
    ].join('\n')
  );
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
