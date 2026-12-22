/**
 * A GATEWAY RELEASE NAMES ITS BLOCKER (2026-12-22, issue #13928).
 *
 * Three things went wrong together and each is pinned here:
 *
 * 1. The private-record gateway's host-owned activation helper refused every
 *    release from 2026-11-18 with only "independent host identity is
 *    unqualified", so nobody could tell which of its four conditions failed.
 *    The helper and the read-only inspector now share one function that names
 *    each failed condition, as a name and never as an identifier value.
 * 2. Nothing read whether the live gateway was behind main: the old revision
 *    kept serving for five weeks while gateway fixes merged. The production
 *    integrity audit now keeps one issue when a gateway-source change (derived
 *    from the gateway build itself) has waited more than 48 hours, with
 *    UNKNOWN as its own outcome.
 * 3. #13875 merged green after #13899 put a new law on main, because no
 *    required check ran against the main it merged into. A commit status now
 *    runs the laws either side changed on the merge with CURRENT main, and a
 *    law-changing push to main sets every open verdict back to pending.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  assertGatewayHostIdentity,
  gatewayHostIdentityConditions,
  gatewayHostIdentityFailures,
  gatewayMachineIdSha256,
  parseGatewayHostRecord,
} from '../scripts/ci/private-record-gateway-host-identity.mjs';
import { inspectHost } from '../scripts/ci/private-record-gateway-inspect.mjs';
import {
  GRACE_HOURS,
  gatewaySourceFiles,
  judgeGatewayFreshness,
  pendingGatewayCommits,
  readGatewayHealth,
} from '../scripts/ci/private-record-gateway-freshness.mjs';
import {
  CONTEXT,
  finalStatus,
  invalidationTargets,
  isLawTest,
  lawsChangedByPush,
  lawsToRun,
} from '../scripts/ci/laws-on-current-main.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const THIS_MACHINE = gatewayMachineIdSha256('8de277067b3544d4b65c267d0edab928');
const ENGINE = 'e'.repeat(64);
const qualified = () => ({
  originMachineIdSha256: THIS_MACHINE,
  engineMachineIdSha256: ENGINE,
  independentHostVerified: true,
});

describe('1. the activation refusal names the failed identity condition, never a value', () => {
  it('a qualified record passes', () => {
    expect(() => assertGatewayHostIdentity(qualified(), THIS_MACHINE)).not.toThrow();
  });

  it.each([
    ['engine id missing', { engineMachineIdSha256: undefined }, 'engineIdWellFormed'],
    ['engine id malformed', { engineMachineIdSha256: 'E'.repeat(64) }, 'engineIdWellFormed'],
    ['origin is another machine', { originMachineIdSha256: 'd'.repeat(64) }, 'originIsThisMachine'],
    ['engine is this machine', { engineMachineIdSha256: THIS_MACHINE }, 'engineIsNotThisMachine'],
    ['independence not verified', { independentHostVerified: 'true' }, 'independentHostVerified'],
  ])('%s', (_label, change, name) => {
    const record = { ...qualified(), ...change };
    let message = '';
    try {
      assertGatewayHostIdentity(record, THIS_MACHINE);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^independent host identity is unqualified: /);
    expect(message).toContain(name);
    expect(
      gatewayHostIdentityFailures(gatewayHostIdentityConditions(record, THIS_MACHINE))
    ).toEqual([name]);
    for (const value of [THIS_MACHINE, ENGINE, 'd'.repeat(64), 'E'.repeat(64)])
      expect(message).not.toContain(value);
  });

  it('a record that is not JSON is refused without echoing its bytes', () => {
    expect(() => parseGatewayHostRecord('{"originMachineIdSha256":"abc123secret')).toThrow(
      /^host identity record is not valid JSON$/
    );
    expect(() => parseGatewayHostRecord('[]')).toThrow(/not a JSON object/);
  });

  it('the host-owned helper refuses through the shared conditions (wiring)', () => {
    const helper = read('scripts/ci/private-record-gateway-activate.mjs');
    expect(helper).toMatch(/assertGatewayHostIdentity\(host, actual\)/);
    expect(helper).toMatch(/parseGatewayHostRecord\(readFileSync\(configPath/);
    expect(helper).not.toMatch(/throw new Error\('independent host identity is unqualified'\)/);
    // The helper and its shared module reach the host together: bootstrap installs both.
    const bootstrap = read('scripts/ci/private-record-gateway-bootstrap.mjs');
    expect(bootstrap).toMatch(/\['activate', 'artifact', 'boot', 'host-identity'\]/);
  });

  it('the read-only inspector reports the same booleans and no identifier', () => {
    const preimage = 'site {\n respond "x"\n}\n';
    const record = { ...qualified(), originMachineIdSha256: 'd'.repeat(64) };
    const io = {
      readProtectedFile(path: string) {
        if (path === '/etc/caddy/Caddyfile') return Buffer.from(preimage);
        if (path === '/etc/machine-id') return Buffer.from('8de277067b3544d4b65c267d0edab928\n');
        if (path === '/proc/meminfo') return Buffer.from('MemAvailable: 1 kB\n');
        if (path === '/etc/club-arena/private-record-gateway-host.json')
          return Buffer.from(JSON.stringify(record));
        throw new Error('unexpected');
      },
      metadata: () => ({ kind: 'file', uid: 0, mode: 0o600 }),
      availableDiskBytes: () => 1,
      nodeVersion: () => 'v22.0.0',
    };
    const result = inspectHost(Buffer.from(preimage).toString('base64'), io);
    expect(result.hostIdentity).toEqual({
      state: 'observed',
      qualified: false,
      conditions: {
        engineIdWellFormed: true,
        originIsThisMachine: false,
        engineIsNotThisMachine: true,
        independentHostVerified: true,
      },
      failed: ['originIsThisMachine'],
    });
    expect(JSON.stringify(result.hostIdentity)).not.toContain('d'.repeat(64));
    expect(JSON.stringify(result.hostIdentity)).not.toContain(ENGINE);
  });
});

describe('2. a live gateway that falls behind main is named, and UNKNOWN is its own outcome', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const live = { ok: true, revision: 'a'.repeat(40) };
  const commit = (hoursAgo: number) => ({
    sha: 'b'.repeat(40),
    committedAt: new Date(now - hoursAgo * 3600000).toISOString(),
    subject: 'fix(private-record): something',
  });

  it('the grace period is 48 hours', () => expect(GRACE_HOURS).toBe(48));

  it('unreadable health or an incomparable revision is UNKNOWN, never current', () => {
    expect(
      judgeGatewayFreshness({ health: { ok: false, reason: 'HTTP 502' }, pending: [], now })
    ).toMatchObject({
      outcome: 'UNKNOWN',
      code: 3,
    });
    expect(judgeGatewayFreshness({ health: live, pending: null, now })).toMatchObject({
      outcome: 'UNKNOWN',
      code: 3,
    });
  });

  it('nothing pending, or a change younger than the grace, is current', () => {
    expect(judgeGatewayFreshness({ health: live, pending: [], now })).toMatchObject({
      outcome: 'CURRENT',
      code: 0,
    });
    expect(judgeGatewayFreshness({ health: live, pending: [commit(47)], now })).toMatchObject({
      outcome: 'CURRENT',
      code: 0,
    });
  });

  it('a change older than the grace is BEHIND, with a title and an issue body', () => {
    const verdict = judgeGatewayFreshness({ health: live, pending: [commit(2), commit(49)], now });
    expect(verdict).toMatchObject({ outcome: 'BEHIND', code: 1 });
    expect(verdict.title).toMatch(
      /^Private-record gateway is behind main: 2 gateway-source change/
    );
    expect(verdict.body).toContain(live.revision);
  });

  it('the health reader turns the SPA, a non-gateway or a missing revision into UNKNOWN', async () => {
    const answer =
      (body: unknown, ok = true, json = true) =>
      async () =>
        ({
          ok,
          status: ok ? 200 : 503,
          json: async () => {
            if (!json) throw new SyntaxError('not json');
            return body;
          },
        }) as Response;
    expect((await readGatewayHealth(answer('<html>', true, false))).ok).toBe(false);
    expect(
      (await readGatewayHealth(answer({ service: 'other', revision: 'a'.repeat(40) }))).ok
    ).toBe(false);
    expect((await readGatewayHealth(answer({ service: 'private-record-gateway' }))).ok).toBe(false);
    expect((await readGatewayHealth(answer({}, false))).ok).toBe(false);
    expect(
      await readGatewayHealth(
        answer({ service: 'private-record-gateway', revision: 'a'.repeat(40), sourceReady: true })
      )
    ).toEqual({
      ok: true,
      revision: 'a'.repeat(40),
      sourceReady: true,
    });
  });

  it('the gateway source is derived from the gateway build, not a hand-kept list', () => {
    const ts = createRequire(join(ROOT, 'package.json'))('typescript');
    const files = gatewaySourceFiles(ROOT, ts);
    expect(files).toContain('server/src/privateRecordGateway.ts');
    expect(files).toContain('server/src/transport/PrivateRecordGateway.ts');
    expect(files).toContain('server/package-lock.json');
    expect(files).toContain('server/tsconfig.private-record-gateway.json');
    expect(files.some((f: string) => f.includes('node_modules') || /\.test\.ts$/.test(f))).toBe(
      false
    );
    // The engine entry point is not part of the gateway build.
    expect(files).not.toContain('server/src/index.ts');
  });

  it('a commit counts only while its file still differs from the live revision', () => {
    const repo = mkdtempSync(join(tmpdir(), 'gateway-freshness-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
          encoding: 'utf8',
        }).trim();
      git('init', '-q', '-b', 'main');
      mkdirSync(join(repo, 'src'));
      writeFileSync(join(repo, 'src/gw.ts'), 'one\n');
      writeFileSync(join(repo, 'src/other.ts'), 'one\n');
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      const liveSha = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'src/other.ts'), 'two\n');
      git('commit', '-qam', 'not gateway');
      expect(pendingGatewayCommits(repo, liveSha, ['src/gw.ts'])).toEqual([]);
      writeFileSync(join(repo, 'src/gw.ts'), 'two\n');
      git('commit', '-qam', 'gateway change');
      const pending = pendingGatewayCommits(repo, liveSha, ['src/gw.ts']);
      expect(pending.map((c: { subject: string }) => c.subject)).toEqual(['gateway change']);
      expect(pendingGatewayCommits(repo, 'c'.repeat(40), ['src/gw.ts'])).toBeNull();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('the audit runs it read-only, keeps one issue, and carries UNKNOWN as a failure (wiring)', () => {
    const workflow = parse(read('.github/workflows/production-integrity-audit.yml'));
    const job = workflow.jobs.private_record_gateway_is_current;
    expect(job).toBeTruthy();
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job.permissions).toEqual({ contents: 'read', issues: 'write' });
    const text = JSON.stringify(job.steps);
    expect(text).toContain('node scripts/ci/private-record-gateway-freshness.mjs');
    expect(text).toContain('private-record-gateway-behind');
    expect(text).toContain('exit \\"$CODE\\"');
    expect(text).not.toMatch(/gh workflow run|repository_dispatch|gh run rerun|dispatches/);
  });
});

describe('3. the laws run on the merge with current main', () => {
  it('a law that landed on main after the pull request is selected (the #13875 case)', () => {
    const laws = lawsToRun({
      mainSide: ['tests/a-live-table-is-reproducible-from-the-repo.law.test.ts', 'src/a.ts'],
      prSide: [
        'server/src/engine/HorseTable.data.ts',
        'server/src/engine/aRule.law.test.ts',
        'docs/x.md',
      ],
    });
    expect(laws).toEqual({
      root: ['tests/a-live-table-is-reproducible-from-the-repo.law.test.ts'],
      server: ['src/engine/aRule.law.test.ts'],
    });
  });

  it('only real law tests either vitest runs are law tests', () => {
    expect(isLawTest('tests/x.law.test.ts')).toBe(true);
    expect(isLawTest('tests/x.law.test.tsx')).toBe(true);
    expect(isLawTest('server/src/x.law.test.ts')).toBe(true);
    expect(isLawTest('tests/x.test.ts')).toBe(false);
    expect(isLawTest('docs/laws.d/tests-x.law.test.ts.md')).toBe(false);
    expect(isLawTest('scripts/horse-measure/templates/horse-complaint.law.test.ts.tmpl')).toBe(
      false
    );
    expect(isLawTest('tests/_archive/x.law.test.ts')).toBe(false);
  });

  it('a push reopens verdicts only when it adds or changes a law', () => {
    expect(lawsChangedByPush('M\tsrc/a.ts\nD\ttests/gone.law.test.ts')).toEqual([]);
    expect(
      lawsChangedByPush('A\ttests/new.law.test.ts\nR100\ttests/old.ts\ttests/renamed.law.test.ts')
    ).toEqual(['tests/new.law.test.ts', 'tests/renamed.law.test.ts']);
  });

  it('only open, ready, same-repository pull requests into main are reopened', () => {
    const pr = (n: number, extra: Record<string, unknown> = {}) => ({
      number: n,
      state: 'open',
      draft: false,
      base: { ref: 'main' },
      head: { sha: String(n).padStart(40, '0'), repo: { full_name: 'o/r' } },
      ...extra,
    });
    expect(
      invalidationTargets(
        [
          pr(1),
          pr(2, { draft: true }),
          pr(3, { base: { ref: 'other' } }),
          pr(4, { head: { sha: 'x', repo: { full_name: 'o/r' } } }),
          pr(5, { head: { sha: '5'.repeat(40), repo: { full_name: 'fork/r' } } }),
        ],
        { repository: 'o/r' }
      )
    ).toEqual([{ number: 1, sha: '1'.padStart(40, '0') }]);
  });

  it('success is posted only for the main that was verified', () => {
    const main = 'a'.repeat(40);
    expect(
      finalStatus({ passed: true, verifiedMain: main, currentMain: main, lawsSince: [] }).state
    ).toBe('success');
    expect(
      finalStatus({ passed: true, verifiedMain: main, currentMain: 'b'.repeat(40), lawsSince: [] })
        .state
    ).toBe('success');
    expect(
      finalStatus({
        passed: true,
        verifiedMain: main,
        currentMain: 'b'.repeat(40),
        lawsSince: ['tests/n.law.test.ts'],
      }).state
    ).toBe('pending');
    expect(
      finalStatus({ passed: true, verifiedMain: main, currentMain: null, lawsSince: [] }).state
    ).toBe('error');
    expect(
      finalStatus({ passed: false, verifiedMain: main, currentMain: main, lawsSince: [] }).state
    ).toBe('failure');
    expect(finalStatus({ conflicted: true, verifiedMain: main }).state).toBe('failure');
  });

  it('the workflow verifies on every pull request event and reopens on every push (wiring)', () => {
    const workflow = parse(read('.github/workflows/laws-on-current-main.yml'));
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
    expect(workflow.on.push.branches).toEqual(['main']);
    expect(workflow.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
      statuses: 'write',
    });
    // A shared push group keeps one pending run and would drop a push's laws.
    expect(workflow.concurrency.group).toContain("format('push-{0}', github.sha)");
    expect(workflow.concurrency['cancel-in-progress']).toBe(
      "${{ github.event_name == 'pull_request' }}"
    );
    expect(JSON.stringify(workflow.jobs.verify.steps)).toContain('laws-on-current-main.mjs verify');
    expect(JSON.stringify(workflow.jobs.invalidate.steps)).toContain(
      'laws-on-current-main.mjs invalidate'
    );
    expect(CONTEXT).toBe('Laws pass on the merge with current main');
  });
});
