/**
 * LAW: a heavy-job slot is never held forever, and a push-lock release never hangs a push (2026-12-17).
 *
 * On 2026-12-17 `bash scripts/heavy-queue.sh status` showed tickets 2158 and 2162 (`agent-push
 * fix/wq-ci-dr-push`, `agent-push fix/wq-rc-mig-ops`) RUNNING for about 4.9 days and holding two of the
 * Mac's four heavy-job slots while it reported "stale 0", so every other push queued behind them. Each
 * holder was a live `bash scripts/agent-push.sh` stuck in its exit path on a foreground, unbounded
 * `node <worktree>/scripts/ops/push-lock.mjs release` (one worktree had been deleted under it) while its
 * watcher looped once a second beside it. Two defects let that last for days:
 *   1. the release had no time limit and needed the worktree (bash cannot even run its TERM trap while a
 *      foreground child blocks);
 *   2. the queue's only staleness rule was "the holder pid is alive".
 * This law pins the cure: a running ticket past the maximum ticket age, or whose worktree is gone, is
 * stale (status counts it, acquire frees its slot, a positively identified holder tree is terminated and
 * every reap is logged); hung runs never enter the run-length history; the release is bounded and drops
 * the lock directly when the worktree is gone; and a push-lock waiter stops when its worktree is gone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formatLockOwner } from '../scripts/ops/drive-loss-lib.mjs';
import { runPushLock } from '../scripts/ops/push-lock.mjs';

vi.setConfig({ testTimeout: 60_000 });

const CLI = resolve('scripts/heavy-queue.sh');
const LIB = resolve('scripts/lib/heavy-queue.sh');
const AGENT_PUSH = resolve('scripts/agent-push.sh');

let dir: string;
let queue: string;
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
  CA_HEAVY_QUEUE_MAX_WAIT: '20',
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
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return !psField(pid, 'stat').includes('Z') && psField(pid, 'stat') !== '';
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) return false;
    await sleep(50);
  }
  return true;
};

/** A ticket held by `pid`, admitted `ageSeconds` ago, recorded exactly as hq_acquire records one. */
function ticket(
  n: number,
  pid: number,
  ageSeconds: number,
  opts: { cwd?: string; cmd?: string } = {}
) {
  mkdirSync(join(queue, 'tickets'), { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const name = String(n).padStart(12, '0');
  writeFileSync(
    join(queue, 'tickets', name),
    [
      `pid=${pid}`,
      `start=${psField(pid, 'lstart')}`,
      `label=agent-push fix/hung-${n}`,
      `cwd=${opts.cwd ?? dir}`,
      `cmd=${opts.cmd ?? psField(pid, 'command')}`,
      `enqueued=${now - ageSeconds}`,
      '',
    ].join('\n')
  );
  writeFileSync(join(queue, 'tickets', `${name}.run`), `${now - ageSeconds}\n`);
  writeFileSync(join(queue, 'seq'), `${n}\n`);
  return name;
}

/** A live process that is NOT a heavy-queue job (never signalled by a reap). */
function bystander() {
  const p = spawn('sleep', ['120'], { stdio: 'ignore' });
  kids.push(p.pid!);
  return p.pid!;
}

/**
 * A live stand-in for the hung push: a script named agent-push.sh whose shell blocks in a foreground child
 * (the wedged release) beside a once-a-second loop (the watcher), exactly the 2026-12-17 process shape.
 */
async function hungAgentPush() {
  const script = join(dir, 'agent-push.sh');
  const childPidFile = join(dir, 'child.pid');
  writeFileSync(
    script,
    `( while :; do sleep 1; done ) &\necho $! > "${childPidFile}.watcher"\nsleep 300 &\necho $! > "${childPidFile}"\nwait $!\n`
  );
  const p = spawn('bash', [script], { stdio: 'ignore', cwd: dir });
  kids.push(p.pid!);
  await waitFor(() => existsSync(childPidFile) && existsSync(`${childPidFile}.watcher`));
  await sleep(200);
  const child = Number(readFileSync(childPidFile, 'utf8'));
  const watcher = Number(readFileSync(`${childPidFile}.watcher`, 'utf8'));
  kids.push(child, watcher);
  return { pid: p.pid!, child, watcher };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hq-law-'));
  queue = join(dir, 'queue');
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

describe('a heavy-job slot is never held forever', () => {
  it('a ticket older than the maximum age with a LIVE pid is stale: status counts it and acquire takes the slot', () => {
    const pid = bystander();
    ticket(1, pid, 60);
    const status = cli(['status'], { CA_HEAVY_QUEUE_MAX_AGE: '30' });
    expect(status.stdout).toMatch(/STALE/);
    expect(status.stdout).toContain('over the 30s maximum ticket age');
    expect(status.stdout).toContain('running 0, waiting 0, stale 1');

    const t0 = Date.now();
    const r = cli(['run', '--', 'echo', 'ran'], { CA_HEAVY_QUEUE_MAX_AGE: '30' });
    expect(r.stdout).toBe('ran\n');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(r.stderr).toContain('recovered a stale slot: ticket 000000000001');
    expect(r.stderr).not.toContain('CA_HEAVY_QUEUE_MAX_WAIT');
    // `sleep` is not a heavy-queue job: never signalled, and the log says so.
    expect(r.stderr).toContain('was left running (not positively identified as a heavy-queue job)');
    expect(alive(pid)).toBe(true);
    expect(readdirSync(join(queue, 'tickets'))).toEqual([]);
    expect(readFileSync(join(queue, 'reaped.log'), 'utf8')).toMatch(
      /ticket=000000000001 pid=\d+ label=agent-push fix\/hung-1 reason=is stale: it has held the slot \d+s, over the 30s/
    );
  });

  it('a ticket whose worktree no longer exists is stale even with a live pid and a fresh age', () => {
    const pid = bystander();
    ticket(1, pid, 1, { cwd: join(dir, 'deleted-worktree') });
    const status = cli(['status']);
    expect(status.stdout).toContain('its worktree');
    expect(status.stdout).toContain('stale 1');
    const r = cli(['run', '--', 'true']);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('no longer exists');
  });

  it('reaping a positively identified hung push terminates its whole tree (shell, blocked child, watcher loop) and logs it', async () => {
    const hung = await hungAgentPush();
    ticket(7, hung.pid, 3600);
    const r = cli(['status', '--prune'], { CA_HEAVY_QUEUE_MAX_AGE: '60' });
    expect(r.stdout).toContain('REMOVED');
    expect(r.stderr).toContain(`terminated its process tree (pid ${hung.pid})`);
    expect(
      await waitFor(() => !alive(hung.pid) && !alive(hung.child) && !alive(hung.watcher))
    ).toBe(true);
    expect(readFileSync(join(queue, 'reaped.log'), 'utf8')).toContain(
      'terminated its process tree'
    );
  });

  it('a recorded command line that no longer matches is never signalled', async () => {
    const hung = await hungAgentPush();
    ticket(8, hung.pid, 3600, { cmd: 'bash scripts/agent-push.sh --some-other-run' });
    const r = cli(['status', '--prune'], { CA_HEAVY_QUEUE_MAX_AGE: '60' });
    expect(r.stderr).toContain('was left running');
    expect(alive(hung.pid)).toBe(true);
  });

  it('a healthy running ticket inside the bound still holds its slot', () => {
    const pid = bystander();
    ticket(1, pid, 5);
    const r = cli(['run', '--', 'echo', 'ran'], {
      CA_HEAVY_QUEUE_MAX_AGE: '3600',
      CA_HEAVY_QUEUE_MAX_WAIT: '1',
    });
    expect(r.stderr).toContain('waiting for a heavy-job slot');
    expect(readdirSync(join(queue, 'tickets'))).toContain('000000000001');
  });

  it('the default bound is max(7200, 10 x median run), hangs never count as typical, and a hung run is never recorded', () => {
    expect(lib(`hq_max_age "${queue}"`, { CA_HEAVY_QUEUE_MAX_AGE: '' }).stdout.trim()).toBe('7200');
    mkdirSync(queue, { recursive: true });
    writeFileSync(join(queue, 'history'), '900\n1000\n1100\n');
    expect(lib(`hq_max_age "${queue}"`, { CA_HEAVY_QUEUE_MAX_AGE: '' }).stdout.trim()).toBe(
      '10000'
    );
    // The two 4.9-day hangs of 2026-12-17 are ignored by the median.
    writeFileSync(join(queue, 'history'), '200\n300\n423737\n425314\n425314\n');
    // (lower median of 200 and 300; with them counted it would be 423737)
    expect(lib(`hq_typical_run "${queue}"`).stdout.trim()).toBe('200');
    writeFileSync(join(queue, 'history'), '');
    mkdirSync(join(queue, 'tickets'), { recursive: true });
    const t = join(queue, 'tickets', '000000000009');
    writeFileSync(`${t}.run`, `${Math.floor(Date.now() / 1000) - 500}\n`);
    lib(`hq_record_run "${t}"`, { CA_HEAVY_QUEUE_MAX_AGE: '100' });
    expect(readFileSync(join(queue, 'history'), 'utf8')).toBe('');
    lib(`hq_record_run "${t}"`, { CA_HEAVY_QUEUE_MAX_AGE: '1000' });
    expect(readFileSync(join(queue, 'history'), 'utf8').trim()).toMatch(/^50\d$/);
  });

  it('every acquire records the holder command line it will be identified by', () => {
    const r = lib(`HQ_OWNER_PID=$$ hq_acquire x; cat "$HQ_TICKET"; hq_release`);
    expect(r.stdout).toMatch(/^cmd=.+/m);
    expect(r.stdout).toMatch(/^cwd=/m);
  });
});

/** The release functions of scripts/agent-push.sh, run alone. */
function releaseHarness(
  vars: Record<string, string>,
  call: string,
  extra: Record<string, string> = {}
) {
  const src = readFileSync(AGENT_PUSH, 'utf8');
  const from = src.indexOf('push_lock_drop_direct() {');
  const to = src.indexOf('release_push_lock() {');
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  const assigns = Object.entries(vars)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join('\n');
  const script = `say() { printf '[agent-push] %s\\n' "$*" >&2; }\n${assigns}\n${src.slice(from, to)}\n${call}\necho "rc=$?"`;
  return spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, ...extra },
    timeout: 30_000,
  });
}

