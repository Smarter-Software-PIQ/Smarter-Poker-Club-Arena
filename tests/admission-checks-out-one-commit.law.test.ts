/**
 * LAW: publication admission checks out one commit, and reads history only for
 * a target the origins already serve.
 * ═══════════════════════════════════════════════════════════════════════════
 * Added 2026-12-25 (owner order: find and permanently fix why push-to-live is
 * slow). `admit` stands in front of the client build and all sixteen test
 * runners. Its checkout used `fetch-depth: 0`, which fetches the history of
 * EVERY branch head - 1,579 of them that day. Measured on 66 publications:
 * 19 of the job's 28 seconds, on every merge, for nothing: the proof it runs
 * (publisher-client-singleflight.mjs) asks Git its first question only after
 * both origins already serve the exact target, which a new merge never does.
 *
 * So the checkout is one commit, and the script fetches the target's own
 * ancestry at the first question that needs it. Nothing about the proof is
 * relaxed: the same three Git reads run against the same complete history, and
 * a fetch that fails means "not published" - the full build, test and publish
 * path - exactly like any other proof that cannot be read.
 *
 * What would break this law, and why each would be a regression:
 *   - fetch-depth 0 back on `admit`: the 19 seconds return on every merge.
 *   - a Git read in the proof that does not complete the ancestry first: on a
 *     one-commit checkout it throws, the proof answers "not published", and a
 *     rerun of a published target rebuilds and republishes it instead of
 *     standing down.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { gitEnvironmentForCwd } from '../scripts/ci/classify-ci-changes.mjs';
import {
  publishedClientAtTarget,
  targetAncestry,
} from '../scripts/ci/publisher-client-singleflight.mjs';

// Real git child processes: wall time follows machine load, not this code.
vi.setConfig({ testTimeout: 120_000 });

const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const workflow = parse(read('.github/workflows/publish-club-arena-client.yml'));
const script = read('scripts/ci/publisher-client-singleflight.mjs');

describe('the admit job', () => {
  const steps = workflow.jobs.admit.steps as Array<Record<string, any>>;
  const checkouts = steps.filter((step) => /^actions\/checkout@/.test(step.uses ?? ''));

  it('checks out exactly one commit of the selected target', () => {
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0].with.ref).toBe('${{ inputs.target_sha }}');
    expect(checkouts[0].with['fetch-depth']).toBe(1);
    expect(checkouts[0].with.filter).toBe('blob:none');
    expect(checkouts[0].with['persist-credentials']).toBe(false);
  });

  it('fetches nothing else itself: history belongs to the proof that needs it', () => {
    const commands = steps.map((step) => step.run ?? '').join('\n');
    expect(commands).not.toMatch(/\bgit\b[^\n]*\bfetch\b/);
    expect(commands).toContain(
      'node scripts/ci/publisher-client-singleflight.mjs "${{ inputs.target_sha }}" "${{ inputs.selection_base }}"'
    );
  });

  it('still stands in front of the build and every test runner', () => {
    expect(workflow.jobs['client-tests'].needs).toBe('admit');
    expect(workflow.jobs['build-and-store'].needs).toBe('admit');
    expect(workflow.jobs.production.needs).toContain('admit');
  });
});

describe('the proof completes the ancestry before its first Git read', () => {
  it('guards every Git read the proof is given', () => {
    const main = script.slice(script.indexOf('async function main()'));
    for (const reader of ['sameControls', 'ancestor', 'producerShards']) {
      const at = main.indexOf(`${reader}: (`);
      expect(at, reader).toBeGreaterThan(-1);
      const body = main.slice(at, main.indexOf('},', at));
      expect(body, `${reader} reads Git before the ancestry is complete`).toMatch(
        /=> \{\s*ancestry\(\);/
      );
    }
  });

  it('asks Git nothing for a target the origins do not serve', async () => {
    const git = vi.fn();
    const result = await publishedClientAtTarget({
      target: 'a'.repeat(40),
      repositoryId: '1132369872',
      origins: async () => {
        const body = JSON.stringify({ ca_sha: 'b'.repeat(40) });
        return [body, body];
      },
      run: git,
      artifacts: git,
      jobs: git,
      receipt: git,
      sameControls: git,
      ancestor: git,
      producerShards: git,
    });
    expect(result).toEqual({ published: false, reason: 'Target is not already published' });
    expect(git).not.toHaveBeenCalled();
  });
});

describe('targetAncestry on a real one-commit checkout', () => {
  const env = {
    ...gitEnvironmentForCwd(),
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  const run = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const control = '.github/workflows/publish-club-arena.yml';
  let directory = '';
  let origin = '';
  let checkout = '';
  let first = '';
  let target = '';

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'admit-one-commit-'));
    origin = join(directory, 'origin');
    checkout = join(directory, 'checkout');
    run(directory, 'init', '-q', '-b', 'main', origin);
    run(origin, 'config', 'uploadpack.allowFilter', 'true');
    run(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    for (const body of ['one', 'two', 'three']) {
      execFileSync('mkdir', ['-p', join(origin, '.github/workflows')]);
      writeFileSync(join(origin, control), `${body}\n`);
      run(origin, 'add', '-A');
      run(origin, 'commit', '-q', '-m', body);
      if (body === 'one') first = run(origin, 'rev-parse', 'HEAD');
    }
    target = run(origin, 'rev-parse', 'HEAD');
    // What actions/checkout does with `fetch-depth: 1` and a commit ref.
    run(directory, 'init', '-q', checkout);
    run(checkout, 'remote', 'add', 'origin', pathToFileURL(origin).href);
    run(checkout, 'fetch', '-q', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', target);
    run(checkout, 'checkout', '-q', '--detach', target);
  });
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('cannot answer the proof from one commit, and can once the ancestry is complete', () => {
    const git = (...args: string[]) => run(checkout, ...args);
    expect(git('rev-parse', '--is-shallow-repository')).toBe('true');
    // The proof's base check, on the checkout as the job leaves it: one commit
    // has no parents to walk, so Git answers "not an ancestor" for a commit
    // that is one.
    expect(() => git('merge-base', '--is-ancestor', first, target)).toThrow();

    const fetch = vi.fn((args: string[]) => run(checkout, ...args));
    const ancestry = targetAncestry({ git, fetch, target });
    ancestry();
    ancestry();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toEqual([
      '-c',
      'protocol.version=2',
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--filter=blob:none',
      '--unshallow',
      'origin',
      target,
    ]);
    expect(git('rev-parse', '--is-shallow-repository')).toBe('false');
    expect(git('rev-list', '--count', target)).toBe('3');
    expect(git('rev-parse', `${first}:${control}`)).toMatch(/^[0-9a-f]{40}$/);
    expect(git('merge-base', '--is-ancestor', first, target)).toBe('');
    // Complete history is left alone: no second fetch on a later run.
    const again = vi.fn();
    targetAncestry({ git, fetch: again, target })();
    expect(again).not.toHaveBeenCalled();
  });

  it('refuses a fetch that failed, an incomplete history and a different checkout', () => {
    const shallow = (...args: string[]) =>
      args.join(' ') === 'rev-parse --is-shallow-repository' ? 'true' : run(checkout, ...args);
    expect(() =>
      targetAncestry({
        git: shallow,
        target,
        fetch: () => {
          throw Error('network');
        },
      })()
    ).toThrow('network');
    expect(() => targetAncestry({ git: shallow, target, fetch: () => {} })()).toThrow(
      'Target ancestry is incomplete'
    );
    const git = (...args: string[]) =>
      args.join(' ') === 'rev-parse --is-shallow-repository' ? 'false' : run(checkout, ...args);
    expect(() => targetAncestry({ git, target: first, fetch: () => {} })()).toThrow(
      'Checkout is not the selected target'
    );
    expect(() => targetAncestry({ git, target: 'main', fetch: () => {} })()).toThrow(
      'Invalid target'
    );
  });
});
