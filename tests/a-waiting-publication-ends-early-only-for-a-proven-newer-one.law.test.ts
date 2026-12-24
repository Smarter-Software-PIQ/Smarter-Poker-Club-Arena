/**
 * 2026-12-24: a waiting publication ends early for a newer one only when that
 * one is proven and still in line. Order comes from the commits, never the clock.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { it as test } from 'vitest';
import {
  MAX_CANDIDATES,
  STAND_DOWN_STEP,
  carriesSafely,
  findSuccessor,
  isProven,
  readByAGate,
  targetOf,
} from '../scripts/ci/publish-superseded-by-newer.mjs';

// Main in commit order: A, then B, then C, then D.
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(40));
const MAIN = [A, B, C, D];
const compare =
  (files = [{ filename: 'src/pages/Lobby.tsx' }]) =>
  async (from: string, to: string) => {
    const by = MAIN.indexOf(to) - MAIN.indexOf(from);
    return by > 0
      ? { status: 'ahead', ahead_by: by, behind_by: 0, files }
      : { status: by ? 'behind' : 'identical', ahead_by: 0, behind_by: -by, files: [] };
  };
const done = (name: string, conclusion: string | null = 'success', steps: any[] = []) => ({
  name: `client-publication / ${name}`,
  status: 'completed',
  conclusion,
  steps,
});
const waitingForLock = {
  name: 'client-publication / production / publish-to-origin',
  status: 'queued',
  conclusion: null,
};
const record = (jobs: any[]) => ({ total_count: jobs.length, jobs });
const proven = ({ tests, build, extra = [waitingForLock] }: Record<string, any> = {}) =>
  record([
    done('admit'),
    done('Validate The Selected Client Publication Source'),
    build ?? done('build-and-store', 'success', [{ name: STAND_DOWN_STEP, conclusion: 'skipped' }]),
    ...(tests ?? Array.from({ length: 16 }, (_, i) => done(`client-tests (${i + 1})`))),
    ...extra,
  ]);
const bundle = (sha: string) => [{ name: `club-arena-dist-${sha}`, expired: false }];

/** others: { [runId]: { sha, jobs, created } } */
const ask = (
  target: string,
  others: Record<string, any>,
  over: Record<string, any> = {}
): Promise<any> =>
  findSuccessor({
    target,
    runId: '1',
    runs: async () => [
      { id: 1, head_branch: 'main', status: 'in_progress', created_at: '2026-12-24T10:00:00Z' },
      ...Object.entries(others).map(([id, o]) => ({
        id: Number(id),
        head_branch: 'main',
        status: o.status ?? 'in_progress',
        created_at: o.created ?? '2026-12-24T10:05:00Z',
      })),
    ],
    artifacts: async (id: number) => (others[id].sha ? bundle(others[id].sha) : []),
    jobs: async (id: number) => {
      if (others[id].jobs instanceof Error) throw others[id].jobs;
      return others[id].jobs ?? proven();
    },
    compare: compare(),
    ...over,
  });

test('a waiting run ends early for a newer proven run', async () => {
  assert.deepEqual(await ask(A, { 2: { sha: B } }), { runId: '2', sha: B });
});

test('out of order: the older commit started later and still stands down; the newer never does', async () => {
  const created = '2026-12-24T09:00:00Z'; // the newer commit's run is the OLDER run
  assert.equal((await ask(A, { 2: { sha: B, created } })).sha, B);
  assert.equal(await ask(B, { 2: { sha: A } }), null);
  assert.equal(await ask(A, { 2: { sha: A } }), null, 'the same commit is not newer');
});

test('of any set of waiting proven runs exactly the newest is left', async () => {
  const ids: Record<string, number> = { [A]: 11, [B]: 12, [C]: 13, [D]: 14 };
  const left: string[] = [];
  for (const me of MAIN) {
    const others = Object.fromEntries(
      MAIN.filter((x) => x !== me).map((x) => [ids[x], { sha: x }])
    );
    if (!(await ask(me, others))) left.push(me);
  }
  assert.deepEqual(left, [D]);
});

test('a failed newest strands nobody', async () => {
  const lost = [
    proven({ extra: [{ ...waitingForLock, status: 'completed', conclusion: 'failure' }] }),
    proven({ extra: [{ ...waitingForLock, status: 'completed', conclusion: 'cancelled' }] }),
    proven({ extra: [done('production', 'cancelled')] }),
    proven({ build: done('build-and-store', 'failure') }),
    proven({
      tests: Array.from({ length: 16 }, (_, i) =>
        done(`client-tests (${i + 1})`, i === 4 ? 'failure' : 'success')
      ),
    }),
  ];
  for (const jobs of lost) assert.equal(await ask(A, { 2: { sha: C, jobs } }), null);
  // The next newest good one is still found past the failed newest.
  assert.deepEqual(
    await ask(A, {
      3: { sha: C, jobs: lost[0], created: '2026-12-24T10:09:00Z' },
      2: { sha: B },
    }),
    { runId: '2', sha: B }
  );
});

