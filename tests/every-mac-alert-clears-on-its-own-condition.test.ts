/**
 * EVERY MAC ALERT CLEARS ON ITS OWN CONDITION (2026-11-24).
 *
 * The install queue (InstallQueueServiceDown, InstallQueueJobFailed) and the git
 * maintenance guard (Git Maintenance Not Keeping Up) raised firing alerts that
 * nothing ever resolved: 6 and 34 were still firing on 2026-11-24, so their
 * Reliability Controller incidents could never clear. Each sender now measures
 * its own condition on every run and resolves through
 * public.fn_resolve_operational_alerts when the condition is clear.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';

const dir = 'operations/ops-mac';
const read = (f: string) => fs.readFileSync(`${dir}/${f}`, 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mac-alert-'));

describe('the git maintenance guard', () => {
  const run = (packs: number, limit: number) => {
    const root = tmp();
    const repo = path.join(root, 'repo');
    fs.mkdirSync(path.join(repo, '.git', 'objects', 'pack'), { recursive: true });
    for (let i = 0; i < packs; i++)
      fs.writeFileSync(path.join(repo, '.git', 'objects', 'pack', `p${i}.pack`), '');
    const log = path.join(root, 'guard.log');
    execFileSync('bash', [`${dir}/git-maintenance-guard.sh`], {
      env: {
        ...process.env,
        DRY_ALERTS: '1',
        GUARD_REPOS: repo,
        PACK_LIMIT: String(limit),
        GUARD_LOG: log,
      },
    });
    return { repo, out: fs.readFileSync(log, 'utf8') };
  };

  it('raises the backlog warning over the limit and does not resolve it', () => {
    const { repo, out } = run(3, 2);
    expect(out).toContain(`DRY alert firing/warning pack-backlog:${repo}:`);
    expect(out).not.toContain('DRY resolve');
  });

  it("resolves the repo's backlog warnings once it is back at or under the limit", () => {
    const { repo, out } = run(2, 2);
    expect(out).toContain(`DRY resolve pack-backlog:${repo}:`);
    expect(out).not.toContain('DRY alert firing');
  });

  describe('the clone every worktree shares is whole', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, env: gitFixtureEnvironment(), stdio: 'pipe' });
    /** A real clone of a two-commit repository, made by the git command `make`, then `after`. */
    const judge = (make: string[], after: (dir: string) => void = () => {}) => {
      const root = tmp();
      const from = path.join(root, 'from');
      fs.mkdirSync(from);
      git(from, 'init', '-q', '-b', 'main');
      git(from, 'config', 'uploadpack.allowFilter', 'true');
      for (const message of ['one', 'two'])
        git(
          from,
          ...['-c', 'user.name=law', '-c', 'user.email=law@example.invalid'],
          ...['commit', '-q', '--allow-empty', '-m', message]
        );
      const repo = path.join(root, 'repo');
      git(root, ...make, '-q', pathToFileURL(from).href, repo);
      after(repo);
      const log = path.join(root, 'guard.log');
      execFileSync('bash', [`${dir}/git-maintenance-guard.sh`], {
        env: { ...process.env, DRY_ALERTS: '1', GUARD_REPOS: repo, GUARD_LOG: log },
      });
      const out = fs.readFileSync(log, 'utf8');
      const fired =
        /DRY alert firing\/warning clone-not-whole:\S+ Shared Clone Is Not Whole (.*)/.exec(out);
      return {
        resolved: out.includes(`DRY resolve clone-not-whole:${repo}:`),
        cut: fired && (JSON.parse(fired[1]) as { cut: string }).cut,
      };
    };

    it('a complete clone resolves the warning', () => {
      expect(judge(['clone'])).toEqual({ resolved: true, cut: null });
    });

    it('a shallow clone is named, and resolves once it is complete', () => {
      expect(judge(['clone', '--depth', '1'])).toEqual({
        resolved: false,
        cut: 'shallow (.git/shallow)',
      });
      expect(
        judge(['clone', '--depth', '1'], (repo) => git(repo, 'fetch', '-q', '--unshallow'))
      ).toEqual({
        resolved: true,
        cut: null,
      });
    });

    it('a partial clone is named with the setting that keeps it so', () => {
      const { resolved, cut } = judge(['clone', '--filter=blob:none']);
      expect(resolved).toBe(false);
      expect(cut).toMatch(/^partial \(.*partialclonefilter blob:none/);
    });

    it('a remote that is an address is named too, as the shared clone had on January 1', () => {
      const name = 'remote.git@example.invalid:club/arena.git.promisor';
      expect(judge(['clone'], (repo) => git(repo, 'config', name, 'true')).cut).toBe(
        `partial (${name} true)`
      );
      expect(judge(['clone'], (repo) => git(repo, 'config', name, 'false')).resolved).toBe(true);
    });

    it('the filter left behind alone is enough: every fetch would use it', () => {
      const { resolved, cut } = judge(['clone'], (repo) =>
        git(repo, 'config', 'remote.origin.partialclonefilter', 'blob:none')
      );
      expect({ resolved, cut }).toEqual({
        resolved: false,
        cut: 'partial (remote.origin.partialclonefilter blob:none)',
      });
    });
  });

  it('resolves through the one narrow door for its own source', () => {
    expect(read('git-maintenance-guard.sh')).toContain(
      "public.fn_resolve_operational_alerts('mac-studio-git-maintenance',"
    );
  });
});

describe('the heartbeat clears the install-queue alerts', () => {
  const beat = read('heartbeat.sh');

  it('resolves queue-down while the queue process runs', () => {
    expect(beat).toMatch(
      /if pgrep -f 'ops\/install-queue\.sh' >\/dev\/null; then\n\s+echo "SELECT public\.fn_resolve_operational_alerts\('install-queue', 'queue-down:ops-mac-studio:'/
    );
  });

  it('resolves a failed job only when its migration is recorded or its PR closed', () => {
    expect(beat).toContain(
      "FROM supabase_migrations.schema_migrations m WHERE m.version = j->>'version'"
    );
    expect(beat).toContain("WHERE (j->>'closed')::boolean");
  });

  it('reads each failed job into its alert key, version and closed state', () => {
    const script = beat.match(/F=\$\(python3 - "\$Q\/failed" <<'PY'\n([\s\S]*?)\nPY\n/)?.[1];
    expect(script, 'the failed-job reader').toBeTruthy();
    const failed = tmp();
    fs.writeFileSync(
      path.join(failed, '20261118T233246-pr11326.job'),
      'PR=11326\nFILE=20261118233000_the_capped_satellite_executor.sql\nRESULT=install rc=3 (see log)\n'
    );
    fs.writeFileSync(
      path.join(failed, '20261103T192704-pr9448.job'),
      'PR=9448\nFILE=20261103190000_x.sql\nRESULT=PR closed without merge\n'
    );
    const py = path.join(tmp(), 'reader.py');
    fs.writeFileSync(py, script!);
    const rows = JSON.parse(execFileSync('python3', [py, failed], { encoding: 'utf8' }));
    expect(rows).toEqual([
      { key: 'failed:20261103T192704-pr9448.job', version: '20261103190000', closed: true },
      { key: 'failed:20261118T233246-pr11326.job', version: '20261118233000', closed: false },
    ]);
  });
});
