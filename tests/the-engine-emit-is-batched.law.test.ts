/**
 * LAW: the engine image is emitted in batches of files, and a batch writes exactly what one `tsc` program would.
 *
 * Why (2026-12-25, PLO lead-26 worker sweepH): `tsc --project tsconfig.emit.json` held the whole engine in memory until
 * its last file was written. It needed about 1,020 MiB of a fixed 1,024 MiB ceiling and grew with every engine line, so
 * the next engine pull request of any lane could fail its image build (#14475 did). server/scripts/emit-engine.mjs
 * emits the same project with the same compiler a batch at a time and needs under 200 MiB, whatever the engine's size.
 *
 *  1. The output is byte for byte that of one program, for a project with every shape whose emit could look across
 *     files: imported types without `type`, enums, const enums, re-exports, side-effect imports, JSON (this sample; the
 *     whole engine is compared on every engine change by tests/operations/engine-build-resource-proof.py).
 *  2. Batches keep the order, lose no file, and hold at most the limit unless one file alone is larger.
 *  3. It fails closed: a syntax error, no files, and a project whose files are not independent are refused.
 *  4. The engine's own project is independent file by file, so (1) holds for it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import {
  EMIT_BATCH_SOURCE_BYTES,
  batchesOf,
  emitProject,
  notFileByFile,
} from '../server/scripts/emit-engine.mjs';

const ROOT = resolve(__dirname, '..');
const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const SAMPLE: Record<string, string> = {
  'src/types.ts': `export interface Seat { id: number }\nexport type Chips = number;\nexport enum Street { Flop, Turn = 4 }\nexport const enum Mode { Cash = 1, Tourney }\nexport class Hand { constructor(readonly seat: Seat) {} }\n`,
  'src/table.json': `{ "a": [1, 2.50, -0], "b": { "c": "\u2550 é", "d": null } }\n`,
  'src/side.ts': `// a side effect only\n(globalThis as { x?: number }).x = 1;\n`,
  'src/reexport.ts': `export * from './types.js';\nexport { Street as S } from './types.js';\nexport type { Seat } from './types.js';\n`,
  'src/use.ts': `/** a comment */\nimport { Seat, Chips, Street, Mode, Hand } from './types.js';\nimport './side.js';\nimport table from './table.json' with { type: 'json' };\nimport type { Seat as T } from './reexport.js';\nexport const f = (s: Seat, c: Chips): T | null => (c > Street.Turn + Mode.Tourney ? new Hand(s).seat : null);\nexport const g = table.a?.[0] ?? \u0060\u2550\${Street[0]}\u0060;\nexport default class { #p = 1; static async *run(): AsyncGenerator<number> { yield 1; } get p() { return this.#p; } }\n`,
};
const OPTIONS = {
  target: 'ES2022',
  module: 'ESNext',
  moduleResolution: 'bundler',
  lib: ['ES2022'],
  rootDir: './src',
  outDir: './dist',
  resolveJsonModule: true,
  removeComments: true,
  isolatedModules: true,
  noCheck: true,
  noResolve: true,
  types: [] as string[],
};
function project(files = SAMPLE, options: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'emit-batched-'));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { ...OPTIONS, ...options },
      include: ['src/**/*'],
      files: Object.keys(files).filter((f) => f.endsWith('.json')),
    })
  );
  return join(dir, 'tsconfig.json');
}
const filesOf = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((f) => [f, readFileSync(join(dir, f), 'utf8')])
  );

describe('LAW: the engine emit is batched and writes what one program writes', () => {
  it('1. one file at a time, several at a time and tsc write the same bytes', () => {
    const p = project();
    const tsc = join(dirname(ts.getDefaultLibFilePath({})), 'tsc.js');
    const whole = spawnSync(process.execPath, [tsc, '--project', p], { encoding: 'utf8' });
    expect(whole.status, whole.stdout).toBe(0);
    const expected = filesOf(join(dirname(p), 'dist'));
    expect(Object.keys(expected)).toEqual([
      'reexport.js',
      'side.js',
      'table.json',
      'types.js',
      'use.js',
    ]);
    for (const batchBytes of [1, 300, EMIT_BATCH_SOURCE_BYTES]) {
      const outDir = join(dirname(p), `out-${batchBytes}`);
      const r = emitProject(ts, p, { outDir, batchBytes });
      expect(filesOf(outDir), `batches of ${batchBytes}`).toEqual(expected);
      expect(r.written).toBe(5);
      expect(r.batches).toBe(batchBytes === 1 ? 5 : batchBytes === 300 ? r.batches : 1);
    }
  });

  it('2. batches keep the order, lose nothing and hold the limit', () => {
    const size: Record<string, number> = { a: 4, b: 5, c: 30, d: 1, e: 9, f: 1 };
    const names = Object.keys(size);
    const b = batchesOf(names, (f: string) => size[f], 10);
    expect(b).toEqual([['a', 'b'], ['c'], ['d', 'e'], ['f']]);
    expect(b.flat()).toEqual(names);
    expect(batchesOf([], () => 1)).toEqual([]);
    // over this the need of a batch stops being small (512 MiB warns: scripts/ci/engine-emit-heap-headroom.mjs)
    expect(EMIT_BATCH_SOURCE_BYTES).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it('3. it refuses a syntax error, an empty project and files that depend on each other', () => {
    expect(() => emitProject(ts, project({ 'src/x.ts': 'export const = 1;\n' }))).toThrow(/TS1/);
    expect(() => emitProject(ts, project({}))).toThrow(/TS1800[23]/);
    for (const key of ['noCheck', 'noResolve', 'isolatedModules'])
      expect(() => emitProject(ts, project(SAMPLE, { [key]: false })), key).toThrow(key);
    expect(notFileByFile({ ...OPTIONS, declaration: true })).toMatch(/declaration/);
  });

  it("4. the engine's own emit project can be emitted file by file", () => {
    const parsed = ts.getParsedCommandLineOfConfigFile(
      join(ROOT, 'server/tsconfig.emit.json'),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (d) => {
          throw new Error(String(d.messageText));
        },
      } as ts.ParseConfigFileHost
    )!;
    expect(notFileByFile(parsed.options)).toBeNull();
    expect(parsed.fileNames.length).toBeGreaterThan(1000);
  });
});