test('a newer run that is still testing or building does not count yet', async () => {
  const shard = (i: number, over: object) => ({ ...done(`client-tests (${i + 1})`), ...over });
  const running = { status: 'in_progress', conclusion: null };
  for (const jobs of [
    proven({ tests: Array.from({ length: 16 }, (_, i) => shard(i, i === 15 ? running : {})) }),
    proven({ tests: Array.from({ length: 15 }, (_, i) => shard(i, {})) }),
    proven({ build: { ...done('build-and-store'), ...running } }),
  ])
    assert.equal(await ask(A, { 2: { sha: B, jobs } }), null);
  assert.equal(await ask(A, { 2: { sha: null } }), null, 'no bundle yet');
});

test('a run whose tree was already proven has one skipped test job, and counts', () => {
  assert.equal(isProven(proven({ tests: [done('client-tests', 'skipped')] })), true);
  assert.equal(isProven(proven({ extra: [] })), true, 'about to ask for the lock');
  assert.equal(
    isProven(proven({ extra: [{ ...waitingForLock, status: 'in_progress' }] })),
    true,
    'already uploading'
  );
});

test('a run that itself stood down carries nothing', () => {
  const build = done('build-and-store', 'success', [
    { name: STAND_DOWN_STEP, conclusion: 'success' },
  ]);
  assert.equal(isProven(proven({ build })), false);
});

test('a newer run an origin gate could refuse does not end this one', async () => {
  for (const filename of [
    'src/components/legal/legalDates.ts',
    '.github/workflows/publish-club-arena-transaction.yml',
    'scripts/ci/check-terms-revision-publication.mjs',
    'scripts/ci/hold-publish-while-entry-is-failing.mjs',
    'server/package-lock.json',
  ]) {
    assert.ok(readByAGate(filename), filename);
    assert.equal(await ask(A, { 2: { sha: B } }, { compare: compare([{ filename }]) }), null);
  }
  const renamed = [{ filename: 'x.ts', previous_filename: 'src/components/legal/legalDates.ts' }];
  assert.equal(await ask(A, { 2: { sha: B } }, { compare: compare(renamed) }), null);
});

test('anything unreadable means carry on', async () => {
  assert.equal(await ask(A, { 2: { sha: B, jobs: new Error('403 rate limit') } }), null);
  assert.equal(isProven({ total_count: 101, jobs: proven().jobs }), false);
  assert.equal(isProven(null), false);
  assert.equal(carriesSafely(null).ok, false);
  assert.equal(
    carriesSafely({ status: 'diverged', ahead_by: 1, behind_by: 1, files: [] }).ok,
    false
  );
  assert.equal(
    carriesSafely({
      status: 'ahead',
      ahead_by: 1,
      behind_by: 0,
      files: Array(300).fill({ filename: 'x' }),
    }).ok,
    false
  );
  assert.equal(targetOf([...bundle(A), ...bundle(B)]), null);
  assert.equal(await ask('not-a-sha', { 2: { sha: B } }), null);
  // One unreadable run does not hide a readable one.
  assert.equal(
    (
      await ask(A, {
        3: { sha: C, jobs: new Error('x'), created: '2026-12-24T11:00:00Z' },
        2: { sha: B },
      })
    ).sha,
    B
  );
});

test('finished runs are ignored and the number of reads is bounded', async () => {
  assert.equal(await ask(A, { 2: { sha: B, status: 'completed' } }), null);
  let reads = 0;
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 2, { sha: null }]));
  await ask(A, many, {
    artifacts: async () => {
      reads += 1;
      return [];
    },
  });
  assert.equal(reads, MAX_CANDIDATES);
});

test('the script only ever reads: it cancels, reruns and dispatches nothing', () => {
  const source = readFileSync('scripts/ci/publish-superseded-by-newer.mjs', 'utf8');
  assert.doesNotMatch(source, /--method|-X\b|'POST'|\/cancel|\/rerun|dispatches/);
});

test('both looks come before the lock, cancel nothing, and only a yes skips the rest', () => {
  const { jobs } = parse(readFileSync('.github/workflows/publish-club-arena-client.yml', 'utf8'));
  for (const key of ['admit', 'build-and-store']) {
    const look = jobs[key].steps.find((step: any) => step.id === 'newer');
    assert.equal(look['continue-on-error'], true, `${key}: an unreadable answer publishes`);
    assert.match(look.run, /publish-superseded-by-newer\.mjs/);
    assert.deepEqual(jobs[key].permissions, { contents: 'read', actions: 'read' });
    assert.equal(jobs[key].outputs.superseded, '${{ steps.newer.outputs.superseded }}');
    assert.match(jobs.production.if, new RegExp(`needs\\.${key}\\.outputs\\.superseded != 'true'`));
  }
  for (const key of ['client-tests', 'build-and-store'])
    assert.match(jobs[key].if, /needs\.admit\.outputs\.superseded != 'true'/);
  assert.equal(jobs['build-and-store'].steps.at(-1).name, STAND_DOWN_STEP);
  assert.equal(jobs['build-and-store'].steps.at(-1).if, "steps.newer.outputs.superseded == 'true'");
  assert.equal(jobs.production.concurrency['cancel-in-progress'], false);
  assert.match(jobs.admit.steps[0].with['sparse-checkout'], /publish-superseded-by-newer\.mjs/);
});
