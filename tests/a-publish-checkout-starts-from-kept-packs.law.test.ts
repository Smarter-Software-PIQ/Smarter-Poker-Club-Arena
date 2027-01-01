/**
 * LAW: a publish checkout is complete, and does not start from nothing.
 * ═══════════════════════════════════════════════════════════════════════════
 * Added 2026-12-25 (owner order: find and permanently fix why push-to-live is
 * slow). The build and each of the sixteen test runners checked out the whole
 * repository from an empty folder: 850 MB, 90,927 files, 55 seconds, on the
 * critical path of every publication (66 runs measured).
 *
 * The files and the history cannot be trimmed: client tests read both, and the
 * build stamp needs complete ancestry. So nothing is trimmed. Once a week the
 * publication-floor job keeps the packs of its own complete checkout, and the
 * other jobs put them in place before the unchanged actions/checkout, which
 * then fetches only what changed since.
 *
 * What would break this law, and why each would be a regression:
 *   - a job that builds or tests without the packs: the 55 seconds return;
 *   - a shallow or sparse checkout behind them: tests that read history or
 *     evidence would pass on files that are not there;
 *   - a kept config, hook or credential: main's cache is readable by every
 *     pull request, and Git runs what a config and a hook say;
 *   - packs that can fail a publication: an evicted or broken cache must cost
 *     the old 55 seconds, never a release;
 *   - packs kept from a checkout that itself started from packs: replaced
 *     files would pile up in them for ever.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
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
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { gitEnvironmentForCwd } from '../scripts/ci/classify-ci-changes.mjs';
import { pinned } from './support/pinnedActions';

// Real git child processes: wall time follows machine load, not this code.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const root = resolve(__dirname, '..');
const { jobs } = parse(
  readFileSync(join(root, '.github/workflows/publish-club-arena-client.yml'), 'utf8')
) as { jobs: Record<string, { steps?: Array<Record<string, any>> }> };

const RESTORE = 'Restore the packs an earlier publication kept';
const START = 'Start the checkout from them';
const PACK = 'Pack the refs beside the kept packs';
const KEEP = "Keep this complete checkout's packs for the next publications";
const KEPT = ['.git/objects/pack', '.git/packed-refs'];
const USERS = ['client-tests', 'build-and-store', 'publication-floor'];

const steps = (job: string) => jobs[job].steps ?? [];
const named = (job: string, name: string) => {
  const found = steps(job).filter((step) => step.name === name);
  expect(found, `${job}: ${name}`).toHaveLength(1);
  return found[0];
};
const paths = (step: Record<string, any>) => String(step.with.path).trim().split('\n');

describe('every complete checkout of the publication starts from the kept packs', () => {
  it('leaves no job with complete history out', () => {
    const complete = Object.keys(jobs).filter((job) =>
      steps(job).some(
        (step) => /^actions\/checkout@/.test(step.uses ?? '') && step.with['fetch-depth'] === 0
      )
    );
    expect(complete.sort()).toEqual([...USERS].sort());
  });

  it.each(USERS)('%s restores, starts and then checks out everything', (job) => {
    const names = steps(job).map((step) => step.name);
    const at = steps(job).findIndex((step) => /^actions\/checkout@/.test(step.uses ?? ''));
    expect(names.slice(at - 2, at)).toEqual([RESTORE, START]);
    const checkout = steps(job)[at];
    expect(checkout.uses).toBe(pinned('actions/checkout@v5'));
    expect(checkout.with.ref).toBe('${{ inputs.target_sha }}');
    expect(checkout.with['fetch-depth']).toBe(0);
    expect(checkout.with.filter).toBe('blob:none');
    expect(checkout.with['sparse-checkout']).toBeUndefined();
    expect(checkout.with.clean).toBeUndefined();
  });

  it.each(USERS)('%s cannot be failed or held by the packs', (job) => {
    const restore = named(job, RESTORE);
    expect(restore.uses).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}$/);
    expect(restore['continue-on-error']).toBe(true);
    expect(restore['timeout-minutes']).toBe(1);
    expect(restore.with['fail-on-cache-miss']).toBeUndefined();
    const start = named(job, START);
    expect(start.run).toBe(named('client-tests', START).run);
    expect(start.env).toEqual({
      RESTORED: '${{ steps.source-packs.outcome }}',
      MATCHED: '${{ steps.source-packs.outputs.cache-matched-key }}',
    });
  });
});

describe('the first job of a publication starts from them too (2026-12-25)', () => {
  const { jobs: caller } = parse(
    readFileSync(join(root, '.github/workflows/publish-club-arena.yml'), 'utf8')
  ) as { jobs: Record<string, { steps?: Array<Record<string, any>> }> };

  it('restores the same packs, starts the same way and still checks out everything', () => {
    const all = caller['publish-needed'].steps ?? [];
    const at = all.findIndex((step) => /^actions\/checkout@/.test(step.uses ?? ''));
    expect(all[at - 2]).toEqual(named('client-tests', RESTORE));
    expect(all[at - 1]).toEqual(named('client-tests', START));
    expect(all[at].with['fetch-depth']).toBe(0);
    expect(all[at].with.filter).toBe('blob:none');
    expect(all[at].with['persist-credentials']).toBe(false);
    expect(all[at].with['sparse-checkout']).toBeUndefined();
  });

  it('leaves no other complete checkout of the publisher starting from nothing', () => {
    for (const [name, job] of Object.entries(caller)) {
      // The first checkout of a job; a second one is its own fresh try after a failure.
      const all = job.steps ?? [];
      const i = all.findIndex((step) => /^actions\/checkout@/.test(step.uses ?? ''));
      if (all[i]?.with?.['fetch-depth'] === 0) expect(all[i - 1]?.name, name).toBe(START);
    }
  });
});

describe('what is kept, and by whom', () => {
  it('keeps packs and refs only: no config, hook or credential', () => {
    for (const job of USERS) expect(paths(named(job, RESTORE))).toEqual(KEPT);
    expect(paths(named('publication-floor', KEEP))).toEqual(KEPT);
  });

  it('is kept by one job, off the critical path, only from a checkout that started from nothing', () => {
    const keepers = Object.keys(jobs).filter((job) =>
      steps(job).some((step) => /^actions\/cache\/save@/.test(step.uses ?? ''))
    );
    expect(keepers).toEqual(['publication-floor']);
    const restore = named('publication-floor', RESTORE);
    // The exact week or nothing: an older week's packs are never restored here.
    expect(restore.with.key).toBe('${{ steps.packs-key.outputs.key }}');
    expect(restore.with['restore-keys']).toBeUndefined();
    const pack = named('publication-floor', PACK);
    expect(pack.if).toBe("steps.source-packs.outputs.cache-hit != 'true'");
    expect(pack['continue-on-error']).toBe(true);
    const keep = named('publication-floor', KEEP);
    expect(keep.if).toBe("steps.pack-refs.outcome == 'success'");
    expect(keep['continue-on-error']).toBe(true);
    expect(keep['timeout-minutes']).toBe(1);
    expect(keep.with.key).toBe(restore.with.key);
    // The gate answers first; keeping the packs is the last thing it does.
    const names = steps('publication-floor').map((step) => step.name);
    expect(names.slice(-2)).toEqual([PACK, KEEP]);
  });

  it('the build and the tests take the newest packs under the same name', () => {
    const { run } = named('publication-floor', "Name this week's packs");
    const output = join(mkdtempSync(join(tmpdir(), 'packs-key-')), 'output');
    writeFileSync(output, '');
    execFileSync('bash', ['-c', run], { env: { ...process.env, GITHUB_OUTPUT: output } });
    const key = /^key=(.+)\n$/.exec(readFileSync(output, 'utf8'))?.[1] ?? '';
    expect(key).toMatch(/^source-packs-v1-\d{4}-\d{2}$/);
    for (const job of ['client-tests', 'build-and-store']) {
      const restore = named(job, RESTORE);
      expect(key.startsWith(restore.with['restore-keys'])).toBe(true);
      // Never the name of a real one, so the newest always wins.
      expect(restore.with.key).toBe('source-packs-v1-newest');
    }
  });
});

describe('the real commands on a real repository', () => {
  const env = {
    ...gitEnvironmentForCwd(),
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  let directory = '';
  let origin = '';
  let packs = '';
  let kept = '';
  let target = '';

  const commit = (files: Record<string, string | null>, message: string) => {
    for (const [path, body] of Object.entries(files)) {
      if (body === null) rmSync(join(origin, path));
      else {
        mkdirSync(join(origin, path, '..'), { recursive: true });
        writeFileSync(join(origin, path), body);
      }
    }
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', message);
    return git(origin, 'rev-parse', 'HEAD');
  };

  /** What actions/checkout v5.1.0 runs for `fetch-depth: 0`, in its order. */
  const checkout = (cwd: string, sha: string) => {
    const tried = (...args: string[]) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    const mine =
      existsSync(join(cwd, '.git')) &&
      tried('config', '--local', '--get', 'remote.origin.url').stdout.trim() ===
        pathToFileURL(origin).href;
    // A folder that is not this repository, or cannot be reset, is emptied.
    const reused =
      mine &&
      !tried('rev-parse', '--symbolic-full-name', '--verify', '--quiet', 'HEAD').stdout.startsWith(
        'refs/heads/'
      ) &&
      tried('clean', '-ffdx').status === 0 &&
      tried('reset', '--hard', 'HEAD').status === 0;
    if (!reused) {
      for (const name of readdirSync(cwd)) rmSync(join(cwd, name), { recursive: true });
      git(cwd, 'init', '-q', '.');
      git(cwd, 'remote', 'add', 'origin', pathToFileURL(origin).href);
    }
    const before = packed(cwd);
    git(
      cwd,
      ...['-c', 'protocol.version=2', 'fetch', '-q', '--prune', '--no-recurse-submodules'],
      ...['--filter=blob:none', 'origin'],
      ...['+refs/heads/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*']
    );
    git(cwd, 'checkout', '-q', '--force', sha);
    return { reused, fetched: packed(cwd) - before };
  };
  const packed = (cwd: string) => {
    const count = git(cwd, 'count-objects', '-v');
    const of = (name: string) => Number(new RegExp(`^${name}: (\\d+)$`, 'm').exec(count)?.[1]);
    return of('count') + of('in-pack');
  };
  const start = (cwd: string, outcome: string, matched: string) =>
    spawnSync('bash', ['-e', '-c', named('client-tests', START).run], {
      cwd,
      env: {
        ...env,
        RESTORED: outcome,
        MATCHED: matched,
        GITHUB_SERVER_URL: pathToFileURL(directory).href,
        GITHUB_REPOSITORY: 'origin',
      },
      encoding: 'utf8',
    });
  const folder = (name: string) => {
    const cwd = join(directory, name);
    mkdirSync(cwd);
    return cwd;
  };
  const complete = (cwd: string) => ({
    head: git(cwd, 'rev-parse', 'HEAD'),
    main: git(cwd, 'rev-parse', 'refs/remotes/origin/main'),
    branches: git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes'),
    commits: git(cwd, 'rev-list', '--count', 'HEAD'),
    shallow: git(cwd, 'rev-parse', '--is-shallow-repository'),
    changed: git(cwd, 'status', '--porcelain'),
    files: git(cwd, 'ls-files')
      .split('\n')
      .map((path) => `${path}:${readFileSync(join(cwd, path), 'utf8')}`),
  });

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'kept-packs-'));
    origin = join(directory, 'origin');
    git(directory, 'init', '-q', '-b', 'main', origin);
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    commit({ 'src/a.txt': 'a1\n', 'docs/evidence/old.txt': 'old\n' }, 'one');
    const many = Object.fromEntries(
      Array.from({ length: 200 }, (_, n) => [`src/many/${n}.txt`, `file ${n}\n`])
    );
    kept = commit({ ...many, 'src/a.txt': 'a2\n' }, 'two');
    git(origin, 'branch', 'lane/gone-later');

    // The week's first publication: publication-floor checks out from nothing
    // and keeps its packs, with the job's own command.
    const keeper = folder('keeper');
    expect(checkout(keeper, kept).reused).toBe(false);
    git(keeper, 'config', 'http.extraheader', 'AUTHORIZATION: basic c2VjcmV0');
    execFileSync('bash', ['-c', named('publication-floor', PACK).run], {
      cwd: keeper,
      env: { ...env, TARGET_SHA: kept },
    });
    packs = join(directory, 'cache');
    for (const path of KEPT) cpSync(join(keeper, path), join(packs, path), { recursive: true });

    git(origin, 'branch', '-D', 'lane/gone-later');
    git(origin, 'branch', 'lane/new');
    target = commit({ 'src/a.txt': 'a3\n', 'src/b.txt': 'b\n', 'src/many/7.txt': null }, 'three');
  });
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('finishes an interrupted checkout before a consumer can read a missing or stale file', () => {
    const cwd = folder('interrupted');
    checkout(cwd, target);
    const step = named('client-tests', 'Verify the complete tree after a checkout retry');
    expect(step.if).toBe("steps.source.outcome != 'success'");
    expect(step['continue-on-error']).toBeUndefined();
    for (const file of ['ci', 'publish-club-arena', 'publish-club-arena-client']) {
      const workflow = parse(readFileSync(join(root, '.github/workflows', file + '.yml'), 'utf8'));
      for (const job of Object.values<any>(workflow.jobs)) {
        const steps = job.steps ?? [];
        if (!steps.some((s: any) => s.name === START)) continue;
        const again = steps.findIndex(
          (s: any) => s.name === 'Check out once more when the first try did not finish'
        );
        if (again >= 0) expect(steps[again + 1]).toEqual(step);
      }
    }
    rmSync(join(cwd, 'src/b.txt'));
    writeFileSync(join(cwd, 'src/a.txt'), 'old bytes');
    git(cwd, 'add', '--', 'src/a.txt');
    execFileSync('bash', ['-c', step.run], { cwd, env });
    expect(git(cwd, 'status', '--porcelain')).toBe('');
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(target);
    expect(readFileSync(join(cwd, 'src/b.txt'), 'utf8')).toBe('b\n');
  });

  it('gives the same complete checkout, for a fraction of the objects', () => {
    const cold = folder('cold');
    const fromNothing = checkout(cold, target);
    const warm = folder('warm');
    cpSync(packs, warm, { recursive: true });
    const started = start(warm, 'success', 'source-packs-v1-2026-52');
    expect(started.status, started.stderr).toBe(0);
    expect(started.stdout).toContain(kept);
    const fromPacks = checkout(warm, target);

    expect(fromNothing.reused).toBe(false);
    expect(fromPacks.reused).toBe(true);
    expect(complete(warm)).toEqual(complete(cold));
    expect(complete(warm)).toMatchObject({ head: target, commits: '3', shallow: 'false' });
    expect(existsSync(join(warm, 'src/many/7.txt'))).toBe(false);
    expect(fromNothing.fetched).toBeGreaterThan(200);
    expect(fromPacks.fetched).toBeLessThan(20);
    expect(readFileSync(join(warm, '.git/config'), 'utf8')).not.toContain('AUTHORIZATION');
  });

  it.each([
    ['nothing was kept', 'success', '', false],
    ['the restore failed half way', 'failure', '', true],
    ['the restore ran out of time', 'cancelled', 'source-packs-v1-2026-52', true],
    ['the refs are missing', 'success', 'source-packs-v1-2026-52', 'packed-refs'],
    ['the packs are damaged', 'success', 'source-packs-v1-2026-52', 'packs'],
  ])('still checks out everything when %s', (name, outcome, matched, state) => {
    const cwd = folder(String(name).replaceAll(' ', '-'));
    if (state) cpSync(packs, cwd, { recursive: true });
    if (state === 'packed-refs') rmSync(join(cwd, '.git/packed-refs'));
    if (state === 'packs')
      for (const file of readdirSync(join(cwd, '.git/objects/pack'))) {
        chmodSync(join(cwd, '.git/objects/pack', file), 0o644);
        writeFileSync(join(cwd, '.git/objects/pack', file), 'damaged');
      }
    const started = start(cwd, String(outcome), String(matched));
    expect(started.status, started.stderr).toBe(0);
    checkout(cwd, target);
    expect(complete(cwd)).toMatchObject({
      head: target,
      commits: '3',
      shallow: 'false',
      changed: '',
    });
  });
});
