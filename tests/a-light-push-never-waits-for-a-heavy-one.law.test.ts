/**
 * LAW: A LIGHT PUSH NEVER WAITS FOR A HEAVY ONE, AND THE PUSH GATE IS AS WIDE AS THE MACHINE (2026-12-25).
 *
 * WHAT BROKE. From 2026-11-26 scripts/agent-push.sh held the one clone push lock (scripts/ops/push-lock.mjs)
 * for the whole of `git push`, pre-push hook included. The 28-core Mac admitted ONE push at a time, 6 to 8 an
 * hour, while about 17 an hour arrived. On 2026-12-25 at 1:25 PM Chicago 18 pushes stood in that line, its head
 * had waited 66 minutes, and pushes were being refused at the 3600 s budget (exit 4). The heavy-job queue beside
 * it (four slots) never ran four pushes, because the narrower mechanism always won, and a one-file client change
 * waited behind engine suites. The lock protected nothing but CPU. docs/ops/push-gate-width.md has the record.
 *
 * THE LAW.
 *  1. A light push is admitted while every heavy slot is taken (the light line never reads heavy tickets).
 *  2. Light pushes run together up to the light width; the next one waits, in arrival order.
 *  3. Heavy pushes run together up to the heavy width; the next one waits, in arrival order.
 *  4. The widths: cores / 7 heavy and cores / 4 light, so four and seven on the 28-core Mac.
 *  5. A dead holder or a dead waiter never blocks the light line.
 *  6. A heavy push from an older checkout (it still holds the clone lock and is admitted as the lock holder)
 *     is counted against the heavy slots here; it does not hold up a light push.
 *  7. A light slot is not handed to the hook as a heavy slot: a hook that must run a full suite still queues.
 *  8. scripts/agent-push.sh takes no clone push lock; it asks the PLO core gate first, before any slot.
 *  9. The core gate wait fails closed (running or unreadable is busy) and takes no lock and no place in line.
 * 10. End to end with the real helper: two light pushes run their hooks at the same time; a light push
 *     finishes while a heavy push holds the only heavy slot; a second heavy push waits for that slot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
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
import { LEGACY_PUSH_LOCK_PARENT } from '../scripts/ops/drive-loss-lib.mjs';
import { runPushLock } from '../scripts/ops/push-lock.mjs';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';

vi.setConfig({ testTimeout: 120_000 });

const LIB = resolve('scripts/lib/heavy-queue.sh');
const AGENT_PUSH = resolve('scripts/agent-push.sh');
let dir: string;
let queue: string;
const children: ChildProcess[] = [];

const queueEnv = (extra: Record<string, string> = {}) => ({
  CA_HEAVY_QUEUE: 'on',
  CA_HEAVY_QUEUE_DIR: queue,
  CA_HEAVY_QUEUE_SLOTS: '1',
  CA_LIGHT_QUEUE_SLOTS: '2',
  CA_HEAVY_QUEUE_POLL: '0.1',
  CA_HEAVY_QUEUE_LOAD_CEILING: '0',
  CA_HEAVY_QUEUE_MEMORY_GUARD: 'off',
  CA_HEAVY_QUEUE_LEGACY_DIRS: '',
  CA_HEAVY_QUEUE_LOCK_WAITERS_FILE: join(dir, 'no-lock-waiters'),
  CA_HEAVY_QUEUE_MAX_WAIT: '60',
  HQ_HELD_TICKET: '',
  HQ_LOCK_HOLDER: '',
  HQ_CLASS: '',
  ...extra,
});
const sh = (script: string, extra: Record<string, string> = {}) =>
  spawnSync('bash', ['-c', `. "${LIB}"\n${script}`], {
    encoding: 'utf8',
    cwd: dir,
    env: { ...process.env, ...queueEnv(extra) },
    timeout: 60_000,
  });
/** What the holders printed: a wait that never comes true reports it, so a lost ticket names its own cause. */
let said = '';
/** A job that takes a slot of `cls`, says so in <name>.in, and holds it until <name>.go exists. */
const holder = (name: string, cls: 'heavy' | 'light', extra: Record<string, string> = {}) => {
  const c = spawn(
    'bash',
    [
      '-c',
      `. "${LIB}"
       HQ_OWNER_PID=$$ ${cls === 'light' ? 'HQ_CLASS=light ' : ''}hq_acquire "agent-push ${name}"
       echo "$HQ_STATE" > "${dir}/${name}.in"
       i=0; until [ -e "${dir}/${name}.go" ]; do sleep 0.05; i=$((i+1)); [ $i -gt 1200 ] && break; done
       hq_release`,
    ],
    { cwd: dir, env: { ...process.env, ...queueEnv(extra) }, stdio: ['ignore', 'ignore', 'pipe'] }
  );
  c.stderr?.on('data', (d) => (said += `[${name}] ${d}`));
  children.push(c);
  return new Promise<number>((r) => c.on('exit', (code) => r(code ?? -1)));
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) {
      const lines = ['tickets', 'light/tickets'].map((t) => {
        const d = join(queue, t);
        return `${t}: ${existsSync(d) ? readdirSync(d).join(' ') : 'none'}`;
      });
      throw new Error(
        `timed out waiting for ${pred}\n${lines.join('\n')}\n${said || 'the holders printed nothing'}`
      );
    }
    await sleep(50);
  }
};
const inSlot = (name: string) => existsSync(join(dir, `${name}.in`));
const go = (name: string) => writeFileSync(join(dir, `${name}.go`), '');
const tickets = (d: string) =>
  existsSync(join(d, 'tickets'))
    ? readdirSync(join(d, 'tickets')).filter((f) => !f.endsWith('.run'))
    : [];

