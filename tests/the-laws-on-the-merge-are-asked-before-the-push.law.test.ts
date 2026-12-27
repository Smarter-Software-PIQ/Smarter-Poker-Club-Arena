/**
 * THE LAWS ON THE MERGE ARE ASKED BEFORE THE PUSH (2026-12-26).
 *
 * On 2026-12-25 #14549's identity law passed on its head and on main and failed
 * on their merge, because #14540 had landed in between. "Laws pass on the merge
 * with current main" said so 45 minutes after the push. Nobody could ask
 * sooner: the script's `merge` and `run` fetch from GitHub and check main out in
 * the caller's own working tree.
 *
 * `node scripts/ci/laws-on-current-main.mjs local` asks the same question of
 * commits the clone already has. This builds that night's shape on a real
 * repository and pins that the local answer is the hosted one (same laws
 * chosen, same law named), that the caller's tree is never touched, and that
 * nothing is fetched and no token reaches a test.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';
import {
  LOCAL_USAGE,
  OUTCOME,
  givePackages,
  localArguments,
  localReport,
} from '../scripts/ci/laws-on-current-main.mjs';

const SCRIPT = resolve('scripts/ci/laws-on-current-main.mjs');
// The law of that night, and one in the client package: each runs with its own vitest.
const IDENTITY = 'server/src/engine/noDecisionReadsWhoIsAPerson.law.test.ts';
const CLIENT = 'tests/the-reads-are-counted.law.test.ts';
// In the order they are run: the client package's laws, then the server's.
const FAILING = [CLIENT, IDENTITY];
const law = (file: string, refuses: string, note = '') => JSON.stringify({ file, refuses, note });
const READS = (first: string, last: string) => `${first}\n2\n3\n4\n${last}\n`;

let dir = '';
const hosted = () => join(dir, 'hosted');
const mine = () => join(dir, 'agent', 'tree');
const seen = () => join(dir, 'seen');
const env = () => gitFixtureEnvironment();
const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    env: env(),
    encoding: 'utf8',
  }).trim();
const write = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const commit = (files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) write(hosted(), path, text);
  gitIn(hosted(), 'add', '-A');
  gitIn(hosted(), 'commit', '-qm', 'x');
  return gitIn(hosted(), 'rev-parse', 'HEAD');
};
const pull = (from: string, files: Record<string, string>, branch: string) => {
  gitIn(hosted(), 'checkout', '-q', '-f', '--detach', from);
  const head = commit(files);
  gitIn(hosted(), 'push', '-q', '-f', 'origin', `${head}:refs/heads/${branch}`);
  return head;
};

/**
 * A stand-in vitest. A law file is {file, refuses}: it fails when the file (from
 * the directory vitest runs in) matches. It records where it ran and what a
 * test could read from its environment.
 */
const VITEST = () => `#!${process.execPath}
const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path');
fs.appendFileSync(${JSON.stringify(seen())}, JSON.stringify({ cwd: process.cwd(), env: Object.keys(process.env) }) + '\\n');
const out = process.argv.find((a) => a.startsWith('--outputFile')).split('=')[1];
const testResults = process.argv.filter((a) => /law\\.test/.test(a)).map((file) => {
  const { file: read, refuses } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const text = fs.existsSync(read) ? fs.readFileSync(read, 'utf8') : '';
  return { name: path.resolve(file), status: new RegExp(refuses).test(text) ? 'failed' : 'passed' };
});
fs.writeFileSync(out, JSON.stringify({ testResults }));
process.exit(testResults.some((t) => t.status === 'failed') ? 1 : 0);
`;
const installVitest = (root: string) => {
  for (const pkg of ['', 'server/']) {
    write(root, `${pkg}node_modules/.bin/vitest`, VITEST());
    chmodSync(join(root, `${pkg}node_modules/.bin/vitest`), 0o755);
  }
};

