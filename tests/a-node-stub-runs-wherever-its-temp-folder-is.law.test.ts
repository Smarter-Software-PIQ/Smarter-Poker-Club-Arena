/**
 * LAW: A NODE STUB A TEST WRITES RUNS WHEREVER ITS TEMP FOLDER IS (2026-12-18).
 *
 * Several tests put a fake `gh` or `git` on PATH: an extensionless file whose
 * first line is `#!<node>`. Node decides CommonJS or ES module for such a file
 * from the nearest package.json. Under CI's RUNNER_TEMP there is none, so
 * `require('node:fs')` works. With TMPDIR inside a clone (this repository's
 * package.json says "type": "module") the stub dies with "require is not
 * defined in ES module scope", and the code under test reports only its own
 * masked error ("Publisher verdict receipt download is unavailable or
 * malformed"): tests/unit/publisherProofHydration.test.ts failed that way on
 * 2026-12-18. `process.getBuiltinModule('node:fs')` works in both module kinds.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'fixtures' || name === '_archive') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) testFiles(path, out);
    else if (/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** A `#!${process.execPath}` stub whose body (the next few lines) calls require(. */
function stubUsesRequire(source: string): boolean {
  const lines = source.split('\n');
  return lines.some(
    (line, i) =>
      line.includes('#!${process.execPath}') && /\brequire\(/.test(lines.slice(i, i + 6).join('\n'))
  );
}

describe('a node stub runs wherever its temp folder is', () => {
  it('a getBuiltinModule stub runs inside an ES-module package; a require stub does not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'node-stub-law-'));
    try {
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
      const good = join(dir, 'good');
      const bad = join(dir, 'bad');
      writeFileSync(
        good,
        `#!${process.execPath}\nprocess.getBuiltinModule('node:fs');process.stdout.write('ok');\n`
      );
      writeFileSync(bad, `#!${process.execPath}\nrequire('node:fs');process.stdout.write('ok');\n`);
      chmodSync(good, 0o700);
      chmodSync(bad, 0o700);
      expect(spawnSync(good, { encoding: 'utf8' }).stdout).toBe('ok');
      expect(spawnSync(bad, { encoding: 'utf8' }).status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('no test writes a node stub that needs require', () => {
    const self = 'a-node-stub-runs-wherever-its-temp-folder-is.law.test.ts';
    const offenders = testFiles(join(ROOT, 'tests'))
      .filter((f) => !f.endsWith(self))
      .filter((f) => stubUsesRequire(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
