/**
 * The option preflight runs the repo-wide laws on the merge with the CURRENT base (fitfix24, 2026-12-21).
 *
 * #13899 put a law on main at noon (every priced measured table has a repository fit); #13875's checks had all run before
 * it, its preflight said green against an origin/main fetched hours earlier, it merged at 1:13 PM with a priced table and
 * no fit, and main went red for every PR. scripts/ops/horse-preflight-merged-laws.mjs makes the preflight fetch the base,
 * say FAIL when the base it checks against is not the remote's tip, and run the repo-wide laws on the merge.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MERGED_TREE_LAWS,
  baseFreshness,
  lawsPresent,
  materializeTree,
  refreshBase,
  remoteOf,
  runMergedLaws,
} from '../../scripts/ops/horse-preflight-merged-laws.mjs';

const ROOT = resolve(__dirname, '../..');
const tmp = (): string => mkdtempSync(join(resolve(process.env.TMPDIR ?? '/tmp'), 'pf-merged-'));
const g = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (cwd: string, file: string, text: string, msg: string): string => {
  mkdirSync(join(cwd, file, '..'), { recursive: true });
  writeFileSync(join(cwd, file), text);
  g(cwd, 'add', '-A');
  g(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', msg);
  return g(cwd, 'rev-parse', 'HEAD');
};

describe('the preflight checks the merge with the current base', () => {
  it('names the repo-wide laws, every one of them on this tree, the reproducibility law first', () => {
    expect(MERGED_TREE_LAWS.root[0]).toBe(
      'tests/a-live-table-is-reproducible-from-the-repo.law.test.ts'
    );
    for (const f of MERGED_TREE_LAWS.root) expect(existsSync(join(ROOT, f)), f).toBe(true);
    for (const f of MERGED_TREE_LAWS.server)
      expect(existsSync(join(ROOT, 'server', f)), f).toBe(true);
    expect(lawsPresent(ROOT)).toEqual({
      root: [...MERGED_TREE_LAWS.root],
      server: [...MERGED_TREE_LAWS.server],
    });
  });

  it('a base behind the remote tip is a FAIL; an unreadable remote is NOT RUN; the tip is a PASS', () => {
    expect(remoteOf('origin/main')).toEqual({ remote: 'origin', branch: 'main' });
    expect(remoteOf('HEAD~1')).toBeNull();
    expect(
      baseFreshness({ baseRef: 'origin/main', local: 'a'.repeat(40), remote: 'b'.repeat(40) })
        .status
    ).toBe('FAIL');
    expect(
      baseFreshness({ baseRef: 'origin/main', local: 'a'.repeat(40), remote: null }).status
    ).toBe('NOT RUN');
    expect(
      baseFreshness({ baseRef: 'origin/main', local: 'a'.repeat(40), remote: 'a'.repeat(40) })
        .status
    ).toBe('PASS');
  });

  it('a law that lands on the remote after the last fetch is seen: stale without a fetch, current with one', () => {
    const d = tmp();
    const origin = join(d, 'origin.git');
    g(d, 'init', '-q', '--bare', '-b', 'main', origin);
    const lane = join(d, 'lane');
    const other = join(d, 'other');
    for (const c of [lane, other]) {
      mkdirSync(c);
      g(c, 'init', '-q', '-b', 'main');
      g(c, 'remote', 'add', 'origin', origin);
    }
    commit(other, 'README', 'base\n', 'base');
    g(other, 'push', '-q', 'origin', 'main');
    g(lane, 'fetch', '-q', 'origin');
    g(lane, 'checkout', '-q', '-b', 'feature', 'origin/main');
    commit(lane, 'server/src/engine/T.data.ts', 'export const T = 1;\n', 'a new priced table');
    // the law lands on main after the lane's last fetch
    const tip = commit(other, 'tests/law.test.ts', '// every priced table has a fit\n', 'the law');
    g(other, 'push', '-q', 'origin', 'main');
    const stale = refreshBase(lane, 'origin/main', { fetch: false });
    expect(stale.remote).toBe(tip);
    expect(baseFreshness({ baseRef: 'origin/main', ...stale }).status).toBe('FAIL');
    const refs = g(lane, 'for-each-ref', '--format=%(refname)');
    const now = refreshBase(lane, 'origin/main');
    expect(now.fetched).toBe(true);
    expect(now.local).toBe(tip);
    expect(baseFreshness({ baseRef: 'origin/main', ...now }).status).toBe('PASS');
    expect(g(lane, 'for-each-ref', '--format=%(refname)')).toBe(refs);
    // the merge carries both the lane's table and main's law, and is written out without a ref
    const tree = g(lane, 'merge-tree', '--write-tree', 'HEAD', 'origin/main').split('\n')[0];
    const out = materializeTree(lane, tree, join(d, 'scratch'));
    expect(existsSync(join(out, 'tests/law.test.ts'))).toBe(true);
    expect(readFileSync(join(out, 'server/src/engine/T.data.ts'), 'utf8')).toContain('T = 1');
    expect(g(lane, 'for-each-ref', '--format=%(refname)')).toBe(refs);
  });

  it('a failing merged law is a FAIL naming the file; a green run is a PASS', () => {
    // any existing file stands in for the vitest binaries (a client CI shard installs no server packages)
    const binOf = (): string => process.execPath;
    const fail = runMergedLaws({
      root: ROOT,
      where: ROOT,
      label: 'test',
      binOf,
      run: (_bin: string, _args: string[], cwd: string) => ({
        status: cwd === ROOT ? 1 : 0,
        out: ' FAIL  tests/a-live-table-is-reproducible-from-the-repo.law.test.ts > A\n',
      }),
    });
    expect(fail.status).toBe('FAIL');
    expect(fail.files).toEqual(['tests/a-live-table-is-reproducible-from-the-repo.law.test.ts']);
    const missing = runMergedLaws({
      root: ROOT,
      where: ROOT,
      label: 'test',
      binOf: () => join(ROOT, 'no-such-vitest'),
      run: () => ({ status: 0, out: '' }),
    });
    expect(missing.status).toBe('NOT RUN');
    const pass = runMergedLaws({
      root: ROOT,
      where: ROOT,
      label: 'test',
      binOf,
      run: () => ({ status: 0, out: '' }),
    });
    expect(pass.status).toBe('PASS');
  });

  it('the preflight fetches the base and runs the merged laws whatever files the change touched', () => {
    const src = readFileSync(join(ROOT, 'scripts/ops/horse-option-preflight.mjs'), 'utf8');
    expect(src).toMatch(/M\.refreshBase\(root, baseRef, \{ fetch: a\.fetch \}\)/);
    expect(src).toMatch(/id: 'base-fresh'/);
    expect(src).toMatch(/M\.runMergedLaws\(\{ root, where: root,/);
    expect(src).toMatch(/M\.materializeTree\(root, mergeTree,/);
    expect(src).toMatch(/M\.runMergedLaws\(\{ root, where: dir,/);
    // the merged-law run is not gated on the changed files
    const block = src.slice(
      src.indexOf('// ── the repo-wide laws on the merge'),
      src.indexOf('// ── flag-off identity')
    );
    expect(block).not.toMatch(/changed/);
  });
});
