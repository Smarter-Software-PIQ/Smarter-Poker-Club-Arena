import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  finalizeRetention,
  RetainedOriginMovedError,
  retainedRuntimeSupersededBy,
} from '../../scripts/ci/client-runtime-retention.mjs';
import {
  HOLD_STEP,
  heldBeforeOrigin,
  RETENTION_STAND_DOWN_STEP,
  retentionOvertaken,
} from '../../scripts/ci/publisher-job-identity.mjs';
import { nothingPublished } from '../../scripts/ci/club-create-publication-mode.mjs';

// 2026-12-25: 51899837026 retained cbd7a450 for 23530580; 51899874719 published
// e04be4d5, which contains 23530580, first. The run failed and paged.
const receipt = {
  runtimeSha: 'c'.repeat(40),
  verificationSha: '2'.repeat(40),
  originalPublisherRunId: '51897820859',
};
const newer = 'e'.repeat(40);
const movedTo = (...shas) =>
  new RetainedOriginMovedError(
    'The actual origin no longer serves retained runtime.',
    shas.map((caSha) => ({ caSha }))
  );
const finalize = (error, contains) =>
  finalizeRetention(receipt, {
    requireCurrent: async () => {
      throw error;
    },
    readmit: async () => {
      throw new Error('not an ancestor');
    },
    supersededBy: (moved, held) => retainedRuntimeSupersededBy(moved, held, contains),
  });

test('a retention overtaken by a publication that contains it has nothing to do', async () => {
  assert.deepEqual(await finalize(movedTo(newer, newer), () => true), { supersededBy: newer });
});
test('an origin that does not carry this commit, or is mid-move, still fails', async () => {
  const lacksSource = (ancestor) => ancestor !== receipt.verificationSha;
  await assert.rejects(
    finalize(movedTo(newer, newer), lacksSource),
    /was refused: not an ancestor/
  );
  await assert.rejects(
    finalize(movedTo(newer, receipt.runtimeSha), () => true),
    /was refused/
  );
  await assert.rejects(
    finalize(new Error('unreadable'), () => true),
    /unreadable/
  );
});

const inside = 'client-publication / production / ';
const steps = (...rows) =>
  rows.map(([name, conclusion]) => ({ name, conclusion, status: 'completed' }));
const job = (name, conclusion, own = []) => ({ name, conclusion, status: 'completed', steps: own });
const overtaken = () => [
  job('publish-needed', 'success', steps(['a', 'success'])),
  job('client-publication / admit', 'success', steps(['a', 'success'])),
  job(
    'client-publication / Validate The Selected Client Publication Source',
    'success',
    steps(['a', 'success'])
  ),
  job('client-publication / client-tests (1)', 'success', steps(['a', 'success'])),
  job('client-publication / build-and-store', 'skipped'),
  job('build-record-gateway', 'skipped'),
  job('production', 'skipped'),
  job(
    `${inside}retain-runtime`,
    'success',
    steps([RETENTION_STAND_DOWN_STEP, 'success'], ['Record qualified retained runtime', 'skipped'])
  ),
  job(`${inside}publish-to-origin`, 'skipped'),
  job(`${inside}Put players back on the last good client`, 'skipped'),
];
const raw = (jobs) => JSON.stringify({ total_count: jobs.length, jobs });

test('both certificates read that run as nothing published', () => {
  assert.equal(retentionOvertaken(overtaken(), 'success'), true);
  assert.equal(nothingPublished(raw(overtaken())), true);
});
test('a real retention, a touched writer, a failure or an unknown job is not that shape', () => {
  assert.equal(retentionOvertaken(overtaken(), 'failure'), false);
  for (const change of [
    (r) => (r[7].steps[0].conclusion = 'skipped'),
    (r) => (r[7].steps[1].conclusion = 'success'),
    (r) => (r[7].conclusion = 'failure'),
    (r) => (r[8] = job(r[8].name, 'success', steps(['a', 'success']))),
    (r) => (r[8] = job(r[8].name, 'skipped', steps(['a', 'success']))),
    (r) => (r[9] = job(r[9].name, 'success', steps(['a', 'success']))),
    (r) => (r[4] = job(r[4].name, 'success', steps(['a', 'success']))),
    (r) => r.push(job('some-new-writer', 'success', steps(['a', 'success']))),
    (r) => r.splice(7, 1),
  ]) {
    const jobs = overtaken();
    change(jobs);
    assert.equal(retentionOvertaken(jobs, 'success'), false, change.toString());
    assert.equal(nothingPublished(raw(jobs)), false, change.toString());
  }
});

test('the workflows use the proof step and the shared reading', () => {
  const read = (name) =>
    readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
  const publisher = read('publish-club-arena-transaction.yml');
  const job = publisher.slice(publisher.indexOf('  retain-runtime:'), publisher.indexOf('  #\n'));
  assert.ok(
    job.includes(
      `- name: ${RETENTION_STAND_DOWN_STEP}\n        if: steps.retained_verified.outputs.superseded == 'true'`
    )
  );
  assert.equal(job.split("if: steps.retained_verified.outputs.superseded != 'true'").length - 1, 3);
  assert.match(
    read('post-deploy-e2e.yml'),
    /\|\| retentionOvertaken\(payload\.jobs, process\.env\.SOURCE_CONCLUSION\)/
  );
});

// 2026-12-28: 52230453991 was held before it had the origin key; its certificate failed.
const held = () => [
  job('publish-needed', 'success', steps(['a', 'success'])),
  job('client-publication / build-and-store', 'success', steps(['a', 'success'])),
  job('production', 'skipped'),
  job(
    `${inside}publish-to-origin`,
    'failure',
    steps(
      ['Verify the live database accepts this client', 'success'],
      [HOLD_STEP, 'failure'],
      ['Install the origin key and pin the host key', 'skipped'],
      ['Publish through the host-owned immutable transaction', 'skipped'],
      ['Remove origin credentials and control sockets', 'success']
    )
  ),
  job(`${inside}Put players back on the last good client`, 'skipped'),
];
test('a publication held before the origin has nothing to certify; anything further is a fault', () => {
  assert.equal(heldBeforeOrigin(held(), 'failure'), true);
  assert.equal(heldBeforeOrigin(held(), 'success'), false);
  for (const change of [
    (r) => (r[3].steps[1].conclusion = 'success'),
    (r) => (r[3].steps[2].conclusion = 'success'),
    (r) => (r[3].steps[3].conclusion = 'failure'),
    (r) => r[3].steps.splice(3, 1),
    (r) => (r[1].conclusion = 'failure'),
    (r) => (r[4].status = 'in_progress'),
    (r) => r.push(r[3]),
    (r) => r.splice(3, 1),
  ]) {
    const jobs = held();
    change(jobs);
    assert.equal(heldBeforeOrigin(jobs, 'failure'), false, change.toString());
  }
  const read = (name) =>
    readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
  const whole = read('publish-club-arena-transaction.yml');
  const publisher = whole.slice(whole.indexOf('\n  publish-to-origin:'));
  const at = [
    HOLD_STEP,
    'Install the origin key and pin the host key',
    'Publish through the host-owned immutable transaction',
  ].map((name) => publisher.indexOf(`- name: ${name}\n`));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], 'the hold comes before the origin key');
  assert.match(
    read('post-deploy-e2e.yml'),
    /\|\| heldBeforeOrigin\(payload\.jobs, process\.env\.SOURCE_CONCLUSION\)/
  );
});
