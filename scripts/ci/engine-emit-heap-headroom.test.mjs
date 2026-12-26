import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EMIT_COMMAND,
  EMIT_HEAP_CEILING_MIB,
  HEADROOM_MARGIN_MIB,
  assertDockerfileRunsMeasuredEmit,
  boundFromDockerfile,
  peakFromTraceGc,
} from './engine-emit-heap-headroom.mjs';
import {
  BATCH_SOURCE_BYTES,
  batchesBySize,
  readEmitProject,
} from '../../server/src/build/emit-runtime.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('the Dockerfile heap is the one compiler RUN heap in server/Dockerfile, not the serving NODE_OPTIONS', () => {
  const dockerfile = readFileSync(join(root, 'server/Dockerfile'), 'utf8');
  const bound = boundFromDockerfile(dockerfile);
  assert.ok(Number.isInteger(bound) && bound > HEADROOM_MARGIN_MIB);
  assert.match(
    dockerfile,
    new RegExp(`^RUN .*--max-old-space-size=${bound} .*tsconfig\\.emit\\.json`, 'm')
  );
  assert.equal(assertDockerfileRunsMeasuredEmit(dockerfile), bound);
  assert.throws(() =>
    boundFromDockerfile('FROM x\nENV NODE_OPTIONS="--max-old-space-size=12288"\n')
  );
  assert.throws(() =>
    boundFromDockerfile(
      'RUN node --max-old-space-size=1024 a\nRUN node --max-old-space-size=2048 b\n'
    )
  );
  assert.equal(HEADROOM_MARGIN_MIB, 100);
});

test('the ceiling is fixed at 256 MiB, below the Dockerfile heap by at least the margin, whatever that heap is', () => {
  // A raised compiler heap (#11934) must not raise what the emit may need.
  // 2026-12-17: 256 (it was 1024) once the emit stopped growing with the program.
  assert.equal(EMIT_HEAP_CEILING_MIB, 256);
  const bound = boundFromDockerfile(readFileSync(join(root, 'server/Dockerfile'), 'utf8'));
  assert.ok(EMIT_HEAP_CEILING_MIB <= bound - HEADROOM_MARGIN_MIB);
});

test('the image compiles with the batched emit this check measures, never a whole-program tsc', () => {
  const dockerfile = readFileSync(join(root, 'server/Dockerfile'), 'utf8');
  assert.deepEqual(EMIT_COMMAND.slice(-3), ['src/build/emit-runtime.mjs', '--project', 'tsconfig.emit.json']);
  // The emitter ships in the context with the sources it compiles.
  assert.match(dockerfile, /^COPY src\/ \.\/src\/$/m);
  assert.doesNotMatch(dockerfile, /typescript\/bin\/tsc/);
  const tscLine = dockerfile.replace(
    /^RUN .*--max-old-space-size=.*$/m,
    'RUN ulimit -c 0 && node --max-old-space-size=384 ./node_modules/typescript/bin/tsc --project tsconfig.emit.json'
  );
  assert.throws(() => assertDockerfileRunsMeasuredEmit(tscLine), /must compile with exactly/);
  const otherFlags = dockerfile.replace('--single-threaded-gc ', '');
  assert.throws(() => assertDockerfileRunsMeasuredEmit(otherFlags), /must compile with exactly/);
});

test('a batch holds at most the source budget, a larger file alone, and every file once in order', () => {
  assert.equal(BATCH_SOURCE_BYTES, 1024 * 1024);
  const sizes = { a: 400, b: 400, c: 300, big: 5000, d: 100, e: 1000 };
  const batches = batchesBySize(Object.keys(sizes), (f) => sizes[f], 1000);
  assert.deepEqual(batches, [['a', 'b'], ['c'], ['big'], ['d'], ['e']]);
  assert.deepEqual(batches.flat(), Object.keys(sizes));
  assert.deepEqual(batchesBySize([], () => 1), []);
});

test('the batched emit refuses a project whose file output could depend on another file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'emit-runtime-refusal-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1;\n');
    const base = { noCheck: true, noResolve: true, isolatedModules: true, rootDir: './src', outDir: './dist', types: [] };
    writeFileSync(join(dir, 'ok.json'), JSON.stringify({ files: ['src/a.ts'], compilerOptions: base }));
    assert.equal(readEmitProject({ project: 'ok.json', cwd: dir }).options.isolatedModules, true);
    for (const [name, change, reason] of [
      ['no-isolated', { isolatedModules: false }, /must set isolatedModules/],
      ['no-resolve-off', { noResolve: false }, /must set noResolve/],
      ['checked', { noCheck: false }, /must set noCheck/],
      ['no-root', { rootDir: undefined }, /must fix rootDir/],
      ['declaration', { declaration: true }, /sets declaration/],
      ['out-file', { outFile: './all.js', module: 'amd' }, /sets outFile/],
    ]) {
      writeFileSync(join(dir, `${name}.json`), JSON.stringify({ files: ['src/a.ts'], compilerOptions: { ...base, ...change } }));
      assert.throws(() => readEmitProject({ project: `${name}.json`, cwd: dir }), reason, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the real emit project is one the batched emit accepts', () => {
  const parsed = readEmitProject({ cwd: join(root, 'server') });
  assert.ok(parsed.fileNames.length > 1000);
  assert.ok(parsed.fileNames.some((f) => f.endsWith('.json')));
});

test('the observed peak is the largest heap before a collection', () => {
  const trace = [
    '[1:0x1]   100 ms: Scavenge 12.5 (14.0) -> 11.9 (15.0) MB, 0.5 / 0.0 ms  (average mu = 1.000) allocation failure;',
    '[1:0x1]  9000 ms: Mark-Compact 873.4 (901.2) -> 790.1 (880.0) MB, pooled: 0 MB, 410.2 / 0.0 ms  (average mu = 0.4)',
    '[1:0x1]  9500 ms: Mark-Compact (reduce) 820.0 (850.0) -> 800.0 (840.0) MB, 300 ms',
  ].join('\n');
  assert.equal(peakFromTraceGc(trace), 873.4);
  assert.equal(peakFromTraceGc('no collections'), 0);
});

test('the runtime program is compiled as isolated modules, so the emit never consults the checker for constants', () => {
  // Without isolatedModules the noCheck emit type-checks every property access
  // to inline const enum values and keeps about 210 MiB of checker state.
  const runtime = JSON.parse(readFileSync(join(root, 'server/tsconfig.runtime.json'), 'utf8'));
  assert.equal(runtime.compilerOptions.isolatedModules, true);
  const emit = JSON.parse(readFileSync(join(root, 'server/tsconfig.emit.json'), 'utf8'));
  assert.equal(emit.extends, './tsconfig.runtime.json');
  assert.notEqual(emit.compilerOptions.isolatedModules, false);
});
