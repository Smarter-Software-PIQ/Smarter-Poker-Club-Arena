/**
 * A PUSH IS REFUSED BEFORE THE WAIT, NOT AFTER IT (2026-12-26).
 *
 * Two refusals reached agents late on 2026-12-25 and 26, after the work that
 * could have told them in seconds was already on this machine:
 *
 *   - three pushes waited for the core gate, a heavy slot and the Mac's load,
 *     and were then refused by the pre-push hook because node_modules was a
 *     symlink to another worktree's. scripts/agent-push.sh had printed a
 *     WARNING about it and gone on;
 *   - #14541 changed scripts/release/soak-duration-for-commit.py, a LOCKED
 *     release-custody file. GitHub's ownership check refused it an hour after
 *     the push. scripts/ci/ownership-check.mjs needs no network to say so.
 *
 * This drives the real helper against real Git fixtures and pins that the
 * linked node_modules is refused before anything is pushed and before the hook
 * starts, with its remedy; that the LOCKED change is SAID before the push, in
 * the hosted check's words, and never stops it (the release custodian's bare
 * `bash scripts/agent-push.sh` revert must land); and that nothing else that
 * pushed before is refused now.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';
import { evaluate, loadOwnershipMap } from '../scripts/ci/ownership-check.mjs';

// Each case builds a real repository and pushes it (see agentPushVerifiesTheRemoteRef).
vi.setConfig({ testTimeout: 120_000 });

const helper = resolve('scripts/agent-push.sh');
const env = () => gitFixtureEnvironment();

let fixture: string;
let bare: string;
let clone: string;
let tree: string;
let hookLog: string;

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=Push Fixture',
      '-c',
      'user.email=push@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, env: env(), encoding: 'utf8' }
  );
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};

const write = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const commit = (files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) write(tree, path, text);
  git(tree, 'add', '-A');
  git(tree, 'commit', '-qm', 'work');
  return git(tree, 'rev-parse', 'HEAD');
};

const push = (args: string[] = [], extra: NodeJS.ProcessEnv = {}) =>
  spawnSync('bash', [helper, ...args], {
    cwd: tree,
    env: { ...env(), AGENT_PUSH_LOAD_WAIT_SECONDS: '0', AGENT_PUSH_PR_BODY: '', ...extra },
    encoding: 'utf8',
  });

const onRemote = (branch = 'agent/feature') =>
  spawnSync(
    'git',
    ['--git-dir', bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
    {
      env: env(),
      encoding: 'utf8',
    }
  ).stdout.trim();

const hookRan = () => existsSync(hookLog) && readFileSync(hookLog, 'utf8').trim() !== '';

/** A package root the dependency probe calls "local": a lockfile and nothing to install. */
const PACKAGE = {
  'package.json': '{"name":"fixture","version":"1.0.0"}\n',
  'package-lock.json':
    '{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}\n',
};
const packages = () =>
  Object.fromEntries(
    ['', 'server/'].flatMap((root) =>
      Object.entries(PACKAGE).map(([file, text]) => [root + file, text])
    )
  );

/** Make `<root>/node_modules` a symlink to another tree's, as an agent saving an install does. */
const link = (root: string) => {
  const other = join(fixture, 'another-tree', root, 'node_modules');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, join(tree, root, 'node_modules'));
};

const OWNERSHIP = {
  lanes: {
    'release-custody': { description: 'release controls', sources: ['docs/x.md'] },
    tooling: { description: 'tools', sources: ['docs/x.md'] },
    brain: { description: 'decisions', sources: ['docs/x.md'] },
  },
  areas: [
    {
      lane: 'release-custody',
      locked: true,
      why: 'Release controls.',
      paths: ['scripts/release/**'],
      functions: [],
    },
    { lane: 'tooling', paths: ['scripts/ci/**'], functions: [] },
    { lane: 'brain', paths: ['server/src/engine/**'], functions: [] },
  ],
};

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'push-refused-'));
  bare = join(fixture, 'origin.git');
  clone = join(fixture, 'clone');
  tree = join(fixture, 'agent-work', 'tree');
  hookLog = join(fixture, 'hook.log');
  spawnSync('git', ['init', '--bare', '--initial-branch=main', bare], { env: env() });
  git(fixture, 'clone', bare, clone);
  write(clone, '.gitignore', 'node_modules\n');
  for (const [path, text] of Object.entries(packages())) write(clone, path, text);
  write(clone, 'ops/ownership.json', JSON.stringify(OWNERSHIP));
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'base');
  git(clone, 'push', 'origin', 'HEAD:refs/heads/main');
  const hooks = join(fixture, 'hooks');
  mkdirSync(hooks);
  // The hook stands for everything that costs minutes: it records that it ran.
  writeFileSync(join(hooks, 'pre-push'), `#!/usr/bin/env bash\necho ran >> "${hookLog}"\nexit 0\n`);
  chmodSync(join(hooks, 'pre-push'), 0o755);
  git(clone, 'config', 'core.hooksPath', hooks);
  git(clone, 'worktree', 'add', '-b', 'agent/feature', tree);
});
afterEach(() => rmSync(fixture, { recursive: true, force: true }));

