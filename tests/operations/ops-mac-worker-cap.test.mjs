import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOpsMacWorkerCap } from '../../scripts/lib/ops-mac-worker-cap.mjs';

test('explicit VITEST_MAX_WORKERS or VITEST_MAX_THREADS overrides dynamic cap', () => {
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Volumes/SmarterWork/worktree',
      pressureLevel: 4,
      swapUsedMb: 20_000,
      explicitMaxWorkers: '6',
    }),
    6
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 4,
      cwd: '/Volumes/SmarterWork/worktree',
      explicitMaxThreads: '10',
    }),
    4
  );
});

test('critical memory pressure or heavy swap caps to 1 worker on macOS', () => {
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Users/smarter.poker/repo',
      pressureLevel: 4,
      swapUsedMb: 512,
    }),
    1
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Users/smarter.poker/repo',
      pressureLevel: 1,
      swapUsedMb: 16_384,
    }),
    1
  );
});

test('warn pressure, moderate swap, or >=4 active worktrees cap to 2 workers on macOS', () => {
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Volumes/SmarterWork/wt',
      pressureLevel: 2,
      swapUsedMb: 0,
    }),
    2
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Users/smarter.poker/repo',
      pressureLevel: 1,
      swapUsedMb: 4096,
    }),
    2
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Users/smarter.poker/repo',
      pressureLevel: 1,
      swapUsedMb: 0,
      activeWorktrees: 4,
    }),
    2
  );
});

test('/Volumes/ external SSD or 2-3 worktrees cap sensibly to <= 4 workers on 28-core Mac', () => {
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Volumes/SmarterWork/agent-work/wt1',
      pressureLevel: 1,
      swapUsedMb: 0,
      activeWorktrees: 1,
    }),
    4
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Users/smarter.poker/repo',
      pressureLevel: 1,
      swapUsedMb: 0,
      activeWorktrees: 2,
    }),
    4
  );
});

test('CI, non-macOS, and idle single internal-disk Mac runs stay uncapped (undefined)', () => {
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'linux',
      availableCpus: 16,
      cwd: '/Volumes/fake',
      pressureLevel: 4,
    }),
    undefined
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Volumes/SmarterWork/wt',
      ci: true,
    }),
    undefined
  );
  assert.equal(
    computeOpsMacWorkerCap({
      platform: 'darwin',
      availableCpus: 28,
      cwd: '/Users/smarter.poker/repo',
      pressureLevel: 1,
      swapUsedMb: 0,
      activeWorktrees: 1,
    }),
    undefined
  );
});
