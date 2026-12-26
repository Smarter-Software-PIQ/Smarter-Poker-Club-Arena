/**
 * A LOCK HAS ONE WINNER (2026-12-25).
 *
 * The hosted machines moved to Ubuntu 26.04, whose mkdir is the Rust coreutils
 * one. When several callers race for the same folder it can answer 0 to more
 * than one of them (measured: 23 of 400 tries of four callers; GNU 0, macOS's
 * own mkdir is a different program). Three scripts used "mkdir answered 0" as
 * "the lock is mine". Two pushes then drew the same ticket, and
 * tests/a-light-push-never-waits-for-a-heavy-one.law.test.ts failed about one
 * hosted run in ten, one of them a client publish.
 *
 * The winner is now whoever creates a file inside the folder under noclobber,
 * which is open(O_EXCL) in the kernel. Every test here puts a mkdir on PATH
 * that ALWAYS says yes to an existing folder: the worst this can ever be.
 *
 * Registry: docs/laws.d/a-lock-has-one-winner.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

vi.setConfig({ testTimeout: 120_000 });

const ROOT = resolve(__dirname, '..');
const LIB = resolve(ROOT, 'scripts/lib/heavy-queue.sh');
const RESERVE = resolve(ROOT, 'scripts/reserve-migration-version.sh');
let dir: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'one-winner-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'mkdir'),
    '#!/bin/bash\n/bin/mkdir "$@" 2>/dev/null && exit 0\nfor a in "$@"; do [ -d "$a" ] && exit 0; done\nexit 1\n'
  );
  chmodSync(join(bin, 'mkdir'), 0o755);
  writeFileSync(join(dir, 'none'), '');
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    TMPDIR: dir,
    CA_HEAVY_QUEUE: 'on',
    CA_HEAVY_QUEUE_DIR: join(dir, 'queue'),
    CA_HEAVY_QUEUE_SLOTS: '20',
    CA_HEAVY_QUEUE_LOAD_CEILING: '0',
    CA_HEAVY_QUEUE_MEMORY_GUARD: 'off',
    CA_HEAVY_QUEUE_LEGACY_DIRS: '',
    CA_HEAVY_QUEUE_LOCK_WAITERS_FILE: join(dir, 'none'),
    HQ_HELD_TICKET: '',
    HQ_LOCK_HOLDER: '',
    HQ_CLASS: '',
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (script: string, args: string[] = [], extra: Record<string, string> = {}) =>
  new Promise<{ code: number | null; out: string; err: string }>((done, fail) => {
    const c = spawn('bash', ['-c', script, 'job', ...args], {
      cwd: ROOT,
      env: { ...env, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('error', fail);
    c.on('close', (code) => done({ code, out, err }));
  });

describe('a lock has one winner', () => {
  it('the shim really says yes twice (the control: without it these tests prove nothing)', () => {
    const r = spawnSync('bash', ['-c', `mkdir "${dir}/x" && mkdir "${dir}/x" && echo twice`], {
      env,
      encoding: 'utf8',
    });
    expect(r.stdout.trim()).toBe('twice');
  });

  it('eight pushes arriving together take eight different tickets', async () => {
    const r = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        run(`. "${LIB}"; HQ_OWNER_PID=$$ hq_acquire "agent-push $1"; echo "$HQ_STATE $HQ_TICKET"`, [
          String(i),
        ])
      )
    );
    const lines = r.map((x) => x.out.trim());
    expect(
      lines.every((l) => l.startsWith('admitted ')),
      r.map((x) => x.out + x.err).join('\n')
    ).toBe(true);
    expect(new Set(lines).size).toBe(8);
    expect(existsSync(join(dir, 'queue', 'mutex'))).toBe(false);
  });

  it('a mutex left by a job that died is taken over, with its owner file', async () => {
    const mutex = join(dir, 'queue', 'mutex');
    mkdirSync(mutex, { recursive: true });
    writeFileSync(join(mutex, 'owner'), '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(mutex, old, old);
    const r = await run(`. "${LIB}"; hq_acquire "agent-push after"; echo "$HQ_STATE"; hq_release`);
    expect(r.out.trim()).toBe('admitted');
    expect(existsSync(mutex)).toBe(false);
  });

  it('a mutex held by an older checkout (a bare folder) is still waited for', async () => {
    const mutex = join(dir, 'queue', 'mutex');
    mkdirSync(mutex, { recursive: true });
    // The real mkdir: the older checkout's machine tells the truth about an existing folder.
    const waiting = run(
      `. "${LIB}"; hq_acquire "agent-push new"; echo "$HQ_STATE"; hq_release`,
      [],
      { PATH: process.env.PATH ?? '' }
    );
    await new Promise((r) => setTimeout(r, 700));
    expect(existsSync(join(dir, 'queue', 'seq'))).toBe(false);
    rmSync(mutex, { recursive: true });
    expect((await waiting).out.trim()).toBe('admitted');
  });

  it('six agents reserving a migration together get six different versions', async () => {
    const at = join(ROOT, `.tmp-one-winner-${process.pid}`);
    mkdirSync(at);
    try {
      const r = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          run(`exec bash "${RESERVE}" "one_winner_probe_$1"`, [String.fromCharCode(97 + i)], {
            RESERVE_MIGRATION_SKIP_FETCH: '1',
            RESERVE_MIGRATION_DIR: relative(ROOT, at),
          })
        )
      );
      expect(
        r.map((x) => x.code),
        r.map((x) => x.err).join('\n')
      ).toEqual([0, 0, 0, 0, 0, 0]);
      const versions = readdirSync(at).map((f) => f.slice(0, 14));
      expect(versions).toHaveLength(6);
      expect(new Set(versions).size).toBe(6);
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  });

  it('no script takes a lock on the word of mkdir alone', () => {
    // Started by hand, one at a time, or on the owner's Mac, whose mkdir tells the truth. No new entries.
    const byHand = [
      'operations/ops-mac/git-maintenance-run.sh',
      'scripts/ops/human-horse-capture/host/preserve-window.sh',
      'scripts/ops/human-horse-capture/operator-lock.sh',
    ];
    const files = execFileSync('git', ['ls-files', '--', '*.sh', '.husky'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((f) => f && existsSync(join(ROOT, f)) && !byHand.includes(f));
    expect(files.length).toBeGreaterThan(50);
    const bare = /^[^#]*\b(?:if|elif|while|until)\b[ !({]*mkdir +(?!-p)["'$\w./]/;
    const claimed = /set -C;/;
    const found = files.flatMap((f) =>
      readFileSync(join(ROOT, f), 'utf8')
        .split('\n')
        .filter((l) => bare.test(l) && !claimed.test(l))
        .map((l) => `${f}: ${l.trim()}`)
    );
    expect(found, 'claim the folder: mkdir "$l" && (set -C; : > "$l/owner")').toEqual([]);
  });
});
