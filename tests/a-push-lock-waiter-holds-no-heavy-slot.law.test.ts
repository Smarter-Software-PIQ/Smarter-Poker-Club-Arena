/**
 * LAW: a push waiting for the clone push lock holds no heavy-job slot (2026-12-17).
 *
 * At 12:33 Chicago on 2026-12-17 `bash scripts/heavy-queue.sh status` showed seven RUNNING tickets on a
 * four-slot queue, and every one of their holders was idling in `push-lock.mjs wait-acquire`. Those pushes
 * came from branches cut before #13548 and ran their own copy of agent-push.sh, which takes the heavy slot
 * FIRST and the clone push lock second. The push that HELD the push lock runs current code (lock first,
 * slot second) and sat WAITING in the queue behind them. Lock order inverted across two script versions is
 * a deadlock: nothing pushed until the holder's CA_HEAVY_QUEUE_MAX_WAIT (45 min) ran out.
 *
 * The cure: a ticket whose holder is in `push-lock.mjs wait-acquire --pid <holder>` is IDLE. It does no
 * heavy work and cannot move until the lock does, so acquire never counts it ahead of a waiter or as a
 * running job for the load gate, and status shows it as IDLE. It is never reaped or signalled (its holder
 * is alive and inside its own limits). agent-push.sh keeps taking the push lock before the heavy slot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

vi.setConfig({ testTimeout: 60_000 });

const CLI = resolve('scripts/heavy-queue.sh');
const LIB = resolve('scripts/lib/heavy-queue.sh');
const AGENT_PUSH = resolve('scripts/agent-push.sh');

let dir: string;
let queue: string;
let waiters: string;
const kids: number[] = [];

const env = (extra: Record<string, string> = {}) => ({
  ...process.env,
  CA_HEAVY_QUEUE: 'on',
  CA_HEAVY_QUEUE_DIR: queue,
  CA_HEAVY_QUEUE_SLOTS: '1',
  CA_HEAVY_QUEUE_POLL: '0.1',
  CA_HEAVY_QUEUE_LOAD_CEILING: '0',
  CA_HEAVY_QUEUE_MEMORY_GUARD: 'off',
  CA_HEAVY_QUEUE_LEGACY_DIRS: '',
  CA_HEAVY_QUEUE_MAX_WAIT: '3',
  CA_HEAVY_QUEUE_LOCK_WAITERS_FILE: waiters,
  HQ_HELD_TICKET: '',
  ...extra,
});
const cli = (args: string[], extra: Record<string, string> = {}) =>
  spawnSync('bash', [CLI, ...args], { encoding: 'utf8', env: env(extra), cwd: dir });
const lib = (script: string, extra: Record<string, string> = {}) =>
  spawnSync('bash', ['-c', `. "${LIB}"; ${script}`], {
    encoding: 'utf8',
    env: env(extra),
    cwd: dir,
  });

const psField = (pid: number, field: string) =>
  spawnSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' })
    .stdout.trim()
    .replace(/\s+/g, ' ');

function bystander() {
  const p = spawn('sleep', ['120'], { stdio: 'ignore' });
  kids.push(p.pid!);
  return p.pid!;
}

/** A RUNNING ticket held by live `pid`, recorded exactly as hq_acquire records one. */
function runningTicket(n: number, pid: number) {
  mkdirSync(join(queue, 'tickets'), { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const name = String(n).padStart(12, '0');
  writeFileSync(
    join(queue, 'tickets', name),
    [
      `pid=${pid}`,
      `start=${psField(pid, 'lstart')}`,
      `label=agent-push old-order/${n}`,
      `cwd=${dir}`,
      `cmd=${psField(pid, 'command')}`,
      `enqueued=${now - 30}`,
      '',
    ].join('\n')
  );
  writeFileSync(join(queue, 'tickets', `${name}.run`), `${now - 20}\n`);
  writeFileSync(join(queue, 'seq'), `${n}\n`);
  return name;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hq-idle-law-'));
  queue = join(dir, 'queue');
  waiters = join(dir, 'waiters');
  writeFileSync(waiters, '');
});
afterEach(() => {
  for (const k of kids.splice(0)) {
    try {
      process.kill(k, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('a push waiting for the clone push lock holds no heavy-job slot', () => {
  it('control: a live RUNNING ticket that is not waiting for the lock still holds the only slot', () => {
    const pid = bystander();
    runningTicket(1, pid);
    const r = lib('hq_acquire "lock holder"; echo "STATE=$HQ_STATE"; hq_release');
    expect(r.stdout).toContain('STATE=timeout');
    expect(r.stderr).toContain('CA_HEAVY_QUEUE_MAX_WAIT');
  });

  it('a RUNNING ticket whose holder is in push-lock wait-acquire does not block the next job', () => {
    const pid = bystander();
    const name = runningTicket(1, pid);
    writeFileSync(waiters, `${pid}\n`);
    const t0 = Date.now();
    const r = lib('hq_acquire "lock holder"; echo "STATE=$HQ_STATE"; hq_release');
    expect(r.stdout).toContain('STATE=admitted');
    expect(Date.now() - t0).toBeLessThan(2_500);
    expect(r.stderr).not.toContain('CA_HEAVY_QUEUE_MAX_WAIT');
    // Idle is not stale: the ticket stays and its live holder is never signalled.
    expect(existsSync(join(queue, 'tickets', name))).toBe(true);
    expect(existsSync(join(queue, 'reaped.log'))).toBe(false);
    expect(psField(pid, 'stat')).not.toBe('');
  });

  it('status shows an idle ticket as IDLE, not RUNNING, and counts it apart', () => {
    const pid = bystander();
    runningTicket(1, pid);
    writeFileSync(waiters, `${pid}\n`);
    const s = cli(['status']);
    expect(s.stdout).toMatch(/\n\s+1\s+IDLE\s/);
    expect(s.stdout).toContain('waits for the clone push lock');
    expect(s.stdout).toContain('running 0, waiting 0, stale 0, idle on the push lock 1');
  });

  it('the real process scan finds the --pid of a live push-lock wait-acquire', async () => {
    const holder = 4_000_000 + Math.floor(Math.random() * 100_000);
    const p = spawn(
      'bash',
      [
        '-c',
        `exec -a "node /x/scripts/ops/push-lock.mjs wait-acquire --owner law --pid ${holder} --wait-seconds 60" sleep 30`,
      ],
      { stdio: 'ignore' }
    );
    kids.push(p.pid!);
    let out = '';
    for (let i = 0; i < 50 && !out.split('\n').includes(String(holder)); i++) {
      await new Promise((r) => setTimeout(r, 100));
      out = lib('hq_push_lock_waiters', { CA_HEAVY_QUEUE_LOCK_WAITERS_FILE: '' }).stdout;
    }
    expect(out.split('\n')).toContain(String(holder));
  });

  it('agent-push.sh no longer waits for the clone push lock at all, and holds no slot while it waits for the core gate (2026-12-25)', () => {
    // The idle rule above stays for checkouts older than 2026-12-25, which still wait in wait-acquire.
    const code = readFileSync(AGENT_PUSH, 'utf8')
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
    expect(code).not.toContain('wait-acquire');
    const gate = code.indexOf('node "$PUSH_LOCK_JS" wait-gate');
    const slot = code.indexOf('hq_acquire "agent-push');
    expect(gate).toBeGreaterThan(0);
    expect(slot).toBeGreaterThan(gate);
  });

  it('acquire and status both consult the push-lock waiters', () => {
    const libSrc = readFileSync(LIB, 'utf8');
    const acquire = libSrc.slice(
      libSrc.indexOf('hq_acquire() {'),
      libSrc.indexOf('hq_release() {')
    );
    expect(acquire).toContain('idle=$(hq_push_lock_waiters)');
    expect(acquire).toMatch(/elif hq_ticket_idle "\$other" "\$idle"; then/);
    expect(readFileSync(CLI, 'utf8')).toContain('hq_ticket_idle "$t" "$idle"');
  });
});
