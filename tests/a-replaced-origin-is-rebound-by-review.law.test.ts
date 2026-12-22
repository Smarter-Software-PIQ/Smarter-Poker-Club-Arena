/**
 * A REPLACED ORIGIN IS REBOUND BY REVIEW (2026-12-22, issue #13928).
 *
 * The static origin moved to a new box on 2026-12-13. Its gateway files came
 * across and its machine id did not, so the host refused every private-record
 * gateway release and no reviewed route could correct the record: bootstrap is
 * first-install only. Component private-record-rebind is that route. These pins
 * keep it narrow: protected main only, the pinned origin host key, a dry run
 * unless the payload carries the literal true, the machine identity named by
 * the dispatch, and nothing reachable but the one record and four helpers. The
 * behaviour itself is proved by scripts/ci/private-record-gateway-rebind.test.mjs,
 * which the job runs before it opens SSH.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  admitRebindDispatch,
  judgeRebind,
} from '../scripts/ci/private-record-gateway-rebind-transport.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const caller = parse(read('.github/workflows/publish-club-arena.yml'));
const transaction = parse(read('.github/workflows/publish-club-arena-transaction.yml'));
const job = transaction.jobs['rebind-record-gateway-host'];
const step = (name: string) => {
  const found = job.steps.filter((entry: any) => entry.name === name);
  expect(found).toHaveLength(1);
  return found[0];
};
const QUALIFY = 'Qualify every rebind refusal, the atomic write and rollback';
const ADMIT = 'Admit the dispatch against the public gateway route';
const HOST = 'Check or rebind the recorded origin identity on the established host';

describe('the rebind has one protected entry', () => {
  it('is a component of the one publisher, inside its production lock', () => {
    const target = caller.jobs['publish-needed'].steps.find((entry: any) => entry.id === 'target');
    expect(target.run).toMatch(/\|private-record-inspect\|private-record-rebind\) ;;/);
    expect(caller.jobs.production.if).toContain(
      "needs.publish-needed.outputs.component == 'private-record-rebind'"
    );
    expect(caller.jobs.production.concurrency.group).toBe('publish-club-arena-production');
  });

  it('has the authority, environment and permissions of the other gateway components', () => {
    const inspect = transaction.jobs['inspect-record-gateway-host'];
    expect(job.if).toBe(inspect.if.replace('private-record-inspect', 'private-record-rebind'));
    expect(job.environment).toBe('ci-main');
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job.permissions).toEqual({ contents: 'read' });
    // Only the origin login the inspector already uses; no engine, database or gateway key.
    expect([...new Set(JSON.stringify(job).match(/secrets\.[A-Z_]+/g))].sort()).toEqual([
      'secrets.CA_ORIGIN_HOST',
      'secrets.CA_ORIGIN_HOST_KEY',
      'secrets.CA_ORIGIN_SSH_KEY',
    ]);
  });
});

describe('it qualifies, then admits, then speaks to the pinned host once', () => {
  it('runs its behaviour tests and the public comparison before SSH', () => {
    const names = job.steps.map((entry: any) => entry.name).filter(Boolean);
    expect(names.indexOf(QUALIFY)).toBeLessThan(names.indexOf(ADMIT));
    expect(names.indexOf(ADMIT)).toBeLessThan(names.indexOf(HOST));
    expect(step(QUALIFY).run).toBe('node --test scripts/ci/private-record-gateway-rebind.test.mjs');
    for (const entry of job.steps) {
      expect(entry['continue-on-error']).toBeUndefined();
      if (entry.name !== HOST) expect(entry.run ?? '').not.toMatch(/\bssh\b|sudo/);
    }
  });

  it('writes nothing on the host outside the reviewed module, sent on standard input', () => {
    const run: string = step(HOST).run;
    expect(run.match(/timeout 60s ssh /g)).toHaveLength(1);
    for (const option of [
      'BatchMode=yes',
      'IdentitiesOnly=yes',
      'StrictHostKeyChecking=yes',
      'UserKnownHostsFile=$WORK/host',
      'GlobalKnownHostsFile=/dev/null',
      'ConnectTimeout=15',
    ])
      expect(run).toContain(option);
    expect(run).toContain(
      '"ci@$ORIGIN_HOST" sudo -n /usr/bin/node --input-type=module - < "$WORK/transport.mjs" > "$WORK/verdict.json"'
    );
    expect(run).toContain('verdict "$WORK/verdict.json" "$CODE"');
    expect(run).not.toMatch(/scp|rsync|systemctl|tee|cat "\$WORK\/transport/);
  });
});

describe('a real run is asked for explicitly', () => {
  it('passes both payload fields through the environment, never into a command', () => {
    expect(step(ADMIT).env).toEqual({
      EXPECTED_MACHINE_ID_SHA256:
        "${{ github.event.client_payload.expected_machine_id_sha256 || '' }}",
      REBIND_APPLY_JSON: '${{ toJSON(github.event.client_payload.rebind_apply) }}',
    });
    for (const entry of job.steps) expect(entry.run ?? '').not.toContain('client_payload');
  });

  it('is a dry run by default and refuses a rerun or an unnamed machine', () => {
    const env = {
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_RUN_ID: '1',
      REVISION: 'b'.repeat(40),
      EXPECTED_MACHINE_ID_SHA256: 'c'.repeat(64),
      REBIND_APPLY_JSON: 'null',
    };
    expect(admitRebindDispatch(env).apply).toBe(false);
    expect(admitRebindDispatch({ ...env, REBIND_APPLY_JSON: 'true' }).apply).toBe(true);
    expect(() => admitRebindDispatch({ ...env, REBIND_APPLY_JSON: '"true"' })).toThrow();
    expect(() => admitRebindDispatch({ ...env, GITHUB_RUN_ATTEMPT: '2' })).toThrow();
    expect(() => admitRebindDispatch({ ...env, EXPECTED_MACHINE_ID_SHA256: '' })).toThrow();
    expect(judgeRebind('', '0').ok).toBe(false);
  });
});

describe('the next replaced origin is found and has a procedure', () => {
  it('the inspector compares the installed helpers with the checkout and warns', () => {
    const run = JSON.stringify(transaction.jobs['inspect-record-gateway-host'].steps);
    expect(run).toContain('reviewedHelperHashes(process.cwd())');
    expect(run).toContain('::warning::Installed gateway helpers are not this checkout');
    expect(run).toContain('::warning::Gateway publication is refused on this host');
  });

  it('the hourly issue, the runbook and the origin README name the route', () => {
    const heading = 'Rebinding after the origin host was replaced';
    expect(read('scripts/ci/private-record-gateway-freshness.mjs')).toContain(heading);
    expect(read('infra/ca-origin/PRIVATE-RECORD-GATEWAY.md')).toContain(`### ${heading}`);
    expect(read('infra/ca-origin/README.md')).toContain('private-record-rebind');
  });

  it('the hosting qualification runs the rebind tests too', () => {
    expect(read('scripts/ci/test-private-record-hosting.sh')).toContain(
      'private-record-gateway-rebind.test.mjs'
    );
  });
});