beforeEach(() => {
  said = '';
  dir = mkdtempSync(join(tmpdir(), 'push-gate-width-'));
  queue = join(dir, 'queue');
  writeFileSync(join(dir, 'no-lock-waiters'), '');
});
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

describe('a light push never waits for a heavy one', () => {
  it('1. a light push is admitted at once while every heavy slot is taken; a heavy one waits', async () => {
    const heavy = holder('h1', 'heavy');
    await waitFor(() => inSlot('h1'));
    const light = sh(
      'HQ_CLASS=light hq_acquire "agent-push l1"; echo "state=$HQ_STATE"; hq_release'
    );
    expect(light.stdout).toContain('state=admitted');
    expect(light.stderr).not.toMatch(/waiting for a/);
    // Control: the same moment, a second heavy job does wait for the one heavy slot.
    const second = sh('hq_acquire "agent-push h2"; echo "state=$HQ_STATE"; hq_release', {
      CA_HEAVY_QUEUE_MAX_WAIT: '1',
    });
    expect(second.stdout).toContain('state=timeout');
    expect(second.stderr).toMatch(/waiting for a heavy-job slot/);
    // The two lines are two folders: the light ticket was never written among the heavy ones.
    expect(tickets(queue)).toHaveLength(1);
    go('h1');
    expect(await heavy).toBe(0);
  });

  it('2. light pushes run together up to the light width; the next waits, in arrival order', async () => {
    const a = holder('la', 'light');
    const b = holder('lb', 'light');
    await waitFor(() => inSlot('la') && inSlot('lb'));
    const c = holder('lc', 'light');
    await waitFor(() => tickets(join(queue, 'light')).length === 3);
    const d = holder('ld', 'light');
    await waitFor(() => tickets(join(queue, 'light')).length === 4);
    await sleep(600);
    expect(inSlot('lc')).toBe(false);
    expect(inSlot('ld')).toBe(false);
    go('la');
    await waitFor(() => inSlot('lc'));
    await sleep(400);
    expect(inSlot('ld')).toBe(false); // lb and lc hold the two slots; ld arrived last
    go('lb');
    await waitFor(() => inSlot('ld'));
    go('lc');
    go('ld');
    expect(await Promise.all([a, b, c, d])).toEqual([0, 0, 0, 0]);
    expect(tickets(join(queue, 'light'))).toEqual([]);
  });

  it('3. heavy pushes run together up to the heavy width; the next waits, in arrival order', async () => {
    const two = { CA_HEAVY_QUEUE_SLOTS: '2' };
    const a = holder('ha', 'heavy', two);
    const b = holder('hb', 'heavy', two);
    await waitFor(() => inSlot('ha') && inSlot('hb'));
    const c = holder('hc', 'heavy', two);
    await waitFor(() => tickets(queue).length === 3);
    const d = holder('hd', 'heavy', two);
    await waitFor(() => tickets(queue).length === 4);
    await sleep(600);
    expect(inSlot('hc')).toBe(false);
    go('ha');
    await waitFor(() => inSlot('hc'));
    await sleep(400);
    expect(inSlot('hd')).toBe(false);
    go('hb');
    await waitFor(() => inSlot('hd'));
    go('hc');
    go('hd');
    expect(await Promise.all([a, b, c, d])).toEqual([0, 0, 0, 0]);
  });

  it('4. the widths fit the machine: cores / 7 heavy and cores / 4 light (four and seven on 28 cores)', () => {
    const widths = (cores: number) =>
      sh(
        `hq_cores() { echo ${cores}; }; echo "heavy=$(hq_slots) light=$(HQ_CLASS=light hq_slots)"`,
        {
          CA_HEAVY_QUEUE_SLOTS: '',
          CA_LIGHT_QUEUE_SLOTS: '',
        }
      ).stdout.trim();
    expect(widths(28)).toBe('heavy=4 light=7');
    expect(widths(4)).toBe('heavy=2 light=2');
    // The light line has no load ceiling; the heavy one keeps its own.
    const ceilings = sh(
      'hq_cores() { echo 28; }; echo "heavy=$(hq_load_ceiling) light=$(HQ_CLASS=light hq_load_ceiling)"',
      { CA_HEAVY_QUEUE_LOAD_CEILING: '' }
    ).stdout.trim();
    expect(ceilings).toBe('heavy=28 light=0');
    // The class is asked for per call and never inherited from the environment.
    expect(readFileSync(LIB, 'utf8')).toMatch(/^unset HQ_CLASS/m);
    expect(sh('echo "$(hq_class)"', { HQ_CLASS: 'light' }).stdout.trim()).toBe('heavy');
  });

  it('5. a dead holder and a dead waiter never block the light line', () => {
    const t = join(queue, 'light', 'tickets');
    mkdirSync(t, { recursive: true });
    const dead = spawnSync('bash', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim();
    const ticket = (n: number, running: boolean) => {
      const f = join(t, String(n).padStart(12, '0'));
      writeFileSync(
        f,
        `pid=${dead}\nstart=Thu Jan  1 00:00:00 1970\nlabel=agent-push dead${n}\ncwd=${dir}\n`
      );
      if (running) writeFileSync(`${f}.run`, String(Math.floor(Date.now() / 1000)));
    };
    ticket(1, true);
    ticket(2, true);
    ticket(3, false);
    writeFileSync(join(queue, 'light', 'seq'), '3\n');
    const r = sh('HQ_CLASS=light hq_acquire "agent-push live"; echo "state=$HQ_STATE"; hq_release');
    expect(r.stdout).toContain('state=admitted');
    expect((r.stderr.match(/recovered a stale slot/g) ?? []).length).toBe(3);
    expect(tickets(join(queue, 'light'))).toEqual([]);
  });

  it.skipIf(!existsSync('/proc/self/stat'))(
    '5b. a live holder keeps its slot when a clock correction moves the start time ps prints',
    async () => {
      // On Linux ps works a start time out from the wall clock at every call. This ps answers one second later
      // each time, as after a correction. The holders are alive, so nobody may take their places.
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(
        join(bin, 'ps'),
        `#!/usr/bin/env bash
case "$*" in
  *lstart*) n=$(cat "${dir}/ps.n" 2>/dev/null || echo 0); echo $((n + 1)) > "${dir}/ps.n"
    printf 'Fri Dec 25 20:46:%02d 2026\\n' "$((n % 60))" ;;
  *) exec /usr/bin/env -i PATH=/usr/bin:/bin ps "$@" ;;
esac
`
      );
      chmodSync(join(bin, 'ps'), 0o755);
      const moved = { PATH: `${bin}:${process.env.PATH ?? ''}` };
      const a = holder('ma', 'light', moved);
      const b = holder('mb', 'light', moved);
      await waitFor(() => inSlot('ma') && inSlot('mb'));
      const c = holder('mc', 'light', moved);
      await waitFor(() => tickets(join(queue, 'light')).length === 3);
      await sleep(600);
      expect(said).not.toMatch(/recovered a stale slot/);
      expect(inSlot('mc')).toBe(false);
      for (const n of ['ma', 'mb', 'mc']) go(n);
      expect(await Promise.all([a, b, c])).toEqual([0, 0, 0]);
    }
  );

  it('6. a heavy push from an older checkout (clone lock holder) is counted against the heavy slots, not the light ones', async () => {
    // What a checkout from before this change does: it holds the clone lock and is admitted as the lock holder.
    const old = spawn(
      'bash',
      [
        '-c',
        `. "${LIB}"
         HQ_OWNER_PID=$$ HQ_LOCK_HOLDER=1 hq_acquire "agent-push old-checkout"
         echo "$HQ_STATE" > "${dir}/old.in"
         i=0; until [ -e "${dir}/old.go" ]; do sleep 0.05; i=$((i+1)); [ $i -gt 1200 ] && break; done
         hq_release`,
      ],
      { cwd: dir, env: { ...process.env, ...queueEnv() }, stdio: 'ignore' }
    );
    children.push(old);
    await waitFor(() => inSlot('old'));
    const heavy = sh('hq_acquire "agent-push new-heavy"; echo "state=$HQ_STATE"; hq_release', {
      CA_HEAVY_QUEUE_MAX_WAIT: '1',
    });
    expect(heavy.stdout).toContain('state=timeout');
    const light = sh(
      'HQ_CLASS=light hq_acquire "agent-push new-light"; echo "state=$HQ_STATE"; hq_release'
    );
    expect(light.stdout).toContain('state=admitted');
    go('old');
  });

  it('7. a light slot is never handed down as a heavy slot: a hook under it that needs a full suite still queues', async () => {
    const heavy = holder('h1', 'heavy');
    await waitFor(() => inSlot('h1'));
    const r = sh(
      `HQ_CLASS=light hq_acquire "agent-push l1"
       echo "held=[\${HQ_HELD_TICKET:-}]"
       # the hook under this push: a plain heavy acquire, as .husky/pre-push ca_heavy_slot does
       ( . "${LIB}"; hq_acquire "pre-push l1"; echo "hook=$HQ_STATE" )
       hq_release`,
      { CA_HEAVY_QUEUE_MAX_WAIT: '1' }
    );
    expect(r.stdout).toContain('held=[]');
    expect(r.stdout).toContain('hook=timeout'); // it waited for the taken heavy slot; it was not "nested"
    go('h1');
    expect(await heavy).toBe(0);
  });
});

describe('scripts/agent-push.sh takes no width-one lock', () => {
  const src = readFileSync(AGENT_PUSH, 'utf8');
  const codeLines = src.split('\n').filter((l) => !/^\s*#/.test(l));
  const code = codeLines.join('\n');

  it('8. it never takes, waits for or releases the clone push lock; the core gate comes first, then one slot', () => {
    expect(code).not.toMatch(/wait-acquire/);
    expect(code).not.toMatch(
      /push-lock\.mjs"?\s+(acquire|release)|PUSH_LOCK_JS"\s+(acquire|release)/
    );
    expect(code).not.toMatch(/HQ_LOCK_HOLDER/);
    expect(code).not.toMatch(/--no-verify/);
    const gate = code.indexOf(
      'owned node "$PUSH_LOCK_JS" wait-gate --gate-script "$CORE_GATE_SCRIPT"'
    );
    const light = code.indexOf(
      'HQ_OWNER_PID=$MAIN_PID HQ_CLASS=light hq_acquire "agent-push $BRANCH"'
    );
    const heavy = code.indexOf('HQ_OWNER_PID=$MAIN_PID hq_acquire "agent-push $BRANCH"');
    const push = code.indexOf('owned "${REMOTE_GIT[@]}" push -u');
    expect(gate).toBeGreaterThan(0);
    expect(light).toBeGreaterThan(gate);
    expect(heavy).toBeGreaterThan(gate);
    expect(push).toBeGreaterThan(Math.max(light, heavy));
    expect(code.match(/hq_acquire "/g)).toHaveLength(2);
    // The gate is the repository copy, never a path a caller can swap, and a refusal pushes nothing.
    expect(code).toContain('CORE_GATE_SCRIPT="$SCRIPT_DIR/ops/core-gate-running.py"');
    expect(code.slice(gate, light)).toMatch(
      /if \[ "\$rc" -ne 0 \]; then\n[^\n]*REFUSED[^\n]*\n\s+exit 4/
    );
    expect(code).toMatch(
      /if \[ ! -f "\$PUSH_LOCK_JS" \] \|\| \[ ! -f "\$CORE_GATE_SCRIPT" \]; then\n[^\n]*REFUSED[^\n]*\n\s+exit 4/
    );
    // Every way out gives the slot back.
    expect(src).toMatch(/trap '[^']*hq_release[^']*' EXIT/);
  });

  it('9. the core gate wait fails closed and takes no lock and no place in line', () => {
    const world = (state: string) => {
      const out: string[] = [];
      const touched: string[] = [];
      let clock = Date.parse('2026-12-25T19:25:00Z');
      const deps = {
        gitCommonDir: () => '/bootdisk/dev/club-arena/.git',
        probe: { exists: () => false, dev: () => 1, bootDev: 1 },
        mkdir: (d: string) => void touched.push(d),
        mkdirp: (d: string) => void touched.push(d),
        writeFile: (f: string) => void touched.push(f),
        listDir: () => [],
        removeFile: (f: string) => void touched.push(f),
        readFile: () => {
          throw new Error('ENOENT');
        },
        removeLock: (d: string) => void touched.push(d),
        pidAlive: () => true,
        now: () => new Date(clock),
        stdout: (s: string) => void out.push(s),
        sleep: (ms: number) => {
          clock += ms;
        },
        gateState: () => ({ state, output: `gate ${state}` }),
      };
      const rc = runPushLock(
        ['wait-gate', '--gate-script', 'g.py', '--wait-seconds', '30', '--poll-seconds', '10'],
        deps
      );
      return { rc, out: out.join('\n'), touched };
    };
    expect(world('clear')).toMatchObject({ rc: 0, touched: [] });
    const running = world('running');
    expect(running).toMatchObject({ rc: 1, touched: [] });
    expect(running.out).toMatch(/core gate is running/);
    expect(running.out).toMatch(/still busy after 30s/);
    const unreadable = world('unreadable');
    expect(unreadable).toMatchObject({ rc: 1, touched: [] });
    expect(unreadable.out).toMatch(/treated as busy/);
    expect(() => runPushLock(['wait-gate'], { gitCommonDir: () => '/x/.git', probe: {} })).toThrow(
      /needs --gate-script/
    );
  });
});

// ---------------------------------------------------------------------------------------------------------
// The real helper, end to end: one clone, several worktrees, a local bare repository reached through a
// github.com URL (url.<bare>.insteadOf) so the helper treats each push as a lane push. The lines live in a
// private folder (CA_HEAVY_QUEUE_DIR). Not on a host that still has the old SSD1 lock folder.
// ---------------------------------------------------------------------------------------------------------
describe.skipIf(existsSync(LEGACY_PUSH_LOCK_PARENT))(
  '10. scripts/agent-push.sh end to end: the gate is as wide as its lines',
  () => {
    const FAKE_URL = 'https://github.com/example-org/push-gate-width-fixture.git';
    let bare: string;
    let clone: string;
    const env = () => gitFixtureEnvironment();
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync(
        'git',
        [
          '-c',
          'user.name=F',
          '-c',
          'user.email=f@example.invalid',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd, env: env(), encoding: 'utf8' }
      );
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    /** A worktree on branch agent/<name>; a heavy one changes a server/ path. */
    const tree = (name: string, heavy: boolean) => {
      const t = join(dir, name);
      git(clone, 'worktree', 'add', '-b', `agent/${name}`, t);
      if (heavy) {
        mkdirSync(join(t, 'server'));
        writeFileSync(join(t, 'server', `${name}.txt`), name);
        git(t, 'add', '.');
        git(t, 'commit', '-m', `${name} engine work`);
      } else {
        git(t, 'commit', '--allow-empty', '-m', `${name} client work`);
      }
      return t;
    };
    const push = (name: string, extra: Record<string, string> = {}) => {
      const c = spawn('bash', [AGENT_PUSH], {
        cwd: join(dir, name),
        env: {
          ...env(),
          ...queueEnv(),
          AGENT_PUSH_LOAD_WAIT_SECONDS: '0',
          AGENT_PUSH_LOCK_WAIT_SECONDS: '5',
          AGENT_PUSH_DETACHED: '1',
          ...extra,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(c);
      let log = '';
      c.stdout.on('data', (d) => (log += d));
      c.stderr.on('data', (d) => (log += d));
      return new Promise<{ code: number; log: string }>((r) =>
        c.on('close', (code) => r({ code: code ?? -1, log }))
      );
    };
    const hookStarted = (name: string) => existsSync(join(dir, `started.agent_${name}`));
    /** The hook of agent/<name> holds until the file `until` exists in the fixture (30 s, then it fails). */
    const hookWaitsFor = (name: string, until: string) =>
      writeFileSync(join(dir, `wait.agent_${name}`), until);
    const remoteRef = (name: string) =>
      spawnSync(
        'git',
        ['--git-dir', bare, 'rev-parse', '--verify', '--quiet', `refs/heads/agent/${name}`],
        {
          env: env(),
          encoding: 'utf8',
        }
      ).stdout.trim();

    beforeEach(() => {
      bare = join(dir, 'origin.git');
      clone = join(dir, 'clone');
      spawnSync('git', ['init', '--bare', '--initial-branch=main', bare], { env: env() });
      git(dir, 'clone', bare, clone);
      git(clone, 'commit', '--allow-empty', '-m', 'base');
      git(clone, 'push', 'origin', 'HEAD:refs/heads/main');
      git(clone, 'config', 'remote.origin.url', FAKE_URL);
      git(clone, 'config', `url.${bare}.insteadOf`, FAKE_URL);
      const hooks = join(dir, 'hooks');
      mkdirSync(hooks);
      writeFileSync(
        join(hooks, 'pre-push'),
        `#!/usr/bin/env bash
name=$(git symbolic-ref --quiet --short HEAD | tr / _)
: > "${dir}/started.$name"
want=$(cat "${dir}/wait.$name" 2>/dev/null)
if [ -n "$want" ]; then
  i=0
  until [ -e "${dir}/$want" ]; do sleep 0.1; i=$((i+1)); [ $i -gt 300 ] && exit 7; done
fi
exit 0
`
      );
      chmodSync(join(hooks, 'pre-push'), 0o755);
      git(clone, 'config', 'core.hooksPath', hooks);
    });

    it('two light pushes run their hooks at the same time, and both land', async () => {
      tree('l1', false);
      tree('l2', false);
      // Each hook passes only once the other hook has started: one push at a time can never pass this.
      hookWaitsFor('l1', 'started.agent_l2');
      hookWaitsFor('l2', 'started.agent_l1');
      const [a, b] = await Promise.all([push('l1'), push('l2')]);
      expect(a.code, a.log).toBe(0);
      expect(b.code, b.log).toBe(0);
      expect(remoteRef('l1')).toBe(git(join(dir, 'l1'), 'rev-parse', 'HEAD'));
      expect(remoteRef('l2')).toBe(git(join(dir, 'l2'), 'rev-parse', 'HEAD'));
      expect(existsSync(join(clone, '.git', 'ca-push-lock'))).toBe(false);
      expect(tickets(join(queue, 'light'))).toEqual([]);
    });

    it('a light push lands while a heavy push holds the only heavy slot; a second heavy push waits for it', async () => {
      tree('h1', true);
      tree('h2', true);
      tree('l1', false);
      hookWaitsFor('h1', 'release');
      const h1 = push('h1');
      await waitFor(() => hookStarted('h1'));
      const h2 = push('h2');
      await waitFor(() => tickets(queue).length === 2);
      const l1 = await push('l1');
      expect(l1.code, l1.log).toBe(0);
      expect(remoteRef('l1')).toBe(git(join(dir, 'l1'), 'rev-parse', 'HEAD'));
      // The heavy push is still inside its hook, and the second heavy push has not started its own.
      expect(remoteRef('h1')).toBe('');
      expect(hookStarted('h2')).toBe(false);
      writeFileSync(join(dir, 'release'), '');
      const [a, b] = await Promise.all([h1, h2]);
      expect(a.code, a.log).toBe(0);
      expect(b.code, b.log).toBe(0);
      expect(b.log).toMatch(/waiting for a heavy-job slot/);
      expect(remoteRef('h2')).toBe(git(join(dir, 'h2'), 'rev-parse', 'HEAD'));
      expect(tickets(queue)).toEqual([]);
      // Every push wrote how long it waited (tests/the-wait-on-the-mac-is-measured.law.test.ts).
      const times = readFileSync(join(clone, '.git', 'agent-push-times.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(times.map((t) => `${t.class} ${t.outcome}`).sort()).toEqual([
        'heavy landed',
        'heavy landed',
        'light landed',
      ]);
      expect(times.every((t) => t.wait_s >= 0 && t.push_s >= 0)).toBe(true);
    });

    it('a clone lock held by an older checkout does not hold a push from this one', async () => {
      tree('l1', false);
      const other = spawn('sleep', ['120'], { stdio: 'ignore' });
      children.push(other);
      const lock = join(clone, '.git', 'ca-push-lock');
      mkdirSync(lock);
      const line = `agent-push.sh push of agent/old abc pid=${other.pid} 2026-12-25T19:19:27.033Z via scripts/ops/push-lock.mjs\n`;
      writeFileSync(join(lock, 'owner'), line);
      const r = await push('l1');
      expect(r.code, r.log).toBe(0);
      expect(remoteRef('l1')).toBe(git(join(dir, 'l1'), 'rev-parse', 'HEAD'));
      expect(readFileSync(join(lock, 'owner'), 'utf8')).toBe(line); // never stolen, never touched
    });
  }
);
