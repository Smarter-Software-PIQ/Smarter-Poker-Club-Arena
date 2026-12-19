/**
 * LAW: EVERY STANDBY SCRATCH-POSTGRES TEST USES A SHORT SOCKET DIRECTORY AND C LOCALE (2026-12-18).
 *
 * WHY IT BROKE. On the Ops Mac, agents run with TMPDIR inside their external SSD
 * worktree (/Volumes/SmarterWork/agent-work/extreme-capacity/club-arena/<tree>/tmp,
 * 85-100 bytes) and often without LC_ALL/LANG set. server/standby/test_lightning_eviction_invariants.py
 * passed `-k {workdir}` directly to `pg_ctl` and inherited an unset locale:
 *   1. macOS AF_UNIX sun_path caps socket paths at 104 bytes; appending
 *      `/.s.PGSQL.54320.lock` to the SSD TMPDIR exceeded 104 bytes and `pg_ctl`
 *      refused to bind.
 *   2. Homebrew PostgreSQL 17 on macOS aborts startup when neither LC_ALL nor
 *      LANG is set ("postmaster became multithreaded during startup").
 *
 * THE LAW. Every `server/standby/test_*.py` file that invokes `pg_ctl` must
 * guard its Unix socket directory to <= 100 bytes (`MAX_UNIX_SOCKET_PATH`),
 * never guess an ephemeral TCP port, pin `LC_ALL=C` / `LANG=C`, and append
 * `pg.log` on startup failure. Proven live with a >90-byte TMPDIR and stripped
 * locale variables.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const STANDBY = join(ROOT, 'server', 'standby');

describe('a standby Postgres test uses a short socket and C locale', () => {
  it('every server/standby/test_*.py that runs pg_ctl bounds its socket path and sets C locale', () => {
    const files = readdirSync(STANDBY).filter((f) => f.startsWith('test_') && f.endsWith('.py'));
    const pgFiles = files.filter((f) => readFileSync(join(STANDBY, f), 'utf8').includes('pg_ctl'));
    expect(pgFiles.length).toBeGreaterThanOrEqual(1);
    for (const f of pgFiles) {
      const text = readFileSync(join(STANDBY, f), 'utf8');
      expect(text, f).toContain('MAX_UNIX_SOCKET_PATH = 100');
      expect(text, f).toContain("'LC_ALL': 'C'");
      expect(text, f).toContain("'LANG': 'C'");
      expect(text, f).not.toMatch(/-k\s+\{workdir\}/);
      expect(text, f).not.toMatch(/36000\s*\+\s*\(os\.getpid\(\)|46000\s*\+\s*\(os\.getpid\(\)/);
    }
  });

  it('passes test_lightning_eviction_invariants.py even with a >95-byte TMPDIR and stripped locale', () => {
    const base = mkdtempSync(join(tmpdir(), 'standby-long-tmp-'));
    const longTmp = join(
      base,
      'deep-external-worktree-simulation-exceeding-macos-104-byte-af-unix-sun-path-limit-for-pg-ctl-socket'
    );
    mkdirSync(longTmp, { recursive: true });
    expect(longTmp.length).toBeGreaterThan(95);
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: longTmp };
      delete env.LC_ALL;
      delete env.LANG;
      delete env.LC_CTYPE;
      const out = spawnSync(
        'python3',
        ['-B', '-m', 'unittest', '-v', 'server/standby/test_lightning_eviction_invariants.py'],
        { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env }
      );
      expect(out.status, `${out.stdout}\n${out.stderr}`).toBe(0);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 65_000);
});