describe('a symlinked node_modules is refused before the wait', () => {
  it('refuses a linked server node_modules when the push changes engine code, with the remedy', () => {
    const head = commit({ 'server/src/engine/Deal.ts': 'export const a = 1;\n' });
    link('server');
    const result = push();
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain(
      `REFUSED: ${join(git(tree, 'rev-parse', '--show-toplevel'), 'server')}/node_modules is a symlink`
    );
    expect(result.stderr).toMatch(
      /remedy: rm ".*\/server\/node_modules" && \(cd ".*\/server" && npm ci --ignore-scripts --no-audit --no-fund\)/
    );
    expect(hookRan()).toBe(false);
    expect(onRemote()).toBe('');
    expect(head).toMatch(/^[0-9a-f]{40}$/);
  });

  it('refuses a linked client node_modules when the push changes client code', () => {
    commit({ 'src/App.tsx': 'export const a = 1;\n' });
    link('');
    const result = push();
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toMatch(/REFUSED: \S+\/node_modules is a symlink/);
    expect(hookRan()).toBe(false);
    expect(onRemote()).toBe('');
  });

  it('pushes once the link is replaced by the tree’s own packages', () => {
    const head = commit({ 'server/src/engine/Deal.ts': 'export const a = 1;\n' });
    link('server');
    expect(push().status).toBe(2);
    rmSync(join(tree, 'server/node_modules'));
    const result = push();
    expect(result.status, result.stderr).toBe(0);
    expect(onRemote()).toBe(head);
    expect(hookRan()).toBe(true);
  });

  it('only warns when the push changes nothing the hook compiles with the linked package', () => {
    const head = commit({ 'docs/note.md': 'a note\n', 'src/App.tsx': 'export const a = 1;\n' });
    link('server');
    const result = push();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('WARNING');
    expect(result.stderr).toMatch(/remedy: rm ".*\/server\/node_modules"/);
    expect(onRemote()).toBe(head);
  });

  it('judges what THIS push adds, as the hook does: engine code already on the remote does not refuse a later docs push', () => {
    commit({ 'server/src/engine/Deal.ts': 'export const a = 1;\n' });
    expect(push().status).toBe(0);
    link('server');
    const head = commit({ 'docs/note.md': 'a note\n' });
    const result = push();
    expect(result.status, result.stderr).toBe(0);
    expect(onRemote()).toBe(head);
  });

  it('holds the hook’s own two expressions, so the two cannot come apart', () => {
    const hook = readFileSync(resolve('.husky/pre-push'), 'utf8');
    const source = readFileSync(helper, 'utf8');
    for (const name of ['CA_CLIENT_COMPILE_PATHS', 'CA_SERVER_COMPILE_PATHS']) {
      const expression = new RegExp(`^${name}='([^']+)'$`, 'm').exec(source)?.[1];
      expect(expression, name).toBeTruthy();
      expect(hook, name).toContain(`if echo "$FILES" | grep -qE '${expression}'; then`);
    }
  });
});

