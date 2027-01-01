/**
 * LAW: A POSTGRESQL PROOF IS NEVER SKIPPED IN CI (2026-12-31).
 *
 * The CI runner moved to an image with PostgreSQL 18. Test files that listed
 * versions up to 16 or 17 found nothing, and skipped or returned early while their job stayed
 * green. Every optional PostgreSQL proof now asks tests/helpers/postgresBin.ts, which reads the
 * installed versions from the machine and fails in CI when there is none.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { postgresBin } from './helpers/postgresBin';

const TESTS = resolve(__dirname);
const machine = mkdtempSync(join(tmpdir(), 'pg-bin-law-'));
const roots = [{ dir: join(machine, 'postgresql'), version: /^(\d+)$/ }];
afterAll(() => rmSync(machine, { recursive: true, force: true }));

function install(major: number, tools = ['initdb', 'pg_ctl', 'psql', 'postgres']) {
  const bin = join(roots[0].dir, String(major), 'bin');
  mkdirSync(bin, { recursive: true });
  for (const tool of tools) {
    writeFileSync(join(bin, tool), '');
    chmodSync(join(bin, tool), 0o755);
  }
  return bin;
}

const optional =
  /skipIf\([^)]*\b(?:PG_?BIN|PG|bin|pgBin)\b|\b(?:PG_BIN|PG|pgBin)\s*\?\s*describe\b|if \(!?pgBin\)/;

describe('a PostgreSQL proof is never skipped in CI', () => {
  it('fails in CI when PostgreSQL is missing, and is optional elsewhere', () => {
    const nothing = { roots, plain: [] };
    expect(() => postgresBin({ ...nothing, env: { CI: 'true' } })).toThrow(/may not be skipped/);
    expect(postgresBin({ ...nothing, env: {} })).toBeNull();
  });

  it('finds a version nobody listed, and prefers the one production runs', () => {
    const half = install(20, ['initdb']);
    const next = install(18);
    const found = () => postgresBin({ roots, plain: [], env: { CI: 'true' } });
    expect(found()).toBe(next);
    const production = install(17);
    install(19);
    expect(found()).toBe(production);
    expect(found()).not.toBe(half);
    expect(postgresBin({ roots, plain: [], env: { PG_BIN: next } })).toBe(next);
  });

  it('every optional PostgreSQL proof asks the shared finder', () => {
    const files = readdirSync(TESTS, { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.test\.tsx?$/.test(file) && !file.includes('node_modules')
    );
    const offenders = files.filter((file) => {
      const source = readFileSync(join(TESTS, file), 'utf8');
      return optional.test(source) && !source.includes("helpers/postgresBin'");
    });
    expect(offenders).toEqual([]);
    expect(files.length).toBeGreaterThan(1000);
  });
});
