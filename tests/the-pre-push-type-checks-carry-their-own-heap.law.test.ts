/**
 * LAW: THE PRE-PUSH TYPE CHECKS CARRY THEIR OWN HEAP, SIZED FROM A MEASURED PEAK (2026-12-17, harden21).
 *
 * The hook ran the server's `tsc --noEmit` at Node's default heap. The server program outgrew it (measured
 * 2026-12-17 on main 9c3290e8: OOM abort, exit 134, at the default heap; Memory used 5,922,767 K with room),
 * so every push touching server/ was refused on main itself and each agent exported a 12 GB heap by hand.
 * Nothing pinned the heap because nothing knew the hook needed one. This law:
 *  1. finds every compiler invocation in .husky/pre-push from the hook's own text and requires each to run with
 *     NODE_OPTIONS="$(ca_tsc_node_options)" (a new tsc step without it fails here);
 *  2. requires the hook to source scripts/ci/pre-push-tsc-heap.sh before any of them;
 *  3. runs the helper in bash and a real node under its NODE_OPTIONS: the heap node gets is at least the pinned
 *     size, a smaller caller heap is raised, a larger one is never lowered, other options are kept;
 *  4. keeps the size at or above the measured server peak.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const HOOK = readFileSync(resolve(ROOT, '.husky/pre-push'), 'utf8');
const HELPER = resolve(ROOT, 'scripts/ci/pre-push-tsc-heap.sh');
const MEASURED_SERVER_PEAK_MB = Math.ceil(5_922_767 / 1024);

function nodeOptionsFor(callerNodeOptions: string | undefined, machineMb = '96000'): string {
  const env = { ...process.env };
  if (callerNodeOptions === undefined) delete env.NODE_OPTIONS;
  else env.NODE_OPTIONS = callerNodeOptions;
  const out = spawnSync(
    'bash',
    ['-c', `. "${HELPER}"; ca_machine_memory_mb() { echo "${machineMb}"; }; ca_tsc_node_options`],
    {
      env,
      encoding: 'utf8',
    }
  );
  expect(out.status, out.stderr).toBe(0);
  return out.stdout;
}

function pinnedHeapMb(): number {
  const m = /^CA_TSC_HEAP_MB=(\d+)$/m.exec(readFileSync(HELPER, 'utf8'));
  expect(m).not.toBeNull();
  return Number(m![1]);
}

describe('the pre-push type checks carry their own heap', () => {
  it('1. every compiler run in the hook carries the heap', () => {
    const lines = HOOK.split('\n').filter((l) => !/^\s*#/.test(l));
    // a compiler run: an executed tsc binary variable or path followed by tsc flags, or npx/npm tsc
    const runs = lines.filter(
      (l) =>
        /"\$\{?[A-Z_]*TSC\}?"\s+(--|-p\b)/.test(l) ||
        /node_modules\/\.bin\/tsc["']?\s+(--|-p\b)/.test(l) ||
        /\bnpx\s+tsc\b|\bnpm\s+run\s+(typecheck|type-check|tsc)\b/.test(l)
    );
    expect(runs.length).toBeGreaterThanOrEqual(2); // client src/ and server/
    for (const l of runs)
      expect(l, l.trim()).toContain(
        'NODE_OPTIONS="$(ca_tsc_node_options)" $(declare -F ca_tsc_in_line) "$'
      );
  });

  it('2. the hook sources the helper once, before the first compiler run', () => {
    const source = '. "$CA_TREE_TOP/scripts/ci/pre-push-tsc-heap.sh"';
    expect(HOOK.split(source).length - 1).toBe(1);
    const at = HOOK.indexOf(source);
    expect(at).toBeGreaterThan(HOOK.indexOf('CA_TREE_TOP="$(git rev-parse --show-toplevel)"'));
    expect(at).toBeLessThan(HOOK.indexOf('NODE_OPTIONS="$(ca_tsc_node_options)"'));
  });

  it('3. node really gets the heap; a smaller caller heap is raised, a larger one kept, other options kept', () => {
    const mb = pinnedHeapMb();
    expect(nodeOptionsFor(undefined)).toBe(`--max-old-space-size=${mb}`);
    expect(nodeOptionsFor('')).toBe(`--max-old-space-size=${mb}`);
    expect(nodeOptionsFor('--max-old-space-size=4096')).toBe(`--max-old-space-size=${mb}`);
    expect(nodeOptionsFor('--trace-warnings --max-old-space-size=2048')).toBe(
      `--trace-warnings --max-old-space-size=${mb}`
    );
    expect(nodeOptionsFor('--max-old-space-size=12000')).toBe('--max-old-space-size=12000');
    expect(nodeOptionsFor('--trace-warnings')).toBe(`--trace-warnings --max-old-space-size=${mb}`);
    // the limit a real node process sees under those options (what tsc, a node script, runs with)
    const env = { ...process.env, NODE_OPTIONS: nodeOptionsFor(undefined) };
    const probe = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(String(require("v8").getHeapStatistics().heap_size_limit))'],
      { env, encoding: 'utf8' }
    );
    expect(probe.status, probe.stderr).toBe(0);
    expect(Number(probe.stdout) / 1048576).toBeGreaterThanOrEqual(mb);
  });

  it('3b. never more than the machine has: an 8 GB container gets a heap the server check fits in', () => {
    // 2026-12-24: 10240 MB on 8023 MB, and the kernel killed a compiler that had found no error.
    const small = Number(/=(\d+)$/.exec(nodeOptionsFor(undefined, '8023'))![1]);
    expect(small).toBeGreaterThanOrEqual(MEASURED_SERVER_PEAK_MB);
    expect(small).toBeLessThan(8023 * 0.85);
    // Room for the pinned size, or no readable answer: the pinned size.
    for (const machine of ['16000', '96000', '', 'unknown', '0'])
      expect(nodeOptionsFor(undefined, machine), machine).toBe(
        `--max-old-space-size=${pinnedHeapMb()}`
      );
    expect(nodeOptionsFor('--max-old-space-size=7000', '8023')).toBe('--max-old-space-size=7000');
    // The cloud image exports 8192 on this machine; more than all of it is not kept.
    expect(nodeOptionsFor('--use-openssl-ca --max-old-space-size=8192', '8023')).toBe(
      `--use-openssl-ca --max-old-space-size=${small}`
    );
  });

  it('4. the pinned heap is at or above the measured server peak, with headroom', () => {
    expect(pinnedHeapMb()).toBeGreaterThanOrEqual(Math.ceil(MEASURED_SERVER_PEAK_MB * 1.5));
  });

  /** Six checks at once through the line on a machine of this size; how many ran together, and their exits. */
  function sixAtOnce(machineMb: string, exit = 0) {
    const dir = mkdtempSync(join(tmpdir(), 'tsc-line-'));
    try {
      const out = spawnSync(
        'bash',
        [
          '-c',
          `. "${HELPER}"; ca_machine_memory_mb() { echo ${machineMb}; }
check() { touch "$D/on.$1"; ls "$D" | grep -c '^on' >> "$D/seen"; sleep 0.4; rm "$D/on.$1"; return ${exit}; }
for i in 1 2 3 4 5 6; do (ca_tsc_in_line check $i; echo "exit $?") & done; wait`,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            D: dir,
            CA_TSC_QUEUE_DIR: join(dir, 'queue'),
            CA_HEAVY_QUEUE_POLL: '0.1',
            CA_HEAVY_QUEUE_MEMORY_GUARD: 'off',
            HQ_HELD_TICKET: '',
          },
        }
      );
      const seen = readFileSync(join(dir, 'seen'), 'utf8').trim().split('\n').map(Number);
      const left = readdirSync(join(dir, 'queue/tickets'));
      return {
        ran: seen.length,
        together: Math.max(...seen),
        exits: out.stdout.match(/exit \d+/g),
        left,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('5. no more run together than the memory holds, and none is skipped', () => {
    const mac = sixAtOnce('98304');
    expect(mac).toMatchObject({ ran: 6, exits: Array(6).fill('exit 0'), left: [] });
    expect(mac.together).toBeLessThanOrEqual(4);
    expect(4 * pinnedHeapMb()).toBeLessThan(98304 / 2); // and half the Mac stays free
    expect(sixAtOnce('16000')).toMatchObject({ ran: 6, together: 1, left: [] });
  }, 60_000);

  it('6. a failed check still fails, and gives its place back', () => {
    expect(sixAtOnce('98304', 3)).toMatchObject({ exits: Array(6).fill('exit 3'), left: [] });
  }, 60_000);

  it('7. a check run by hand goes through the same line', () => {
    const script = readFileSync(resolve(ROOT, 'scripts/dev/typecheck.sh'), 'utf8');
    expect(script).toContain('NODE_OPTIONS="$(ca_tsc_node_options)" ca_tsc_in_line');
    expect(readFileSync(resolve(ROOT, 'CLAUDE.md'), 'utf8')).toContain('scripts/dev/typecheck.sh');
  });
});
