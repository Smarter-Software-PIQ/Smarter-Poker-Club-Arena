/**
 * LAW: a timing law is measured alone (2026-12-11, release custody).
 *
 * Registry: docs/laws.d/a-timing-law-is-measured-alone.md
 * History:  docs/changelog/2026-12-11-a-timing-law-is-measured-alone.md
 *
 * From December 10 10:10 AM to December 11 7:11 AM Chicago six engine release prequalification runs failed a
 * cost law on a commit that had not changed the measured code, each by at most 6% of its bar, and the next commit
 * passed. The laws time real work and assert a quotient; inside the sharded run their worker shared a four-core
 * runner with the shard's other workers. A commit whose prequalification fails cannot ship at the next cutover.
 *
 * A server test file that measures real time is a TIMING LAW (server/src/testing/timingLaws.ts derives the set
 * from each file's own text; nothing is registered). This law holds, in every gate that can block a merge or a
 * release:
 *
 *   1. the timing laws run in their own Vitest process, one worker, no file parallelism;
 *   2. that process runs before the parallel run of the same gate, and its failure stops the gate;
 *   3. the parallel run leaves them out, so each file runs exactly once per gate, in exactly one shard;
 *   4. a file that measures time and is not in the set is named in NOT_MEASURED_HERE with its reason, and that
 *      list only shrinks.
 */
import { spawnSync } from 'node:child_process';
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
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assignMeasuredShards,
  assignSoloFiles,
  parseMeasuredDurations,
  PER_FILE_OVERHEAD_MS,
  preloadFor,
  preloadWithSoloFiles,
  SHARD_VARIABLES,
  SOLO_TO_SHARED,
  SKIPS_ITSELF,
  UNMEASURED_FILE_MS,
} from '../server/src/testing/measuredShards';
import {
  NOT_MEASURED_HERE,
  serverTestFiles,
  TIGHT_BOUND_MS,
  TIMING_LAWS_VARIABLE,
  timingLawFiles,
  timingLawsMode,
  timingMeasurement,
} from '../server/src/testing/timingLaws';
import { SOLO_WEIGHT_MULTIPLIER } from '../scripts/ops/refresh-server-test-durations.mjs';

const ROOT = join(__dirname, '..');
const SERVER = join(ROOT, 'server');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const ALL = serverTestFiles(SERVER);
const TIMING = timingLawFiles(SERVER);
const TIMING_SET = new Set(TIMING);

/** The files both workflows already run alone, by name, and exclude by name from the parallel run. */
const ALONE_BY_NAME = [
  'src/engine/RetainedHistoricalCheckpointQualification.test.ts',
  'src/maintenance/legacyCensusNativeQualification.test.ts',
  'src/handlers/playerHudLoad.test.ts',
];

/** The six failures of 2026-12-10 and 2026-12-11 were in these four files. */
const FAILED = [
  'src/engine/opponentRecord/anOpponentIsReadFromHisOneRecordOnHandOne.law.test.ts',
  'src/engine/anOmahaValueRollIsPricedIsFast.law.test.ts',
  'src/engine/aStagedOmahaOptionHasNoSlowTail.law.test.ts',
  'src/engine/anOwnRecordLongWindowReadIsFast.law.test.ts',
];

