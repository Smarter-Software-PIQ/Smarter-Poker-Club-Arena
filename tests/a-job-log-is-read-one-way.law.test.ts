/**
 * LAW: A JOB LOG IS READ ONE WAY (2026-12-30).
 *
 * The hosted runner's gh refuses a log's colour codes unless it is given a flag that the
 * Mac's gh does not know. Twice in November, and four times on December 30, a script read
 * logs the plain way: it worked where it was written and was blind where it ran.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ghApiText, ghApiTextLater } from '../scripts/ci/lib/gh-text.mjs';
import { github } from '../scripts/ci/pipeline-watch.mjs';

const ROOT = resolve(__dirname, '..');
const PATH = process.env.PATH;
const LOG = '\u001b[31mFAIL\u001b[39m tests/x.test.ts';
let folder = '';

/** A gh that behaves as the real one of its age does. */
function gh(age: 'hosted' | 'mac' | 'refusing') {
  folder = mkdtempSync(join(tmpdir(), 'gh-'));
  const body = {
    hosted: `case "$*" in *--allow-escape-sequences*) printf '%s' "$LOG";; *) echo 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' >&2; exit 1;; esac`,
    mac: `case "$*" in *--allow-escape-sequences*) echo 'unknown flag: --allow-escape-sequences' >&2; exit 1;; *) printf '%s' "$LOG";; esac`,
    refusing: `echo asked >> "${folder}/asked"; echo 'gh: Not Found (HTTP 404)' >&2; exit 1`,
  }[age];
  writeFileSync(join(folder, 'gh'), `#!/bin/sh\nLOG='${LOG}'\n${body}\n`);
  chmodSync(join(folder, 'gh'), 0o755);
  process.env.PATH = `${folder}${delimiter}${PATH}`;
}
afterEach(() => {
  process.env.PATH = PATH;
  rmSync(folder, { recursive: true, force: true });
});

describe('a job log is read one way', () => {
  it.each(['hosted', 'mac'] as const)('is read whole with the gh of the %s', async (age) => {
    gh(age);
    expect(ghApiText('repos/o/r/actions/jobs/1/logs')).toBe(LOG);
    expect(await ghApiTextLater('repos/o/r/actions/jobs/1/logs')).toBe(LOG);
    expect(await github.text('actions/jobs/1/logs'), 'the pipeline watch').toBe(LOG);
  });

  it('any other refusal is thrown and asked once', async () => {
    gh('refusing');
    expect(() => ghApiText('repos/o/r/actions/jobs/1/logs')).toThrow();
    await expect(ghApiTextLater('repos/o/r/actions/jobs/1/logs')).rejects.toThrow();
    expect(readFileSync(join(folder, 'asked'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('no script reads one the plain way', () => {
    const files = execFileSync(
      'git',
      ['ls-files', '--', 'scripts', '.github', 'server/scripts', 'operations'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }
    )
      .split('\n')
      .filter((path) => /\.(mjs|cjs|js|ts|py|sh|yml|yaml)$/.test(path))
      .filter((path) => !/\.test\.|(^|\/)(fixtures|qualification)\//.test(path));
    // The shared reader, a reader handed in that ends there, or a request that is not made by gh.
    const oneWay =
      /ghApiText(Later)?\(|\bapi\.text\(|\bapiText\(|\bgh_text\(|\bfetch\(|\brequest\(|\bread\(/;
    const plain = files.flatMap((path) => {
      let text: string;
      try {
        text = readFileSync(join(ROOT, path), 'utf8');
      } catch {
        return []; // left out of a sparse checkout; hosted CI has them all
      }
      return text
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/|#)/.test(line))
        .filter((line) => /actions\/jobs\/[^\s'"`]*.*\/logs\b/.test(line) && !oneWay.test(line))
        .map((line) => `${path}: ${line.trim().slice(0, 120)}`);
    });
    expect(plain, 'read it with scripts/ci/lib/gh-text.mjs').toEqual([]);
  });
});