describe('a push-lock release never hangs a push', () => {
  it('a release that blocks is terminated within AGENT_PUSH_LOCK_RELEASE_SECONDS and the lock is dropped directly', () => {
    const common = join(dir, 'clone.git');
    mkdirSync(join(common, 'ca-push-lock'), { recursive: true });
    writeFileSync(
      join(common, 'ca-push-lock', 'owner'),
      formatLockOwner({
        owner: 'agent-push.sh push of b sha',
        pid: 4242,
        nowIso: '2026-12-17T16:00:00Z',
      })
    );
    const hang = join(dir, 'hang.mjs');
    writeFileSync(hang, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600000);\n');
    const t0 = Date.now();
    const r = releaseHarness(
      { PUSH_LOCK_JS: hang, PUSH_LOCK_COMMON: common, PUSH_LOCK_TREE: dir },
      'push_lock_release_bounded 4242',
      { AGENT_PUSH_LOCK_RELEASE_SECONDS: '1' }
    );
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(r.stderr).toContain('did not finish within 1s');
    expect(existsSync(join(common, 'ca-push-lock'))).toBe(false);
  });

  it('with the worktree gone the release exits at once without node and drops only this pid lock', () => {
    const common = join(dir, 'clone.git');
    mkdirSync(join(common, 'ca-push-lock'), { recursive: true });
    const lockOf = (pid: number) =>
      writeFileSync(
        join(common, 'ca-push-lock', 'owner'),
        formatLockOwner({
          owner: 'agent-push.sh push of b sha',
          pid,
          nowIso: '2026-12-17T16:00:00Z',
        })
      );
    lockOf(5555);
    const vars = {
      PUSH_LOCK_JS: join(dir, 'gone', 'scripts', 'ops', 'push-lock.mjs'),
      PUSH_LOCK_COMMON: common,
      PUSH_LOCK_TREE: join(dir, 'gone'),
    };
    // Another pid's lock is never touched.
    let r = releaseHarness(vars, 'push_lock_release_bounded 4242');
    expect(r.stdout).toContain('rc=1');
    expect(existsSync(join(common, 'ca-push-lock', 'owner'))).toBe(true);
    lockOf(4242);
    const t0 = Date.now();
    r = releaseHarness(vars, 'push_lock_release_bounded 4242');
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(r.stdout).toContain('rc=0');
    expect(existsSync(join(common, 'ca-push-lock'))).toBe(false);
  });

  it('every release path in agent-push.sh goes through the bounded release; no bare node release remains', () => {
    const src = readFileSync(AGENT_PUSH, 'utf8');
    const bare = src
      .split('\n')
      .filter(
        (l) => /push-lock\.mjs"? release|PUSH_LOCK_JS" release/.test(l) && !l.trim().startsWith('#')
      )
      .filter(
        (l) =>
          !/exec node "\$PUSH_LOCK_JS" release|node "\$PUSH_LOCK_JS" release --pid "\$pid" <\/dev\/null >&2 &/.test(
            l
          )
      );
    expect(bare).toEqual([]);
    expect(src).toMatch(/release_push_lock\(\) \{[\s\S]*?push_lock_release_bounded "\$MAIN_PID"/);
    expect(src).toMatch(/if \[ -n "\$gone" \]; then[\s\S]*?push_lock_release_bounded "\$MAIN_PID"/);
  });

  it('a push-lock waiter whose worktree is gone stops at its next poll (exit 2), taking nothing', () => {
    const CLONE_GIT = '/bootdisk/dev/club-arena/.git';
    const LOCK = `${CLONE_GIT}/ca-push-lock`;
    const paths = new Set<string>(['/', CLONE_GIT, LOCK]);
    const files = new Map<string, string>([
      [
        `${LOCK}/owner`,
        formatLockOwner({ owner: 'other push of x y', pid: 777, nowIso: '2026-12-17T16:00:00Z' }),
      ],
    ]);
    const out: string[] = [];
    let clock = Date.parse('2026-12-17T16:00:00Z');
    let polls = 0;
    let gone = false;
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
        '3600',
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
        pidAlive: (pid: number) => pid === 777 || pid === 4242,
        worktreeGone: () => gone,
        now: () => new Date(clock),
        stdout: (s: string) => out.push(s),
        parentOf: () => null,
        sleep: (ms: number) => {
          clock += ms;
          polls += 1;
          if (polls === 3) gone = true;
        },
        gateState: () => ({ state: 'clear', output: 'clear' }),
      }
    );
    expect(code).toBe(2);
    expect(polls).toBe(3);
    expect(out.join('\n')).toContain('this worktree no longer exists');
    expect(files.get(`${LOCK}/owner`)).toContain('pid=777');
    expect([...files.keys()].some((f) => f.includes('ca-push-queue'))).toBe(false);
  });
});