describe('the set of timing laws is derived from what each file does', () => {
  it('runs the 52,000-hand CPU benchmark without competing shard workers', () => {
    // This measures computeMs. It is no longer just a guard against hanging.
    expect(TIMING_SET.has('src/engine/HorseHoldemEliteOverhaul.test.ts')).toBe(true);
  });

  it('holds the laws that failed, and every file that calls a measuring helper', () => {
    expect(TIMING.length).toBeGreaterThanOrEqual(100);
    for (const path of FAILED) expect(TIMING_SET.has(path), path).toBe(true);
    for (const path of ALL) {
      if (Object.prototype.hasOwnProperty.call(NOT_MEASURED_HERE, path)) continue;
      const source = readFileSync(join(SERVER, path), 'utf8');
      if (/\bmeasure(?:RelativeCost|TailCost|Once)\s*\(/.test(source))
        expect(TIMING_SET.has(path), path).toBe(true);
    }
  });

  // 2026-12-31: a cost law was split, the half with the helper call moved away, and the other half
  // joined the parallel run. It turned main red and failed an engine release check the same day.
  it('holds a law that keeps the fastest of its own readings and compares them in a list', () => {
    expect(
      timingMeasurement(`
        const best3 = (f) => { let b = Infinity; for (let r = 0; r < 3; r++) {
          const t = performance.now(); f(); b = Math.min(b, performance.now() - t); } return b; };
        if (best3(on) > 3 * best3(off) + 5) worst.push('slow'); expect(worst).toEqual([]);`)
    ).toMatch(/^own:/);
    expect(
      TIMING_SET.has('src/engine/aTurnCallAgainstAnAllInIsFinalHasNoSlowTail.law.test.ts')
    ).toBe(true);
  });

  it('no server test that measures time is outside the set without a written reason', () => {
    const outside = ALL.filter(
      (path) =>
        !TIMING_SET.has(path) &&
        timingMeasurement(readFileSync(join(SERVER, path), 'utf8')) !== null
    );
    expect(outside.sort()).toEqual(Object.keys(NOT_MEASURED_HERE).sort());
  });

  it('the exemption list names real files that match the rule, says why, and only shrinks', () => {
    const entries = Object.entries(NOT_MEASURED_HERE);
    // 2026-12-11: seven. A new timing test is not exempted; it is measured alone like the rest.
    expect(entries.length).toBeLessThanOrEqual(7);
    for (const [path, reason] of entries) {
      expect(existsSync(join(SERVER, path)), `${path} is gone: delete its entry`).toBe(true);
      expect(
        timingMeasurement(readFileSync(join(SERVER, path), 'utf8')),
        `${path} no longer matches the rule: delete its entry`
      ).not.toBeNull();
      expect(reason.length, `${path} needs a reason`).toBeGreaterThan(40);
    }
    // The one exemption for "already alone" is true: both gates run it by name and exclude it by name.
    expect(NOT_MEASURED_HERE['src/handlers/playerHudLoad.test.ts']).toMatch(/already alone/);
    for (const path of ALONE_BY_NAME) expect(TIMING_SET.has(path), path).toBe(false);
  });

  it('the rule reads the forms a measurement takes, and leaves a hang ceiling and a fake clock alone', () => {
    const body = (lines: string) => `it('x', () => {\n${lines}\n});\n`;
    expect(
      timingMeasurement(
        body(
          'const cost = measureRelativeCost(() => on(), () => off());\nexpect(cost.ratio).toBeLessThan(3);'
        )
      )
    ).toMatch(/^helper/);
    expect(timingMeasurement(body('const m = measureTailCost(nodes, off, on);'))).toMatch(
      /^helper/
    );
    // A quotient taken by hand: both sides are readings of the real clock.
    expect(
      timingMeasurement(
        body(
          [
            'const t0 = performance.now();',
            'ask();',
            'const first = performance.now() - t0;',
            'const t1 = performance.now();',
            'ask();',
            'expect(performance.now() - t1).toBeLessThan(first / 2);',
          ].join('\n')
        )
      )
    ).toMatch(/^bound/);
    // A number of milliseconds under the tight line.
    expect(
      timingMeasurement(
        body(
          'const t0 = performance.now();\nwork();\nconst ms = performance.now() - t0;\nexpect(ms).toBeLessThan(25);'
        )
      )
    ).toMatch(/^bound/);
    expect(TIGHT_BOUND_MS).toBe(1_000);
    // A ceiling of seconds only stops a hang.
    expect(
      timingMeasurement(
        body('const t0 = Date.now();\nwork();\nexpect(Date.now() - t0).toBeLessThan(5_000);')
      )
    ).toBeNull();
    // No real time is read under a fake clock.
    expect(
      timingMeasurement(
        body(
          'vi.useFakeTimers();\nconst t0 = Date.now();\nwork();\nexpect(Date.now() - t0).toBeLessThan(25);'
        )
      )
    ).toBeNull();
    // The CPU clock, read directly.
    expect(
      timingMeasurement(
        body(
          'const a = process.cpuUsage();\nwork();\nconst b = process.cpuUsage(a);\nexpect(b.user).toBeLessThan(budget);'
        )
      )
    ).toMatch(/^cpu/);
    expect(timingMeasurement(body('expect(1 + 1).toBe(2);'))).toBeNull();
  });

  it('the switch has two values and refuses any other', () => {
    expect(TIMING_LAWS_VARIABLE).toBe('SERVER_TIMING_LAWS');
    expect(timingLawsMode({})).toBe('together');
    expect(timingLawsMode({ SERVER_TIMING_LAWS: '' })).toBe('together');
    expect(timingLawsMode({ SERVER_TIMING_LAWS: 'alone' })).toBe('alone');
    expect(timingLawsMode({ SERVER_TIMING_LAWS: 'apart' })).toBe('apart');
    expect(() => timingLawsMode({ SERVER_TIMING_LAWS: 'Alone' })).toThrow(/alone.*apart/);
    expect(() => timingLawsMode({ SERVER_TIMING_LAWS: '1' })).toThrow();
  });
});

// ---------------------------------------------------------------------------
// The server Vitest configuration, loaded as each gate loads it.
// ---------------------------------------------------------------------------
interface LoadedConfig {
  test: {
    include: string[];
    exclude?: string[];
    fileParallelism?: boolean;
    poolOptions?: { forks?: { maxForks?: number; minForks?: number } };
    sequence: {
      sequencer: new (ctx: unknown) => {
        shard(files: Array<{ moduleId: string }>): Promise<Array<{ moduleId: string }>>;
      };
    };
  };
}

async function serverConfig(env: Record<string, string>): Promise<LoadedConfig> {
  vi.resetModules();
  for (const name of [TIMING_LAWS_VARIABLE, ...SHARD_VARIABLES, 'VITEST_MAX_THREADS'])
    vi.stubEnv(name, env[name] ?? '');
  return (await import('../server/vitest.config')).default as unknown as LoadedConfig;
}

/** What `--shard=<index>/8` keeps of `paths` under the loaded configuration's own sequencer. */
async function shardOf(config: LoadedConfig, paths: string[], index: number): Promise<string[]> {
  const Sequencer = config.test.sequence.sequencer;
  const sequencer = new Sequencer({ config: { root: SERVER, shard: { index, count: 8 } } });
  const kept = await sequencer.shard(paths.map((path) => ({ moduleId: join(SERVER, path) })));
  return kept.map((spec) => spec.moduleId.slice(SERVER.length + 1));
}

describe('the server Vitest configuration runs the timing laws alone and nowhere else', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('alone: only the timing laws, one worker, no file parallelism', async () => {
    const config = await serverConfig({ SERVER_TIMING_LAWS: 'alone', VITEST_MAX_THREADS: '6' });
    expect(config.test.include).toEqual(TIMING);
    expect(config.test.fileParallelism).toBe(false);
    // The pre-push hook's worker budget does not widen it.
    expect(config.test.poolOptions?.forks).toEqual({ maxForks: 1, minForks: 1 });
  });

  it('apart: every file except the timing laws, in parallel as before', async () => {
    const config = await serverConfig({ SERVER_TIMING_LAWS: 'apart' });
    expect(config.test.include).toEqual([
      'src/**/*.test.ts',
      'src/testing/horseRegression/**/*.test.mjs',
    ]);
    for (const path of TIMING) expect(config.test.exclude, path).toContain(path);
    // Vitest's own exclusions are kept (setting `exclude` replaces them).
    expect(config.test.exclude).toContain('**/node_modules/**');
    // Beyond those defaults (which differ by Vitest version) it excludes the timing laws and nothing else.
    const others = (config.test.exclude ?? []).filter((entry) => !TIMING_SET.has(entry));
    expect(others.length).toBeGreaterThan(0);
    for (const entry of others) expect(entry.startsWith('**/'), entry).toBe(true);
    expect(config.test.fileParallelism).toBeUndefined();
    expect(config.test.poolOptions).toBeUndefined();
  });

  it('unset: every file together, as before', async () => {
    const config = await serverConfig({});
    expect(config.test.include).toEqual([
      'src/**/*.test.ts',
      'src/testing/horseRegression/**/*.test.mjs',
    ]);
    expect(config.test.exclude).toBeUndefined();
    expect(config.test.fileParallelism).toBeUndefined();
  });

  it('a misspelt switch stops the run', async () => {
    await expect(serverConfig({ SERVER_TIMING_LAWS: 'solo' })).rejects.toThrow(
      /SERVER_TIMING_LAWS/
    );
  });

  it.each(SHARD_VARIABLES.map((name) => [name]))(
    'under %s every file runs in exactly one shard of exactly one pass',
    async (variable) => {
      const selected = ALL.filter((path) => !ALONE_BY_NAME.includes(path));
      const rest = selected.filter((path) => !TIMING_SET.has(path));
      const ran: string[] = [];
      const alone = await serverConfig({ SERVER_TIMING_LAWS: 'alone', [variable]: '1' });
      const soloShards: string[][] = [];
      for (let shard = 1; shard <= 8; shard++) {
        // Vitest hands the sequencer the files the configuration includes: the timing laws.
        const kept = await shardOf(alone, TIMING, shard);
        soloShards.push(kept);
        ran.push(...kept);
      }
      expect([...ran].sort()).toEqual(TIMING);
      const apart = await serverConfig({ SERVER_TIMING_LAWS: 'apart', [variable]: '1' });
      const parallelShards: string[][] = [];
      for (let shard = 1; shard <= 8; shard++) {
        const kept = await shardOf(apart, rest, shard);
        expect(kept.length, `parallel shard ${shard}`).toBeGreaterThan(0);
        parallelShards.push(kept);
        ran.push(...kept);
      }
      expect([...ran].sort()).toEqual(selected);
      expect(new Set(ran).size).toBe(ran.length);

      // A shard handed solo work is handed less parallel work: the estimated wall time of the eight
      // shards (solo files in full, parallel files and named solo work over the runner's cores) stays level.
      const text = read('server/src/testing/measuredTestDurations.json');
      const durations = parseMeasuredDurations(text)!;
      const preload = preloadFor(text, { [variable]: '1' });
      const weight = (path: string) =>
        ((SKIPS_ITSELF.includes(path) ? undefined : durations[path]) ?? UNMEASURED_FILE_MS) +
        PER_FILE_OVERHEAD_MS;
      const sum = (paths: string[]) => paths.reduce((total, path) => total + weight(path), 0);
      const wall = soloShards.map(
        (solo, i) =>
          sum(solo) + (sum(parallelShards[i]) + (preload[String(i + 1)] ?? 0)) / SOLO_TO_SHARED
      );
      const heaviest = Math.max(...selected.map(weight));
      expect(Math.max(...wall) - Math.min(...wall)).toBeLessThanOrEqual(heaviest);
      expect(Math.max(...wall) / Math.min(...wall)).toBeLessThan(1.5);
    },
    120_000
  );

  it('the placement is the pure functions of measuredShards, with one conversion rate', () => {
    expect(SOLO_TO_SHARED).toBe(SOLO_WEIGHT_MULTIPLIER);
    const durations = { 'src/a.test.ts': 600_000, 'src/b.test.ts': 2_000 };
    const solo = assignSoloFiles(['src/a.test.ts', 'src/b.test.ts'], 2, durations, { '1': 3_350 });
    // Shard 1 already runs 1 s of named work alone, so the long file goes to shard 2.
    expect(solo.get('src/a.test.ts')).toBe(2);
    expect(solo.get('src/b.test.ts')).toBe(1);
    const preload = preloadWithSoloFiles(['src/a.test.ts', 'src/b.test.ts'], 2, durations, {
      '1': 3_350,
    });
    expect(preload['1']).toBeCloseTo(3_350 + (2_000 + PER_FILE_OVERHEAD_MS) * SOLO_TO_SHARED, 6);
    expect(preload['2']).toBeCloseTo((600_000 + PER_FILE_OVERHEAD_MS) * SOLO_TO_SHARED, 6);
    // The parallel files then go to the shard that is not holding the ten-minute file.
    const parallel = assignMeasuredShards(
      ['src/c.test.ts', 'src/d.test.ts', 'src/e.test.ts'],
      2,
      durations,
      preload
    );
    expect([...parallel.values()]).toEqual([1, 1, 1]);
  });
});

