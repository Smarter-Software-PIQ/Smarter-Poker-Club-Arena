/**
 * LAW: A PUSH HOLDING THE CLONE PUSH LOCK NEVER WAITS FOR A HEAVY SLOT (2026-12-17, harden21).
 *
 * WHAT BROKE. #13548 made scripts/agent-push.sh take the clone push lock (scripts/ops/push-lock.mjs) before its
 * heavy-job slot (scripts/lib/heavy-queue.sh). Pushes from worktrees that had not merged it still took the slot
 * first and then waited for the lock. On 2026-12-17 the lock holder (agent/plo-lead21/determinism-inputs, from
 * 11:53 AM Chicago) waited in the heavy queue while every running slot was a push waiting for that lock: a cycle
 * that cleared only as each waiter ran out its 3600 s lock budget, and every waiter's line said only "waiting in
 * line behind N earlier pushes".
 *
 * THE LAW. (1) Two fake pushes with the real queue: B holds the lock and asks for a slot, A holds the only slot and
 * waits for the lock. B is admitted at once and both finish; with the admission switched off (the old behaviour)
 * the same two stall until the queue's wait budget. (2) At most one lock-holder admission at a time. (3)
 * agent-push asks for the lock-holder admission only after its own wait-acquire succeeded, and never inherits it.
 * (4) A waiter past the stale-hold bound names the holder, its pid and how long, and takes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formatLockOwner } from '../scripts/ops/drive-loss-lib.mjs';
import { runPushLock, staleHoldReason } from '../scripts/ops/push-lock.mjs';

vi.setConfig({ testTimeout: 60_000 });

const LIB = resolve('scripts/lib/heavy-queue.sh');
const AGENT_PUSH = resolve('scripts/agent-push.sh');
let dir: string;

const env = (extra: Record<string, string> = {}) => ({
  ...process.env,
  CA_HEAVY_QUEUE: 'on',
  CA_HEAVY_QUEUE_DIR: join(dir, 'queue'),
  CA_HEAVY_QUEUE_SLOTS: '1',
  CA_HEAVY_QUEUE_POLL: '0.1',
  CA_HEAVY_QUEUE_LOAD_CEILING: '0',
  CA_HEAVY_QUEUE_MEMORY_GUARD: 'off',
  CA_HEAVY_QUEUE_LEGACY_DIRS: '',
  CA_HEAVY_QUEUE_MAX_WAIT: '8',
  HQ_HELD_TICKET: '',
  HQ_LOCK_HOLDER: '',
  ...extra,
});

/** A fake push. order "lock-first": take the lock, then ask for a slot as the lock holder (today's agent-push).
 *  order "slot-first": take a slot, then wait for the lock (a checkout from before #13548). Writes timings. */
function fakePush(
  name: string,
  order: 'lock-first' | 'slot-first',
  extra: Record<string, string> = {}
) {
  const lock = join(dir, 'clone-push-lock');
  const log = join(dir, `${name}.log`);
  // Two children can start on opposite sides of a whole second. Keep elapsed
  // times for budgets, but use one append-only trace for cross-process order.
  const events = join(dir, 'events');
  const script = `
    . "${LIB}"
    t0=$(date +%s)
    note() {
      echo "${name}:$1" >> "${events}"
      echo "$1 $(( $(date +%s) - t0 ))" >> "${log}"
    }
    await_step() {
      local tries=0
      until grep -Fxq "$1" "${events}" 2>/dev/null; do
        tries=$((tries+1))
        if [ "$tries" -gt 300 ]; then note step_timeout; exit 10; fi
        sleep 0.05
      done
    }
    take_lock() { i=0; until mkdir "${lock}" 2>/dev/null; do sleep 0.1; i=$((i+1)); [ $i -gt 300 ] && { note lock_timeout; exit 9; }; done; note lock; }
    if [ "${order}" = lock-first ]; then
      take_lock
      await_step A:slot
      HQ_OWNER_PID=$$ HQ_LOCK_HOLDER=1 hq_acquire "agent-push ${name}"
      note "$HQ_STATE"
      note slot
    else
      await_step B:lock
      HQ_OWNER_PID=$$ hq_acquire "agent-push ${name}"
      note "$HQ_STATE"
      note slot
      take_lock
    fi
    sleep 1
    note pushed
    rmdir "${lock}"
    hq_release
    note done
  `;
  return spawn('bash', ['-c', script], { env: env(extra), cwd: dir, stdio: 'ignore' });
}
const done = (p: ReturnType<typeof spawn>) =>
  new Promise<number>((r) => p.on('exit', (c) => r(c ?? -1)));