/** The hosted answer: `merge` then `run`, as laws-on-current-main.yml calls them. */
const hostedVerdict = (head: string) => {
  const base = {
    ...env(),
    HEAD_SHA: head,
    COMPANIONS: '[]',
    LAWS_FILE: join(dir, 'laws.json'),
    GITHUB_OUTPUT: join(dir, 'output'),
  };
  const call = (mode: string, extra = {}) => {
    writeFileSync(base.GITHUB_OUTPUT, '');
    const run = spawnSync(process.execPath, [SCRIPT, mode], {
      cwd: hosted(),
      env: { ...base, ...extra },
      encoding: 'utf8',
    });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    return Object.fromEntries(
      readFileSync(base.GITHUB_OUTPUT, 'utf8')
        .trim()
        .split('\n')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
    );
  };
  const merged = call('merge');
  const chosen = JSON.parse(readFileSync(base.LAWS_FILE, 'utf8')).laws;
  return {
    chosen,
    verdict: JSON.parse(merged.verdict ?? call('run', { MAIN_SHA: merged.main }).verdict),
  };
};

/** The local answer, asked from the agent's own tree. */
const local = (args: string[], extra: NodeJS.ProcessEnv = {}) => {
  const run = spawnSync(process.execPath, [SCRIPT, 'local', ...args], {
    cwd: mine(),
    env: { ...env(), GH_TOKEN: 'a-token', GITHUB_TOKEN: 'another', ...extra },
    encoding: 'utf8',
  });
  const line = run.stdout.split('\n').find((l) => l.startsWith('verdict='));
  return { ...run, verdict: line ? JSON.parse(line.slice('verdict='.length)) : null };
};
const scratchTrees = () =>
  readdirSync(dirname(mine())).filter((name) => name.startsWith('.laws-on-current-main-'));

let base = '';
let main = '';
let refused = '';
let fixed = '';
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'laws-local-')));
  execFileSync('git', ['init', '-q', '--bare', join(dir, 'origin.git')], { env: env() });
  execFileSync('git', ['init', '-q', '-b', 'main', hosted()], { env: env() });
  gitIn(hosted(), 'remote', 'add', 'origin', join(dir, 'origin.git'));
  write(hosted(), '.gitignore', 'node_modules\n');
  installVitest(hosted());
  // The law keeps a count: it refuses a tree that holds main's new read AND the head's.
  base = commit({
    'reads.txt': READS('1', '5'),
    [IDENTITY]: law('../reads.txt', 'main-read[^]*head-read'),
    [CLIENT]: law('reads.txt', 'main-read[^]*head-read'),
  });
  // #14540 lands on main: one more read. The law still passes there.
  main = commit({ 'reads.txt': READS('main-read', '5') });
  gitIn(hosted(), 'push', '-q', 'origin', 'main');
  // #14549: its own read, its law reviewed for the main it was proved on.
  refused = pull(
    base,
    {
      'reads.txt': READS('1', 'head-read'),
      [IDENTITY]: law('../reads.txt', 'main-read[^]*head-read', 'reviewed'),
      [CLIENT]: law('reads.txt', 'main-read[^]*head-read', 'reviewed'),
    },
    'refused'
  );
  // The fix: the law now counts both reads.
  fixed = pull(
    refused,
    {
      [IDENTITY]: law('../reads.txt', 'a-third-read', 'counts both'),
      [CLIENT]: law('reads.txt', 'a-third-read', 'counts both'),
    },
    'fixed'
  );
  // The agent's own clone and tree: no GitHub to reach, its own installed packages.
  mkdirSync(dirname(mine()), { recursive: true });
  gitIn(dir, 'clone', '-q', join(dir, 'origin.git'), mine());
  gitIn(mine(), 'remote', 'set-url', 'origin', join(dir, 'there-is-no-github-here.git'));
  gitIn(mine(), 'checkout', '-q', '-b', 'agent/work', refused);
  installVitest(mine());
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the local answer is the hosted answer', () => {
  it('names the law the hosted check named, before anything is pushed', () => {
    const there = hostedVerdict(refused);
    expect(there.verdict.failing).toEqual(FAILING);
    const here = local(['--base', main]);
    expect(here.status, here.stdout + here.stderr).toBe(OUTCOME.REFUSED);
    expect(here.verdict.laws).toEqual(there.chosen);
    for (const field of ['main', 'conflict', 'failing', 'mainFails', 'headFails'])
      expect(here.verdict[field], field).toEqual(there.verdict[field]);
    expect(here.verdict.head).toBe(refused);
    expect(here.stdout).toContain('REFUSED: 2 law(s) fail on the merge');
    expect(here.stdout).toContain(`  ${IDENTITY}`);
  });

  it('passes the fixed head, as the hosted check does', () => {
    const there = hostedVerdict(fixed);
    expect(there.verdict.failing).toEqual([]);
    const here = local(['--head', fixed, '--base', main]);
    expect(here.status, here.stdout + here.stderr).toBe(OUTCOME.DONE);
    expect(here.verdict.laws).toEqual(there.chosen);
    expect(here.verdict.failing).toEqual([]);
    expect(here.stdout).toContain('PASS: 2 law(s) pass on the merge');
  });

  it('takes origin/main as the clone has it when no --base is given', () => {
    expect(gitIn(mine(), 'rev-parse', 'origin/main')).toBe(main);
    const here = local([]);
    expect(here.verdict).toMatchObject({ main, head: refused, failing: FAILING });
  });

  it('reports a conflict, and a merge that changes no law, without a scratch tree', () => {
    const clash = pull(base, { 'reads.txt': READS('mine', '5') }, 'clash');
    const plain = pull(base, { 'notes.txt': 'x' }, 'plain');
    gitIn(mine(), 'fetch', '-q', join(dir, 'origin.git'), clash, plain);
    writeFileSync(seen(), '');
    const conflict = local(['--head', clash, '--base', main]);
    expect(conflict.status).toBe(OUTCOME.REFUSED);
    expect(conflict.verdict).toMatchObject({ conflict: true, failing: [] });
    expect(conflict.stdout).toContain('conflicts with main');
    expect(hostedVerdict(clash).verdict).toMatchObject({ conflict: true });
    const nothing = local(['--head', plain, '--base', base]);
    expect(nothing.status).toBe(OUTCOME.DONE);
    expect(nothing.stdout).toContain('PASS: neither side changed a law');
    expect(readFileSync(seen(), 'utf8')).toBe('');
  });
});

