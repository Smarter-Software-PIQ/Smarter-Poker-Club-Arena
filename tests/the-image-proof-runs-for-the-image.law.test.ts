/**
 * THE IMAGE PROOF RUNS FOR THE IMAGE (2026-12-28).
 *
 * "Engine Build Resource Containment" started on every pull request that touched server/src: 128 runs and
 * about 3,200 machine minutes in a day, on a day when 350 jobs waited for a machine. No merge waits for it.
 * It may stay narrow only while the required checks ask what an ordinary engine change can break in the image.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkName } from './helpers/ciShards';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
const proof = parse(read('.github/workflows/engine-build-resource-proof.yml'));
const ci = parse(read('.github/workflows/ci.yml'));
const paths: string[] = proof.on.pull_request.paths;

it('an ordinary engine change does not start the image proof', () => {
  expect(paths.filter((path) => path.startsWith('server/src'))).toEqual([
    'server/src/engine/equity/**',
    'server/src/maintenance/**',
  ]);
  // What the job reads of the engine is in those two folders.
  expect(
    read('server/scripts/qualify-equity-memory.mjs').match(/src\/engine\/[\w/]+\.ts/g)
  ).toEqual(['src/engine/equity/EquityWorkerPool.ts', 'src/engine/equity/equityWorker.ts']);
});

it('a change to the build, the image or the release scripts still does', () => {
  for (const path of [
    'server/Dockerfile',
    'server/tsconfig.json',
    'server/tsconfig.runtime.json',
    'server/tsconfig.emit.json',
    'server/package-lock.json',
    'server/scripts/emit-engine.mjs',
    'server/scripts/build-engine-image.sh',
    'server/scripts/engine-release-transaction.sh',
  ])
    expect(paths, path).toContain(path);
});

it('the required checks build the image, measure its memory and prove each file compiles alone', () => {
  const smoke = ci.jobs.server_dockerfile_smoke;
  const run = smoke.steps.map((step: { run?: string }) => step.run ?? '').join('\n');
  expect(run).toContain('node scripts/ci/engine-emit-heap-headroom.mjs');
  expect(run).toContain('bash scripts/ci/server-dockerfile-smoke.sh');
  expect(ci.jobs.server.needs).toContain('server_dockerfile_smoke');
  expect(checkName(ci.jobs.server.name)).toBe('Server Engine (typecheck + tests)');
  for (const law of [
    'tests/the-engine-emit-is-batched.law.test.ts',
    'server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts',
  ])
    expect(existsSync(resolve(__dirname, '..', law)), law).toBe(true);
});