const steps = (name: string) =>
  Object.fromEntries(
    (existsSync(join(dir, `${name}.log`)) ? readFileSync(join(dir, `${name}.log`), 'utf8') : '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split(' '))
      .map(([k, v]) => [k, Number(v)])
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'push-lock-slot-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('a push holding the clone push lock never waits for a heavy slot', () => {
  it('1. the cycle: B holds the lock, A holds the only slot; B is admitted at once and both finish', async () => {
    const b = fakePush('B', 'lock-first');
    const a = fakePush('A', 'slot-first');
    expect(await Promise.all([done(b), done(a)])).toEqual([0, 0]);
    const B = steps('B');
    const A = steps('A');
    expect(B.slot).toBeLessThanOrEqual(2); // admitted at once, not after the 8 s queue budget
    const events = readFileSync(join(dir, 'events'), 'utf8').trim().split('\n');
    // The order of cleanup after releasing the lock can vary independently.
    expect(events.filter((event) => !event.endsWith(':done'))).toEqual([
      'B:lock',
      'A:admitted',
      'A:slot',
      'B:admitted',
      'B:slot',
      'B:pushed',
      'A:lock',
      'A:pushed',
    ]);
    expect(A.done).toBeLessThanOrEqual(6);
  });

  it('1b. control: with the admission off (the old behaviour) the same two pushes stall until the wait budget', async () => {
    const b = fakePush('B', 'lock-first', { CA_HEAVY_QUEUE_LOCK_HOLDER_BYPASS: 'off' });
    const a = fakePush('A', 'slot-first', { CA_HEAVY_QUEUE_LOCK_HOLDER_BYPASS: 'off' });
    expect(await Promise.all([done(b), done(a)])).toEqual([0, 0]);
    expect(steps('B')).toHaveProperty('timeout');
    expect(steps('B').slot).toBeGreaterThanOrEqual(7); // held until CA_HEAVY_QUEUE_MAX_WAIT (8 s)
  });

  it('2. at most one lock-holder admission at a time: a second live one queues', () => {
    const r = spawnSync(
      'bash',
      [
        '-c',
        `. "${LIB}"; HQ_OWNER_PID=$$ HQ_LOCK_HOLDER=1 hq_acquire first; first=$HQ_STATE
         ( HQ_HELD_TICKET= CA_HEAVY_QUEUE_MAX_WAIT=2 HQ_OWNER_PID=$BASHPID HQ_LOCK_HOLDER=1 hq_acquire second 2>&1; echo "second=$HQ_STATE" )
         echo "first=$first"; hq_release`,
      ],
      { env: env(), cwd: dir, encoding: 'utf8' }
    );
    expect(r.stdout).toContain('first=admitted');
    expect(r.stdout).toContain('second=timeout');
  });

  it('3. agent-push asks for it only after its own wait-acquire succeeded, and never inherits it', () => {
    const src = readFileSync(AGENT_PUSH, 'utf8');
    const lib = readFileSync(LIB, 'utf8');
    const acquire = src.indexOf('owned node "$PUSH_LOCK_JS" wait-acquire');
    const held = src.indexOf('    PUSH_LOCK_HELD=1\n');
    const slot = src.indexOf('HQ_LOCK_HOLDER=${PUSH_LOCK_HELD:-0} hq_acquire "agent-push $BRANCH"');
    expect(acquire).toBeGreaterThan(0);
    expect(held).toBeGreaterThan(src.indexOf('exit 4', acquire)); // after the refusal branch
    expect(slot).toBeGreaterThan(held);
    expect(src).toMatch(/^PUSH_LOCK_HELD=$/m); // reset at start, never taken from the environment
    expect(src).toContain('--stale-seconds "${AGENT_PUSH_LOCK_STALE_SECONDS:-2700}"');
    expect(lib).toMatch(/^unset HQ_LOCK_HOLDER/m);
    // the only hq_acquire in agent-push is the one that passes the flag
    expect(src.match(/hq_acquire "/g)).toHaveLength(1);
  });

  it('4. a waiter past the stale-hold bound names the holder and how long, and takes nothing', () => {
    const owner = formatLockOwner({
      owner: 'agent-push.sh push of agent/x/determinism-inputs 24e282f9',
      pid: 4456,
      nowIso: '2026-12-17T17:53:08.534Z',
    });
    expect(staleHoldReason(owner, Date.parse('2026-12-17T18:30:00Z'), 2700)).toBeNull();
    const msg = staleHoldReason(owner, Date.parse('2026-12-17T18:40:00Z'), 2700)!;
    expect(msg).toMatch(
      /^STALE HOLD: .*determinism-inputs.* has held the clone push lock for 46 min, past the 45 min bound/
    );
    expect(msg).toContain('pid 4456');
    expect(msg).toContain('Nothing is taken or stolen here.');
    // through wait-acquire: the waiter's line says STALE HOLD and nothing is taken
    const CLONE_GIT = '/bootdisk/dev/club-arena/.git';
    const LOCK = `${CLONE_GIT}/ca-push-lock`;
    const paths = new Set<string>(['/', CLONE_GIT, LOCK]);
    const files = new Map<string, string>([[`${LOCK}/owner`, owner]]);
    const out: string[] = [];
    let clock = Date.parse('2026-12-17T18:40:00Z');
    const code = runPushLock(
      [
        'wait-acquire',
        '--owner',
        'agent-push.sh push of b sha',
        '--pid',
        '4242',
        '--branch',
        'b',
        '--head',
        'sha',
        '--wait-seconds',
        '30',
        '--stale-seconds',
        '2700',
      ],
      {
        gitCommonDir: () => CLONE_GIT,
        probe: { exists: (p: string) => paths.has(p), dev: () => 1, bootDev: 1 },
        mkdir: (d: string) => {
          if (paths.has(d)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
          paths.add(d);
        },
        mkdirp: (d: string) => void paths.add(d),
        listDir: (d: string) =>
          [...files.keys()].filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1)),
        removeFile: (f: string) => void files.delete(f),
        writeFile: (f: string, s: string) => void files.set(f, s),
        readFile: (f: string) => {
          if (!files.has(f)) throw new Error('ENOENT');
          return files.get(f) as string;
        },
        removeLock: (d: string) => {
          files.delete(`${d}/owner`);
          paths.delete(d);
        },
        pidAlive: (pid: number) => pid === 4456 || pid === 4242,
        worktreeGone: () => false,
        now: () => new Date(clock),
        stdout: (s: string) => out.push(s),
        sleep: (ms: number) => {
          clock += ms;
        },
      } as never
    );
    expect(code).toBe(1);
    expect(out.some((l) => l.includes('STALE HOLD:') && l.includes('pid 4456'))).toBe(true);
    expect(files.get(`${LOCK}/owner`)).toBe(owner); // not stolen
  });
});
