/**
 * LAW: NO SCRIPT CUTS A COMPLETE CLONE (2026-12-31).
 *
 * About 600 worktrees on the owner's Mac share one clone. A `git fetch` with
 * --depth or --shallow-since in a COMPLETE clone writes .git/shallow, and every
 * worktree loses the history before the cut. It happened on 2026-11-21 and
 * again on 2026-12-31. Five scripts did such a fetch without looking. Each is
 * run here on a real complete clone, and a new unguarded one is refused.
 *
 * Workflow files are not scanned: they run on a runner's own checkout.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { STORE_BRANCH, fetchStore } from '../scripts/ci/push-to-live-store.mjs';
import * as containment from '../scripts/ci/record-engine-release-containment.mjs';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';
import { requireGitHistory } from './helpers/requiredGitHistory';

const ROOT = resolve(__dirname, '..');
const DAY = 86_400;

let base = '';
let work = '';
let url = '';
let made = 0;

function run(cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...gitFixtureEnvironment(), ...extra },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** One commit on main, `daysAgo` old, pushed to the upstream. */
function commit(daysAgo: number): string {
  made += 1;
  writeFileSync(join(work, 'f.txt'), `v${made}\n`);
  run(work, ['add', 'f.txt']);
  const when = `@${Math.floor(Date.now() / 1000) - daysAgo * DAY} +0000`;
  run(work, ['commit', '-q', '-m', `c${made}`], {
    GIT_AUTHOR_DATE: when,
    GIT_COMMITTER_DATE: when,
  });
  run(work, ['push', '-q', 'origin', 'main']);
  return run(work, ['rev-parse', 'HEAD']);
}

function clone(name: string, ...options: string[]): string {
  const dir = join(base, name);
  run(base, ['clone', '-q', ...options, '--branch', 'main', url, dir]);
  return dir;
}

