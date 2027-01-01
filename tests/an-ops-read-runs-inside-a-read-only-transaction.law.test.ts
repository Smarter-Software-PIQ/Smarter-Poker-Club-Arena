/**
 * AN OPS READ RUNS INSIDE A READ-ONLY TRANSACTION (2026-12-25). `psql -c "SET default_transaction_read_only = on; SELECT ..."`
 * looks read-only and is not: psql sends the string as ONE transaction, begun read-write before the SET is read, and the
 * setting only governs transactions that start later. The option guard's pull read production that way, and three tests
 * asked for exactly that text. Now the read has a transaction of its own, opened READ ONLY, and the old text is refused.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const OPS = join(ROOT, 'scripts', 'ops');
const SETS_A_DEFAULT = /\bset\s+(?:session\s+|local\s+)?default_transaction_read_only\b/i;
/** A psql -f file runs statement by statement, so a SET on a line of its own does govern the statements after it. */
const FILES_RUN_BY_STATEMENT = ['scripts/ops/union-pnl-evidence-prewarm.sql'];

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name === 'node_modules'
      ? []
      : e.isDirectory()
        ? filesUnder(join(dir, e.name))
        : /\.(sh|bash|zsh|mjs|cjs|js|mts|ts|py|sql)$/.test(e.name)
          ? [join(dir, e.name)]
          : []
  );
}

describe('an ops read runs inside a read-only transaction', () => {
  it('no script under scripts/ops sets the default in place of opening a read-only transaction', () => {
    const files = filesUnder(OPS);
    expect(files.length).toBeGreaterThan(100);
    const bad = files
      .filter((f) => SETS_A_DEFAULT.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1))
      .sort();
    expect(bad).toEqual(FILES_RUN_BY_STATEMENT);
    for (const f of FILES_RUN_BY_STATEMENT)
      for (const line of readFileSync(join(ROOT, f), 'utf8').split('\n'))
        if (SETS_A_DEFAULT.test(line)) expect(line).toBe('SET default_transaction_read_only = on;');
  });

  it('the pattern knows the old text in every form it was written in', () => {
    for (const s of [
      `-c "SET default_transaction_read_only = on; SET statement_timeout = '300s'; $1"`,
      '`SET default_transaction_read_only = on; ${sql}`',
      'set session default_transaction_read_only=on; select 1',
    ])
      expect(SETS_A_DEFAULT.test(s), s).toBe(true);
    // set when the connection starts, the default does govern its first transaction
    expect(SETS_A_DEFAULT.test("PGOPTIONS='-c default_transaction_read_only=on'")).toBe(false);
  });

  it("the option guard's read opens its transaction READ ONLY first, sends the SQL as given, and rolls back last", () => {
    const sh = readFileSync(join(OPS, 'horse-option-guard-replay.sh'), 'utf8');
    const q = sh.split('\n').filter((l) => l.startsWith('q() {'));
    expect(q).toHaveLength(1);
    const dir = mkdtempSync(join(tmpdir(), 'ro-'));
    try {
      const stub = join(dir, 'psql');
      writeFileSync(
        stub,
        '#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = -c ] && { echo "SQL<$2>"; shift; }; shift; done\n'
      );
      chmodSync(stub, 0o755);
      const r = spawnSync('bash', ['-c', `set -euo pipefail\n${q[0]}\nq "select 'a b' from t"`], {
        encoding: 'utf8',
        env: { ...process.env, GUARD_PSQL: stub },
      });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.trim().split('\n')).toEqual([
        'SQL<BEGIN READ ONLY>',
        "SQL<SET LOCAL statement_timeout = '300s'>",
        "SQL<select 'a b' from t>",
        'SQL<ROLLBACK>',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