describe('the caller’s tree is never touched', () => {
  it('leaves the branch, the index, uncommitted work and untracked files as they were', () => {
    write(mine(), 'reads.txt', 'work in progress\n');
    write(mine(), 'untracked.txt', 'mine\n');
    const state = () => ({
      head: gitIn(mine(), 'rev-parse', 'HEAD'),
      branch: gitIn(mine(), 'symbolic-ref', '--short', 'HEAD'),
      status: gitIn(mine(), 'status', '--porcelain'),
      trees: gitIn(mine(), 'worktree', 'list', '--porcelain'),
      reads: readFileSync(join(mine(), 'reads.txt'), 'utf8'),
    });
    const before = state();
    try {
      const here = local(['--base', main]);
      // The committed head is judged, not the uncommitted edit.
      expect(here.verdict.failing).toEqual(FAILING);
      expect(state()).toEqual(before);
      expect(scratchTrees()).toEqual([]);
    } finally {
      gitIn(mine(), 'checkout', '-q', '--', 'reads.txt');
      rmSync(join(mine(), 'untracked.txt'));
    }
  });

  it('runs the laws in a scratch tree beside it, with a copy of its packages', () => {
    writeFileSync(seen(), '');
    local(['--base', main]);
    const runs = readFileSync(seen(), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      expect(run.cwd.startsWith(join(dirname(mine()), '.laws-on-current-main-')), run.cwd).toBe(
        true
      );
      expect(run.cwd.startsWith(mine())).toBe(false);
    }
  });

  it('keeps the scratch tree when asked, at the place it is told', () => {
    const scratch = join(dir, 'kept');
    const here = local(['--base', main, '--scratch', scratch, '--keep']);
    expect(here.status).toBe(OUTCOME.REFUSED);
    expect(existsSync(join(scratch, 'server/node_modules/.bin/vitest'))).toBe(true);
    // It will not write over a directory that is already there.
    const again = local(['--base', main, '--scratch', scratch]);
    expect(again.status).toBe(OUTCOME.UNKNOWN);
    expect(again.stdout).toContain('COULD NOT TELL');
    gitIn(mine(), 'worktree', 'remove', '--force', scratch);
  });
});