const shallow = (dir: string) => run(dir, ['rev-parse', '--is-shallow-repository']) === 'true';
const count = (dir: string, rev: string) => Number(run(dir, ['rev-list', '--count', rev]));
const recentMigrations = (dir: string, days: string) =>
  execFileSync('bash', [join(ROOT, 'scripts/ci/migrations-added-recently.sh'), days], {
    cwd: dir,
    env: gitFixtureEnvironment(),
    stdio: 'pipe',
  });

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'complete-clone-law-'));
  const upstream = join(base, 'upstream.git');
  run(base, ['init', '-q', '--bare', '-b', 'main', upstream]);
  url = pathToFileURL(upstream).href;
  // As GitHub does; without it a filter is ignored and a partial clone is whole.
  run(upstream, ['config', 'uploadpack.allowFilter', 'true']);
  run(upstream, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  work = join(base, 'work');
  run(base, ['clone', '-q', url, work]);
  run(work, ['checkout', '-q', '-B', 'main']);
  run(work, ['config', 'user.email', 'law@example.invalid']);
  run(work, ['config', 'user.name', 'law']);
  for (const age of [90, 60, 30, 2]) commit(age);
  run(work, ['push', '-q', 'origin', `HEAD:refs/heads/${STORE_BRANCH}`]);
});

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe('a complete clone stays complete', () => {
  it('scripts/ci/migrations-added-recently.sh', () => {
    const dir = clone('added-recently');
    const before = count(dir, 'HEAD');
    recentMigrations(dir, '14');
    expect(shallow(dir)).toBe(false);
    expect(count(dir, 'HEAD')).toBe(before);
  });

  it('tests/helpers/requiredGitHistory.ts, when a commit is missing', () => {
    const dir = clone('required-history');
    const before = count(dir, 'HEAD');
    commit(1);
    const wanted = commit(0);
    requireGitHistory(dir, [{ commit: wanted, why: 'fixture' }]);
    expect(shallow(dir)).toBe(false);
    expect(count(dir, wanted)).toBe(before + 2);
  });

  it('tests/operations/backup-installed-migrations.test.py, when a commit is missing', () => {
    // Nine new commits: --depth=8 keeps eight.
    const dir = clone('backup-history');
    const before = count(dir, 'HEAD');
    let wanted = '';
    for (let i = 0; i < 9; i += 1) wanted = commit(0);
    const program = [
      'import importlib.util, pathlib, sys',
      'spec = importlib.util.spec_from_file_location("backup", sys.argv[1])',
      'module = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(module)',
      'module.ROOT = pathlib.Path(sys.argv[2])',
      'module._ensure_root_commit(sys.argv[3], "show")',
    ].join('\n');
    const file = join(ROOT, 'tests/operations/backup-installed-migrations.test.py');
    const r = spawnSync('python3', ['-B', '-c', program, file, dir, wanted], {
      encoding: 'utf8',
      env: gitFixtureEnvironment(),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(shallow(dir)).toBe(false);
    expect(count(dir, wanted)).toBe(before + 9);
  });

  it('scripts/ci/push-to-live-store.mjs', () => {
    const dir = clone('store', '--single-branch');
    const sha = fetchStore(dir, { depth: 1 })!;
    expect(shallow(dir)).toBe(false);
    expect(count(dir, sha)).toBe(4);
  });

  it('scripts/ci/record-engine-release-containment.mjs', () => {
    const dir = clone('containment');
    const before = count(dir, 'HEAD');
    containment.fetchMainHistory(run(dir, ['rev-parse', 'HEAD']), dir);
    expect(shallow(dir)).toBe(false);
    expect(count(dir, 'HEAD')).toBe(before);
    // --filter would turn it into a partial clone, in the config every worktree shares.
    expect(run(dir, ['config', '--get-regexp', '^(remote|extensions)\\.'])).not.toMatch(
      /promisor|partialclone/i
    );
  });
});

describe("a runner's shallow checkout is still fetched no deeper than it needs", () => {
  it('the recent migrations read their window', () => {
    const dir = clone('shallow-recent', '--depth', '1');
    recentMigrations(dir, '40');
    expect(shallow(dir)).toBe(true);
    // The two commits of 90 and 60 days ago stay out.
    expect(count(dir, 'HEAD')).toBe(count(work, 'HEAD') - 2);
  });

  it('the store and the containment history stay cut', () => {
    const dir = clone('shallow-store', '--depth', '1');
    expect(count(dir, fetchStore(dir, { depth: 1 })!)).toBe(1);
    containment.fetchMainHistory(run(dir, ['rev-parse', 'HEAD']), dir);
    expect(shallow(dir)).toBe(true);
    expect(count(dir, 'HEAD')).toBeLessThan(count(work, 'HEAD'));
  });
});

/** How many lines above the flag the question may stand. */
const REACH = 20;
const CUT = /(?<![\w-])--(?:depth|shallow-since|shallow-exclude|deepen)(?=[=\s'"`]|$)/m;
const ASKS = /is-shallow-repository|\bisShallow\(/;
const COMMENT = /^\s*(?:\/\/|\/?\*|#)/;

/** The lines that cut a clone without asking whether it is already shallow. */
function unguarded(source: string): number[] {
  const lines = source.split('\n');
  return lines.flatMap((line, i) => {
    if (COMMENT.test(line) || !CUT.test(line)) return [];
    if (/--depth\s*===/.test(line)) return []; // a parser counting brackets down
    if (/['" ]clone['" ]/.test(line)) return []; // a new clone of its own
    const above = lines.slice(Math.max(0, i - REACH), i + 1).filter((l) => !COMMENT.test(l));
    return above.some((l) => ASKS.test(l)) ? [] : [i + 1];
  });
}

/** Files whose flags never reach the caller's clone, and how many lines carry one. */
const EXEMPT: Record<string, [lines: number, reason: string]> = {
  'scripts/ci/v31-decision-closure.test.mjs': [1, 'the text of a failure message'],
  'tests/a-history-test-names-the-missing-commit.law.test.ts': [1, 'an expected message'],
  'tests/a-window-migration-door-is-admitted-only-on-condition.law.test.ts': [
    1,
    'reads a workflow',
  ],
  'tests/admission-checks-out-one-commit.law.test.ts': [1, 'fetches into its own temp checkout'],
  'tests/an-older-merged-migration-installs-first.law.test.ts': [1, 'reads a workflow'],
  'tests/phase2-engine-delta-serialize-and-ci.law.test.ts': [1, 'fetches into its own temp clone'],
  'tests/unit/postDeployE2EConcurrency.test.ts': [2, 'reads a workflow'],
  'tests/unit/stampBuildProvenance.test.ts': [2, 'builds its own temp clone'],
};
const SELF = 'tests/no-script-cuts-a-complete-clone.law.test.ts';

describe('no new unguarded depth fetch', () => {
  it('sees the old forms and passes a guarded one', () => {
    for (const old of [
      'if ! git fetch --quiet --no-tags --shallow-since="$((DAYS + 1)) days ago" origin "$head"; then',
      "const attempt = fetch(root, ['--depth=1', need.commit]);",
      "['git', '-C', str(ROOT), 'fetch', '--quiet', '--depth=8', 'origin', sha],",
      '...(depth ? [`--depth=${depth}`] : []),',
      '`--shallow-since=${since}`,',
      'git fetch --deepen 250 origin',
      'git pull --depth 1',
    ])
      expect(unguarded(old), old).toEqual([1]);
    // A comment that names the question does not ask it.
    expect(unguarded('// is-shallow-repository\ngit fetch --depth=1 origin x')).toEqual([2]);
    const asked = 'if [ "$(git rev-parse --is-shallow-repository)" = true ]; then\n';
    expect(unguarded(`${asked}  git fetch --depth=1 origin x\nfi`)).toEqual([]);
    expect(unguarded("if (c === ')' && --depth === 0) return;")).toEqual([]);
  });

  it('every script, hook and test asks before it cuts', () => {
    const roots = ['scripts', 'server', 'operations', 'tests', '.husky', '.github/scripts'];
    const files = execFileSync('git', ['ls-files', '-z', '--', ...roots, 'package.json', '*.sh'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\0')
      .filter(
        (f) =>
          f !== SELF &&
          (/\.(?:[cm]?[jt]sx?|py|sh)$/.test(f) || f.startsWith('.husky/') || f === 'package.json')
      );
    expect(files.length).toBeGreaterThan(500);
    const found: Record<string, number> = {};
    for (const file of new Set(files)) {
      const path = join(ROOT, file);
      // A file deleted here and not yet committed is still listed.
      if (!existsSync(path)) continue;
      const source = readFileSync(path, 'utf8');
      if (!CUT.test(source)) continue;
      const lines = unguarded(source);
      if (lines.length) found[file] = lines.length;
    }
    expect(
      found,
      'A depth fetch in a complete clone cuts every worktree. Ask `git rev-parse --is-shallow-repository` first and pass the flag only when it says true.'
    ).toEqual(Object.fromEntries(Object.entries(EXEMPT).map(([f, [n]]) => [f, n])));
  });
});

/**
 * A CLONE IS NOT MADE PARTIAL EITHER (2026-12-31). `--filter` on a fetch writes
 * remote.origin.promisor into the config every worktree shares. #15502 stopped one script doing it;
 * four more did.
 */
describe('no script makes a complete clone partial', () => {
  const FILTER = /(?<![\w-])--filter=(?:blob|tree):/;
  const ASKS_PARTIAL =
    /is-shallow-repository|\bisShallow\(|remote\.origin\.promisor|--missing=print/;
  /** The lines that fetch with a filter without asking what the clone is. */
  const filtersBlindly = (source: string): number[] => {
    const lines = source.split('\n');
    return lines.flatMap((line, i) => {
      if (COMMENT.test(line) || !FILTER.test(line) || /['" ]clone['" ]/.test(line)) return [];
      const above = lines.slice(Math.max(0, i - REACH), i + 1).filter((l) => !COMMENT.test(l));
      return above.some((l) => ASKS_PARTIAL.test(l)) ? [] : [i + 1];
    });
  };
  /** Looked at one by one; a line of its own says why each may stay. */
  const LOOKED_AT = [
    'scripts/ci/check-owner-window-notice-after-merge.mjs', // asks for the promisor, further up
    'scripts/ci/selected-revision-is-on-main.sh', // fetches into a repository it makes itself
    'server/src/services/horseCorrectiveReview/kernelIssuerControl.ts', // by address, never origin
  ];

  it('the two that ask for a newer main leave a complete clone whole and a partial one partial', () => {
    const settings = (dir: string) =>
      spawnSync('git', ['config', '--get-regexp', 'promisor|partialclone'], {
        cwd: dir,
        encoding: 'utf8',
        env: gitFixtureEnvironment(),
      }).stdout.trim();
    for (const call of [
      `import('${pathToFileURL(join(ROOT, 'scripts/ci/await-engine-gameplay.mjs'))}').then((m) => m.isForwardMainRelease('FROM', 'TO'))`,
      `import('${pathToFileURL(join(ROOT, 'scripts/ci/check-live-seo-contract.mjs'))}').then((m) => m.gitForwardRelease('FROM', 'TO'))`,
    ])
      for (const partial of [false, true]) {
        const dir = clone(`whole-${made}-${partial}`, ...(partial ? ['--filter=blob:none'] : []));
        const from = run(dir, ['rev-parse', 'HEAD']);
        const to = commit(0);
        const before = settings(dir);
        const said = spawnSync(
          process.execPath,
          ['-e', `${call.replace('FROM', from).replace('TO', to)}.then((ok) => console.log(ok))`],
          { cwd: dir, encoding: 'utf8', env: gitFixtureEnvironment() }
        );
        expect(said.stdout.trim().split('\n').at(-1), `${call} ${partial} ${said.stderr}`).toBe(
          'true'
        );
        expect(settings(dir)).toBe(before);
        expect(before === '').toBe(!partial);
      }
  });

  it('every script and hook asks before it filters', () => {
    expect(filtersBlindly("git('fetch', '--no-tags', '--filter=blob:none', 'origin');")).toEqual([
      1,
    ]);
    const files = execFileSync(
      'git',
      ['ls-files', '-z', '--', 'scripts', 'server', 'operations', '.husky', '.github/scripts'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    )
      .split('\0')
      .filter((f) => /\.(?:[cm]?[jt]sx?|py|sh)$/.test(f) || f.startsWith('.husky/'));
    expect(files.length).toBeGreaterThan(500);
    const offenders = files.filter(
      (f) => existsSync(join(ROOT, f)) && filtersBlindly(readFileSync(join(ROOT, f), 'utf8')).length
    );
    expect(offenders.sort()).toEqual(LOOKED_AT);
  });
});
