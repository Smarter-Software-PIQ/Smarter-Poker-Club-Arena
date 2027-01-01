/**
 * ONE COMMAND RESTAMPS EVERY PIN A REVIEWED CHANGE MOVED (2026-12-26).
 *
 * One line of ci.yml is recorded in a projection, nine bindings and a manifest,
 * and one of those bindings pins three others. Restamping by hand cost two failed
 * runs of twenty minutes in a morning: the checker did not read the manifest, and
 * a careless replace would have rewritten an old audit record.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const TOOL = resolve(__dirname, '../scripts/ci/restamp-source-bindings.py');
const REASON =
  'Reviewed exact diff: one line of the pinned source changes its wording; no command, assertion or input does.';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
let root: string;
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const write = (path: string, text: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const INNER = 'tests/fixtures/inner/source-binding.json';
const OUTER = 'tests/fixtures/outer/source-binding.json';
const MANIFEST = 'scripts/qualification/hosted.manifest.json';
const OLD = 'one\n';
const NEW = 'one, reworded\n';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pins-'));
  write('src/a.txt', OLD);
  write('src/b.txt', 'two\n');
  const history = { earlier: { reason: 'long ago', changes: [{ current: sha(OLD) }] } };
  const inner = json({
    files: {
      'src/a.txt': { bytes: OLD.length, sha256: sha(OLD) },
      'src/b.txt': { bytes: 4, sha256: sha('two\n') },
    },
    ...history,
  });
  write(INNER, inner);
  // Keeps its own compact shape: a restamp touches only the pin.
  write(
    OUTER,
    `{\n  "repository_files": {\n    "${INNER}": "${sha(inner)}"\n  },\n  "note": ["kept", "compact"]\n}\n`
  );
  write(MANIFEST, json({ files: { 'src/a.txt': { bytes: 4, sha256: sha(OLD) } }, ...history }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const restamp = (key = 'aRewording_20261226', reason = REASON) =>
  spawnSync('python3', [TOOL, '--root', root, '--key', key, '--reason', reason], {
    encoding: 'utf8',
  });

describe('one command restamps every pin', () => {
  it('follows a binding that pins a binding, and the manifest', () => {
    write('src/a.txt', NEW);
    const result = restamp();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Every pin holds. 3 restamped');
    for (const path of [INNER, MANIFEST])
      expect(JSON.parse(read(path)).files['src/a.txt']).toEqual({
        bytes: NEW.length,
        sha256: sha(NEW),
      });
    expect(JSON.parse(read(OUTER)).repository_files[INNER]).toBe(sha(read(INNER)));
  });

  it('records what moved and why, and leaves every earlier record alone', () => {
    write('src/a.txt', NEW);
    restamp();
    const inner = JSON.parse(read(INNER));
    expect(inner.earlier.changes[0].current).toBe(sha(OLD));
    expect(inner.aRewording_20261226).toMatchObject({
      reason: REASON,
      changes: [{ path: 'src/a.txt', previous: sha(OLD), current: sha(NEW), previousBytes: 4 }],
      financialRecertification: false,
      executionPerformed: false,
    });
    expect(inner.files['src/b.txt'].sha256).toBe(sha('two\n'));
    expect(read(OUTER)).toContain('"note": ["kept", "compact"]');
  });

  it('changes nothing when every pin holds', () => {
    const before = [INNER, OUTER, MANIFEST].map(read);
    expect(restamp().status).toBe(0);
    expect([INNER, OUTER, MANIFEST].map(read)).toEqual(before);
  });

  it('refuses an empty reason, a used name and a pinned file that is gone', () => {
    write('src/a.txt', NEW);
    expect(restamp('aRewording_20261226', 'updated').status).toBe(2);
    expect(restamp('earlier').status).toBe(2);
    rmSync(join(root, 'src/a.txt'));
    expect(restamp().status).toBe(1);
    expect(JSON.parse(read(INNER)).files['src/a.txt'].sha256).toBe(sha(OLD));
  });
});