// ---------------------------------------------------------------------------
// The two hosted gates, run as the runner runs them, against a recording npm.
// ---------------------------------------------------------------------------
type Step = { name?: string; run?: string; 'working-directory'?: string };
const stepRun = (steps: Step[], name: string): string => {
  const step = steps.find((s) => s.name === name);
  expect(step, name).toBeTruthy();
  return String(step!.run);
};
const prequalification = parse(read('.github/workflows/engine-release-prequalification.yml'));
const ci = parse(read('.github/workflows/ci.yml'));
const GATES: Array<[string, string, number]> = [
  [
    'engine release prequalification',
    stepRun(prequalification.jobs.qualify.steps, 'Compile and test the exact server tree'),
    8,
  ],
  [
    'pull request Server Engine shards',
    stepRun(ci.jobs.server_shards.steps, 'Full server test suite'),
    14,
  ],
];

function runGate(command: string, shard: number, failing?: 'alone' | 'apart') {
  const directory = mkdtempSync(join(tmpdir(), 'timing-laws-gate-'));
  const binaries = join(directory, 'bin');
  const callsPath = join(directory, 'calls');
  mkdirSync(binaries);
  mkdirSync(join(directory, 'node_modules'));
  writeFileSync(callsPath, '');
  writeFileSync(
    join(binaries, 'npm'),
    `#!/usr/bin/env bash
set -eu
printf '%s %s\\n' "\${SERVER_TIMING_LAWS:-unset}" "$*" >> "$TIMING_GATE_CALLS"
if [ "\${SERVER_TIMING_LAWS:-unset}" = "\${TIMING_GATE_FAILS:-none}" ]; then exit 23; fi
`,
    { mode: 0o755 }
  );
  try {
    const result = spawnSync('bash', ['-e', '-c', command], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        PATH: `${binaries}:${process.env.PATH}`,
        RELEASE_TEST_SHARD: String(shard),
        SERVER_TEST_SHARD: String(shard),
        NM_CACHE_HIT: 'true',
        SERVER_TIMING_LAWS: '',
        TIMING_GATE_CALLS: callsPath,
        TIMING_GATE_FAILS: failing ?? 'none',
      },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      calls: readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe.each(GATES)('%s measures the timing laws alone', (_name, command, count) => {
  it('runs them once per shard, before the parallel run, which leaves them out', () => {
    for (let shard = 1; shard <= count; shard++) {
      const result = runGate(command, shard);
      expect(result.status, result.stderr).toBe(0);
      const sharded = result.calls.filter((call) => call.includes('--shard='));
      // Exactly two sharded runs: the timing laws alone, then everything else.
      expect(sharded).toHaveLength(2);
      expect(sharded[0]).toBe(`alone test -- --shard=${shard}/${count}`);
      expect(sharded[1].startsWith('apart test -- ')).toBe(true);
      expect(sharded[1]).toContain(`--shard=${shard}/${count}`);
      // Neither is forgiven an empty selection: a tree with no timing law at all is a broken rule, and it fails.
      for (const call of sharded) expect(call).not.toContain('passWithNoTests');
      // The files already run alone by name stay out of both sharded runs' selections.
      for (const path of ALONE_BY_NAME) expect(sharded[1]).toContain(`--exclude ${path}`);
      // Every other test run of the step names exactly one file, which therefore has its process to itself,
      // and that file is not a timing law (it would run twice).
      for (const call of result.calls.filter((c) => c.includes(' test') && !sharded.includes(c))) {
        const named = /^unset test -- (src\/\S+)$/.exec(call);
        expect(named, call).not.toBeNull();
        expect(TIMING_SET.has(named![1]), call).toBe(false);
      }
    }
  });

  it('a failed timing law stops the gate before the parallel run starts', () => {
    const result = runGate(command, 3, 'alone');
    expect(result.status).toBe(23);
    expect(result.calls.some((call) => call.startsWith('apart '))).toBe(false);
  });

  it('a failure of the parallel run still fails the gate', () => {
    expect(runGate(command, 3, 'apart').status).toBe(23);
  });
});

describe('no workflow runs a timing law by name among other files', () => {
  it('names none of them', () => {
    const directory = join(ROOT, '.github/workflows');
    for (const name of readdirSync(directory).filter((n) => /\.ya?ml$/.test(n))) {
      const text = readFileSync(join(directory, name), 'utf8');
      for (const path of TIMING) expect(text.includes(path), `${name} names ${path}`).toBe(false);
    }
  });

  // The second ci.yml pair is server_repository_readers (2026-12-24): the tests
  // that read files outside server/, in the same two halves.
  it('the sharded gates are the only places a workflow starts the server project', () => {
    const directory = join(ROOT, '.github/workflows');
    const whole: string[] = [];
    for (const name of readdirSync(directory).filter((n) => /\.ya?ml$/.test(n))) {
      for (const line of readFileSync(join(directory, name), 'utf8').split('\n')) {
        const command = line.replace(/#.*$/, '').trim();
        if (/SERVER_TIMING_LAWS=/.test(command)) whole.push(`${name}: ${command}`);
      }
    }
    expect(whole.sort()).toEqual([
      'ci.yml: export SERVER_TIMING_LAWS=alone',
      'ci.yml: export SERVER_TIMING_LAWS=alone',
      'ci.yml: export SERVER_TIMING_LAWS=apart',
      'ci.yml: export SERVER_TIMING_LAWS=apart',
      'engine-release-prequalification.yml: export SERVER_TIMING_LAWS=alone',
      'engine-release-prequalification.yml: export SERVER_TIMING_LAWS=apart',
    ]);
  });
});

// ---------------------------------------------------------------------------
// The pre-push hook: every server Vitest run goes through the wrapper.
// ---------------------------------------------------------------------------
const WRAPPER = 'scripts/ci/server-timing-laws-first.sh';

function runWrapper(script: string, args: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'timing-laws-first-'));
  const vitest = join(directory, 'vitest');
  const callsPath = join(directory, 'calls');
  writeFileSync(callsPath, '');
  writeFileSync(
    vitest,
    `#!/usr/bin/env bash\nprintf '%s %s\\n' "\${SERVER_TIMING_LAWS:-unset}" "$*" >> "$TIMING_FIRST_CALLS"\n${script}\n`
  );
  chmodSync(vitest, 0o755);
  try {
    const result = spawnSync('bash', [join(ROOT, WRAPPER), vitest, ...args], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, TIMING_FIRST_CALLS: callsPath, TMPDIR: directory },
    });
    return {
      status: result.status,
      stdout: result.stdout,
      calls: readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean),
      left: readdirSync(directory).filter((n) => n.startsWith('ca-timing-laws.')),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('the pre-push hook measures the timing laws alone', () => {
  const hook = read('.husky/pre-push');
  const gate = hook.slice(
    hook.indexOf('\nSERVER_VITEST="$CA_TREE_TOP/server/node_modules/.bin/vitest"')
  );

  it('a selection with timing laws runs them alone first, then the rest, which may be empty', () => {
    const result = runWrapper('echo " Test Files  2 passed (2)"', ['run', 'src/a.test.ts']);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      'alone run src/a.test.ts',
      'apart run src/a.test.ts --passWithNoTests',
    ]);
    expect(result.left).toEqual([]);
  });

  it('a selection that already carries --passWithNoTests is not given it twice (Vitest refuses a repeated flag)', () => {
    const script = [
      'n=0; for a in "$@"; do [ "$a" = --passWithNoTests ] && n=$((n+1)); done',
      'if [ "$n" -gt 1 ]; then echo \'Error: Expected a single value for option "--passWithNoTests"\'; exit 1; fi',
      'echo " Test Files  2 passed (2)"',
    ].join('\n');
    const result = runWrapper(script, ['related', '--run', 'src/x.ts', '--passWithNoTests']);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      'alone related --run src/x.ts --passWithNoTests',
      'apart related --run src/x.ts --passWithNoTests',
    ]);
  });

  it('a selection with no timing law runs once more, unchanged, and keeps its verdict', () => {
    const script = [
      'if [ "${SERVER_TIMING_LAWS:-}" = alone ]; then echo "No test files found, exiting with code 1"; exit 1; fi',
      'exit 7',
    ].join('\n');
    const result = runWrapper(script, ['related', '--run', 'src/x.ts']);
    expect(result.calls).toEqual(['alone related --run src/x.ts', 'apart related --run src/x.ts']);
    // An empty whole selection still fails, as it did before: the second run is not forgiven.
    expect(result.status).toBe(7);
  });

  it('a failed timing law is the verdict, and the parallel run does not start', () => {
    const result = runWrapper('echo " FAIL  src/a.test.ts"; exit 1', ['run', 'src/a.test.ts']);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual(['alone run src/a.test.ts']);
    expect(result.stdout).toContain('FAIL  src/a.test.ts');
  });

  it('a failure of the rest fails the push', () => {
    const script = 'if [ "${SERVER_TIMING_LAWS:-}" = apart ]; then exit 5; fi; echo ok';
    expect(runWrapper(script, ['run', 'src/a.test.ts']).status).toBe(5);
  });
});