describe('a LOCKED area without its lane is said before the push, and never stops it', () => {
  const LOCKED_FILE = 'scripts/release/soak-duration-for-commit.py';
  const WILL_REFUSE =
    "WARNING: GitHub's ownership check will refuse this pull request unless the description declares Lane: release-custody. The push goes on.";
  const body = (text: string) => {
    const file = join(fixture, 'body.md');
    writeFileSync(file, text);
    return file;
  };
  /** What the hosted check answers for the same files and description. */
  const hosted = (files: string[], description: string) =>
    evaluate({
      map: loadOwnershipMap(join(tree, 'ops/ownership.json')),
      files: files.map((path) => ({ path, status: 'modified' })),
      functions: [],
      body: description,
    });

  it('says the #14541 refusal in the hosted check’s words before the hook starts, and pushes', () => {
    const files = [LOCKED_FILE, 'server/src/engine/Deal.ts'];
    const head = commit(Object.fromEntries(files.map((path) => [path, 'x = 1\n'])));
    const answer = hosted(files, '');
    expect(answer.locked).toBe(true);
    const result = push();
    expect(result.status, result.stderr).toBe(0);
    for (const finding of answer.findings.filter((f: { level: string }) => f.level === 'locked'))
      expect(result.stderr).toContain(`WARNING: LOCKED: ${finding.message.replace(/`/g, '')}`);
    expect(result.stderr).toContain(WILL_REFUSE);
    // Said before the push: the warning comes ahead of the line that starts it.
    expect(result.stderr.indexOf(WILL_REFUSE)).toBeLessThan(
      result.stderr.indexOf('pushing agent/feature')
    );
    expect(hookRan()).toBe(true);
    expect(onRemote()).toBe(head);
  });

  it('lets the custodian’s bare revert land: only a LOCKED release file, no description, no argument', () => {
    // scripts/release/draft-revert-bad-commit.py plans exactly `bash scripts/agent-push.sh`.
    const head = commit({ [LOCKED_FILE]: 'x = 1\n' });
    const result = spawnSync('bash', [helper], {
      cwd: tree,
      env: { ...env(), AGENT_PUSH_LOAD_WAIT_SECONDS: '0' },
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      `WARNING: LOCKED: ${LOCKED_FILE} is in a LOCKED release-custody area`
    );
    expect(result.stderr).toContain(WILL_REFUSE);
    expect(result.stderr).toContain('VERIFIED');
    expect(onRemote()).toBe(head);
  });

  it('warns the same way when the description declares another lane, and pushes', () => {
    const head = commit({ [LOCKED_FILE]: 'x = 1\n' });
    const result = push(['--body', body('## What\n\nLane: brain\n')]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain(WILL_REFUSE);
    expect(onRemote()).toBe(head);
  });

  it.each([
    ['--body <file>', (file: string) => push(['--body', file])],
    ['--body=<file>', (file: string) => push([`--body=${file}`])],
    ['AGENT_PUSH_PR_BODY', (file: string) => push([], { AGENT_PUSH_PR_BODY: file })],
  ])('says nothing about a lock when %s declares the lane', (_name, run) => {
    const head = commit({ [LOCKED_FILE]: 'x = 1\n' });
    const description = 'Fixes the soak list.\n\nLane: release-custody\n';
    expect(hosted([LOCKED_FILE], description).locked).toBe(false);
    const result = run(body(description));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain('WARNING: LOCKED');
    expect(result.stderr).not.toContain('will refuse');
    expect(onRemote()).toBe(head);
  });

  it('prints what the hosted check only warns about, and pushes', () => {
    const files = ['scripts/ci/a-check.mjs', 'server/src/engine/Deal.ts'];
    const head = commit(Object.fromEntries(files.map((path) => [path, 'export const a = 1;\n'])));
    const description = 'Lane: brain\n';
    const answer = hosted(files, description);
    expect(answer.locked).toBe(false);
    expect(answer.findings.map((f: { kind: string }) => f.kind)).toEqual(['foreign-path']);
    const result = push(['--body', body(description)]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('ownership: Changes 1 path(s) owned by lane tooling');
    expect(result.stderr).not.toContain('will refuse');
    expect(onRemote()).toBe(head);
  });

  it('counts every file the branch changes since main, like the pull request, not only the newest commit', () => {
    commit({ [LOCKED_FILE]: 'x = 1\n' });
    expect(push().status).toBe(0);
    const head = commit({ 'docs/another.md': 'more\n' });
    const result = push();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain(WILL_REFUSE);
    expect(onRemote()).toBe(head);
  });

  it('says so when the check cannot run, and pushes: GitHub stays the judge', () => {
    const head = commit({ 'ops/ownership.json': '{ not json', [LOCKED_FILE]: 'x = 1\n' });
    const result = push();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('WARNING: the ownership check could not run here');
    expect(onRemote()).toBe(head);
  });

  it('names an argument it does not know and a description file that is not there, and pushes', () => {
    const head = commit({ [LOCKED_FILE]: 'x = 1\n' });
    const unknown = push(['--bodyy', 'x']);
    expect(unknown.status, unknown.stderr).toBe(0);
    expect(unknown.stderr).toContain("WARNING: ignoring unknown argument '--bodyy'");
    expect(unknown.stderr).toContain("WARNING: ignoring unknown argument 'x'");
    expect(onRemote()).toBe(head);
    const next = commit({ 'docs/note.md': 'a note\n' });
    const missing = push(['--body', join(fixture, 'nowhere.md')]);
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stderr).toContain('does not exist; going on without a description');
    expect(missing.stderr).toContain(WILL_REFUSE);
    expect(onRemote()).toBe(next);
    const last = commit({ 'docs/more.md': 'more\n' });
    const bare = push(['--body']);
    expect(bare.status, bare.stderr).toBe(0);
    expect(bare.stderr).toContain('--body names no file');
    expect(onRemote()).toBe(last);
  });
});
