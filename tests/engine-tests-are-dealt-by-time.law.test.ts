/**
 * LAW: the engine tests are dealt by time, and every one runs exactly once (2026-12-25).
 *
 * An engine pull request took 24 to 30 minutes to merge. Its server test files were already dealt by
 * measured time (server/src/testing/measuredShards.ts), so the slowest of the eight shards was a different one each
 * run: it was a slow machine, not a bad deal. What held it up was (a) too few machines, (b) a table two weeks old, and
 * (c) one timing law of 190 cases that runs alone for 490 to 867 seconds, longer than a whole shard ought to take. The
 * money suites keep their ten machines; their steps are only checked here.
 *
 * More machines and moved steps are only safe while nothing falls between them. This law reads the real workflow and
 * the real files: every server test file is in exactly one shard of exactly one pass, at the workflow's own count;
 * every money suite is on one existing shard; and no single file is longer than its shard's fair share again.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { completeShardJobs } from '../scripts/ops/refresh-server-test-durations.mjs';
import {
  assignMeasuredShards,
  assignSoloFiles,
  parseMeasuredDurations,
  PER_FILE_OVERHEAD_MS,
  preloadFor,
  preloadWithSoloFiles,
  SOLO_TO_SHARED,
  UNMEASURED_FILE_MS,
} from '../server/src/testing/measuredShards';
import { timingLawFiles } from '../server/src/testing/timingLaws';
import { allShards } from './helpers/ciShards';

type Step = { name?: string; if?: string; run?: string; uses?: string; env?: object };
const { jobs } = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const engine = jobs.server_shards;
const money = jobs.accounting_postgres;
const COUNT: number = allShards(engine.strategy.matrix.shard).length;
const oneTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

const text = readFileSync('server/src/testing/measuredTestDurations.json', 'utf8');
const durations = parseMeasuredDurations(text)!;
const walk = (dir: string): string[] =>
  readdirSync(join('server', dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(`${dir}/${entry.name}`)
      : entry.name.endsWith('.test.ts') ||
          (dir.includes('src/testing/horseRegression') && entry.name.endsWith('.test.mjs'))
        ? [`${dir}/${entry.name}`]
        : []
  );
const files = walk('src').sort();
const alone = timingLawFiles('server');
const together = files.filter((file) => !alone.includes(file));
const preload = preloadFor(text, { SERVER_TEST_SHARD: '1' });
const solo = (paths: string[]) => assignSoloFiles(paths, COUNT, durations, preload);
const shared = (paths: string[]) =>
  assignMeasuredShards(
    paths,
    COUNT,
    durations,
    preloadWithSoloFiles(alone, COUNT, durations, preload)
  );
const weight = (file: string) => (durations[file] ?? UNMEASURED_FILE_MS) + PER_FILE_OVERHEAD_MS;

describe('the server test files', () => {
  it('the workflow runs every shard it counts, and says the same count everywhere', () => {
    expect(allShards(engine.strategy.matrix.shard)).toEqual(oneTo(COUNT));
    expect(engine.strategy['max-parallel']).toBe(COUNT);
    expect(engine.strategy['fail-fast']).toBe(false);
    expect(engine.name).toBe(`Server Engine shard \${{ matrix.shard }}/\${{ strategy.job-total }}`);
    const { run } = engine.steps.find((s: Step) => s.name === 'Full server test suite');
    // Once for the timing laws alone, once for everything else, by the machines that started.
    expect(run.match(/--shard="\S+"/g)).toEqual(
      Array(2).fill('--shard="$SERVER_TEST_SHARD/$SERVER_TEST_SHARDS"')
    );
    const admitted = new RegExp(/=~ (\S+) \]\]/.exec(run)![1]);
    for (const n of oneTo(COUNT)) expect(admitted.test(String(n)), String(n)).toBe(true);
    for (const n of [0, COUNT + 1, '', 'x', '1 2']) expect(admitted.test(String(n))).toBe(false);
  });

  it('every file is in exactly one shard of exactly one pass, and no shard is empty', () => {
    expect(files.length).toBeGreaterThan(3000);
    expect([...alone, ...together].sort()).toEqual(files);
    for (const [paths, dealt] of [
      [alone, solo(alone)],
      [together, shared(together)],
    ] as const) {
      expect([...dealt.keys()].sort()).toEqual([...paths].sort());
      for (const shard of dealt.values()) expect(oneTo(COUNT)).toContain(shard);
    }
    const parallel = shared(together);
    for (const n of oneTo(COUNT)) expect([...parallel.values()], `shard ${n}`).toContain(n);
    // Only a shard with named work of its own may have no timing law (Vitest passes an empty shard).
    const first = solo(alone);
    for (const n of oneTo(COUNT))
      if (!(String(n) in preload)) expect([...first.values()], `solo shard ${n}`).toContain(n);
  });

  it('a new file is placed without anyone naming it', () => {
    expect(
      solo([...alone, 'src/new/isFast.law.test.ts']).get('src/new/isFast.law.test.ts')
    ).toBeGreaterThan(0);
    expect(shared([...together, 'src/new/a.test.ts']).get('src/new/a.test.ts')).toBeGreaterThan(0);
  });

  it('no timing law is longer than a shard: it runs alone, so no other shard can help it', () => {
    const total =
      alone.reduce((sum, file) => sum + weight(file), 0) +
      together.reduce((sum, file) => sum + weight(file), 0) / SOLO_TO_SHARED;
    const share = total / COUNT;
    const longest = alone.reduce((a, b) => (weight(a) > weight(b) ? a : b));
    // One file of 678 s against a share of 440 s is what this found (aStagedOmahaOptionHasNoSlowTail).
    expect(weight(longest), `split ${longest} into parts, as that law is`).toBeLessThan(share);
  });
});

describe('the money suites', () => {
  const steps: Step[] = money.steps;
  const named = (step: Step) =>
    [...String(step.if ?? '').matchAll(/matrix\.shard == (\d+)/g)].map((m) => Number(m[1]));

  it('every step that names a shard names one that runs, and every shard has suites', () => {
    const shards = allShards(money.strategy.matrix.shard);
    expect(shards).toEqual(oneTo(shards.length));
    expect(money.name).toBe(
      `Accounting transactions (PostgreSQL 17) shard \${{ matrix.shard }}/${shards.length}`
    );
    for (const step of steps) for (const n of named(step)) expect(shards, step.name).toContain(n);
    for (const n of shards)
      expect(
        steps.filter((s) => s.run && named(s).length === 1 && named(s)[0] === n).length,
        `shard ${n}`
      ).toBeGreaterThan(0);
    const installer = steps.find((s) => s.name?.startsWith('Install PostgreSQL 17 tools'))!;
    const arms = [...installer.run!.matchAll(/^ {2}([\d|]+)\)$/gm)].flatMap((m) => m[1].split('|'));
    expect(arms.map(Number).sort((a, b) => a - b)).toEqual(shards);
  });

  it('no suite command is run twice', () => {
    const runs = steps
      .filter((s) => s.run && named(s).length === 1)
      .map((s) => JSON.stringify([s.run!.trim(), s.env ?? {}]));
    expect(runs.length).toBeGreaterThan(200);
    expect(runs.filter((run, i) => runs.indexOf(run) !== i)).toEqual([]);
  });
});

describe('the table is refreshed from whole runs only', () => {
  const line = (n: number, of: number, conclusion = 'success', name = 'Server Engine shard ') =>
    `${100 + n}\t${conclusion}\t${name}${n}/${of}${name.endsWith('(') ? ')' : ''}`;
  it('reads either workflow, at whatever count it ran', () => {
    const ci = [
      ...oneTo(16).map((n) => line(n, 16)),
      '9\tsuccess\tServer Engine (typecheck + tests)',
    ];
    expect(completeShardJobs(ci.join('\n'))).toHaveLength(16);
    const release = oneTo(8).map((n) => line(n, 8, 'success', 'Qualify exact engine ('));
    expect(completeShardJobs(release.join('\n'))).toHaveLength(8);
  });
  it('refuses a run with a missing or failed shard', () => {
    expect(() =>
      completeShardJobs(
        oneTo(15)
          .map((n) => line(n, 16))
          .join('\n')
      )
    ).toThrow(/found 15/);
    const failed = oneTo(16).map((n) => line(n, 16, n === 4 ? 'failure' : 'success'));
    expect(() => completeShardJobs(failed.join('\n'))).toThrow(/found 15/);
    expect(() => completeShardJobs('')).toThrow(/found 0/);
  });
});