describe('nothing is fetched, no API is called, no token reaches a test', () => {
  it('answers with GitHub unreachable and every network call refused', () => {
    const calls = join(dir, 'network-calls');
    const guard = join(dir, 'no-network.mjs');
    writeFileSync(
      guard,
      `import { appendFileSync } from 'node:fs';
globalThis.fetch = (url) => { appendFileSync(${JSON.stringify(calls)}, String(url) + '\\n'); throw new Error('no network here'); };
`
    );
    writeFileSync(seen(), '');
    const here = local(['--base', main], { NODE_OPTIONS: `--import=${guard}` });
    expect(here.status, here.stdout + here.stderr).toBe(OUTCOME.REFUSED);
    expect(existsSync(calls)).toBe(false);
    // The clone's origin does not exist: a fetch would have failed the run.
    expect(existsSync(gitIn(mine(), 'remote', 'get-url', 'origin'))).toBe(false);
    const runs = readFileSync(seen(), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    for (const run of runs) {
      expect(run.env).toContain('PATH');
      expect(run.env).not.toContain('GH_TOKEN');
      expect(run.env).not.toContain('GITHUB_TOKEN');
    }
  });
});

describe('the packages of the scratch tree', () => {
  const trees = () => {
    const from = mkdtempSync(join(dir, 'from-'));
    const to = mkdtempSync(join(dir, 'to-'));
    for (const root of [from, to]) write(root, 'server/package-lock.json', '{"lockfileVersion":3}');
    mkdirSync(join(from, 'server/node_modules'), { recursive: true });
    return { from, to };
  };
  const spy = (status = 0) => {
    const calls: { command: string; args: string[]; cwd?: string }[] = [];
    const spawn = (command: string, args: string[], options: { cwd?: string } = {}) => {
      calls.push({ command, args, cwd: options.cwd });
      return { status };
    };
    return { calls, spawn };
  };

  it('are a copy of the caller’s when the merge has the caller’s own package files', () => {
    const { from, to } = trees();
    const { calls, spawn } = spy();
    givePackages({ from, to, root: 'server', log: () => {}, spawn });
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe('cp');
    expect(calls[0].args.slice(-2)).toEqual([
      realpathSync(join(from, 'server/node_modules')),
      join(to, 'server/node_modules'),
    ]);
  });

  it('are installed from the merged lockfile, without install scripts, when it differs', () => {
    const { from, to } = trees();
    write(to, 'server/package-lock.json', '{"lockfileVersion":3,"packages":{}}');
    const { calls, spawn } = spy();
    givePackages({ from, to, root: 'server', log: () => {}, spawn });
    expect(calls).toEqual([
      {
        command: 'npm',
        args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
        cwd: join(to, 'server'),
      },
    ]);
  });

  it('are never guessed: a copy or an install that fails stops the run', () => {
    const { from, to } = trees();
    expect(() => givePackages({ from, to, root: 'server', log: () => {}, ...spy(1) })).toThrow(
      /server packages could not be made/
    );
  });
});

describe('what it is told and what it says', () => {
  it('reads its arguments strictly', () => {
    expect(localArguments([])).toEqual({
      head: 'HEAD',
      main: 'origin/main',
      scratch: null,
      keep: false,
    });
    expect(localArguments(['--head', 'abc', '--base', 'def', '--scratch', '/x', '--keep'])).toEqual(
      {
        head: 'abc',
        main: 'def',
        scratch: '/x',
        keep: true,
      }
    );
    expect(localArguments(['--main', 'def']).main).toBe('def');
    expect(localArguments(['--base'])).toBeNull();
    expect(localArguments(['--base', '--upload-pack=x'])).toBeNull();
    expect(localArguments(['--fetch'])).toBeNull();
    const run = spawnSync(process.execPath, [SCRIPT, 'local', '--fetch'], { encoding: 'utf8' });
    expect(run.status).toBe(OUTCOME.USAGE);
    expect(run.stdout).toContain(LOCAL_USAGE);
  });

  it('says whose red a law is when it also fails without the merge', () => {
    const report = localReport({
      main: 'a'.repeat(40),
      head: 'b'.repeat(40),
      conflict: false,
      failing: [],
      mainFails: ['tests/main-is-red.law.test.ts'],
      headFails: ['tests/own.law.test.ts'],
      laws: ['tests/main-is-red.law.test.ts', 'tests/own.law.test.ts'],
    });
    expect(report.code).toBe(OUTCOME.DONE);
    expect(report.lines.join('\n')).toContain(
      'tests/main-is-red.law.test.ts also fails on main alone'
    );
    expect(report.lines.join('\n')).toContain('tests/own.law.test.ts also fails on the head alone');
  });
});
