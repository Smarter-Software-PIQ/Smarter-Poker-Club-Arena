/**
 * No tracked source file carries a line git wrote while merging (2026-12-26).
 * operations/ops-mac/setup.sh reached main with a leftover base marker (seven
 * pipes, the diff3 and zdiff3 style): the push check knew the other three
 * markers and not that one, nothing in CI looked, and the script could not run.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MARKER = '^(<{7} |[|]{7}( |$)|={7}$|>{7} )';

describe('no file carries a conflict marker', () => {
  it('finds none in any tracked source file', () => {
    // Prose may underline a heading with equals signs, so documents are left out.
    const r = spawnSync(
      'git',
      ['grep', '-nIE', MARKER, '--', '.', ':!docs/**', ':!*.md', ':!*.txt'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    // 1 is "no match"; 0 is a match; anything else means it could not look.
    expect(r.stdout).toBe('');
    expect(r.status, r.stderr).toBe(1);
  });

  it('the push check knows all four markers', () => {
    const found = /grep -nE '(\^\([^']*<{7} [^']*)' "\$f"/.exec(
      readFileSync('.husky/pre-push', 'utf8')
    );
    expect(found).not.toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'marker-'));
    try {
      const file = join(dir, 'f');
      const matches = (line: string) => {
        writeFileSync(file, `a\n${line}\nb\n`);
        return spawnSync('grep', ['-nE', found![1], file]).status === 0;
      };
      for (const line of [
        '<'.repeat(7) + ' HEAD',
        '|'.repeat(7) + ' d815b28',
        '|'.repeat(7),
        '='.repeat(7),
        '>'.repeat(7) + ' main',
      ])
        expect(matches(line), line).toBe(true);
      for (const line of ['='.repeat(64), 'a || b', '| a | b |'])
        expect(matches(line), line).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
