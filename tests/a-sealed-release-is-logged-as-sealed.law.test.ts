// tests/a-sealed-release-is-logged-as-sealed.law.test.ts
//
// The engine cutover log (issue #11599) says what production serves. On 2026-12-29, 2026-12-31 and 2027-01-01 an
// engine sealed, the check after the swap failed, no rollback ran, and the log said "REFUSED (the serving engine keeps
// running)" about the engine that was serving. The next entry then counted its changes from the wrong release, and the
// late-hands reading, which looks for a seal, never ran. These cases run the real steps with a stand-in `gh`.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { isDue } from '../scripts/operations/late-hands-after-swap.mjs';
import { findCutoverComment } from '../scripts/ops/post-cutover-receipt.mjs';

const workflow = parse(
  readFileSync(resolve(__dirname, '../.github/workflows/auto-deploy-hetzner.yml'), 'utf8')
);
const post = workflow.jobs['cutover-log'].steps.find(
  (s: { name?: string }) => s.name === 'Comment once on the Engine cutover log issue'
);
const canary = workflow.jobs.deploy.steps.find((s: { id?: string }) => s.id === 'canary');

const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const RUN = 'https://github.com/o/r/actions/runs/777';

function log(env: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cutover-log-'));
  const out = join(dir, 'posted');
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash
case "$*" in
  *"--method POST"*) for a in "$@"; do case "$a" in body=*) printf '%s' "\${a#body=}" > '${out}';; esac; done;;
  *"/actions/runs/"*) echo 2027-01-01T06:33:29Z;;
  *"/comments?"*) printf 'Cycle: x\\nResult: SEALED\\nSealed SHA: \`${OLD}\`\\n';;
  *"/compare/"*) echo '#1, #2';;
  *) exit 9;;
esac
`
  );
  chmodSync(join(dir, 'gh'), 0o755);
  const run = spawnSync('bash', ['-c', post.run], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      REPO: 'o/r',
      LOG_ISSUE: '11599',
      GITHUB_RUN_ID: '777',
      ENGINE_SHA: SHA,
      OWNER_WINDOW_ID: '',
      FAILED_STAGE: '',
      EXIT_STAGE: '',
      EXIT_ERROR: '',
      SUPERSEDED_BY: '',
      FREEZE_DRAIN_SUMMARY: '',
      SHIPPED: 'false',
      ROLLBACK_HANDED: 'false',
      DEPLOY_RESULT: 'failure',
      RUN_URL: RUN,
      ...env,
    },
  });
  expect(run.status, run.stderr).toBe(0);
  return readFileSync(out, 'utf8');
}

const entry = (body: string) => [
  { id: 1, body, created_at: '2027-01-01T07:04:35Z', user: { login: 'github-actions[bot]' } },
];
const CANARY_FAILED = {
  RELEASE_RESULT: 'sealed',
  EXIT_STAGE: 'canary',
  EXIT_ERROR: 'step canary ended failure',
};

describe('a sealed release is logged as sealed', () => {
  it('says SEALED, and names the failed check, when no rollback was accepted', () => {
    const body = log(CANARY_FAILED);
    expect(body).toContain('Result: SEALED\n');
    expect(body).toContain(`Sealed SHA: \`${SHA}\``);
    expect(body).toContain('Included PRs since previous seal: #1, #2');
    expect(body).toMatch(
      /\nCheck after the swap: FAILED at stage canary \(step canary ended failure\)/
    );
    expect(body).not.toContain('REFUSED');
    expect(findCutoverComment(entry(body), 777)?.sealedSha).toBe(SHA);
    expect(isDue(SHA, entry(body), Date.parse('2027-01-01T08:00:00Z'))).toBe(true);
  });

  it('names no seal once the host accepted a rollback', () => {
    const body = log({ ...CANARY_FAILED, ROLLBACK_HANDED: 'true' });
    expect(body).toMatch(/^Cycle: [^\n]+\nResult: ROLLBACK REQUESTED\n/);
    expect(body).not.toMatch(/^Sealed SHA:/m);
    expect(findCutoverComment(entry(body), 777)?.sealedSha).toBeNull();
  });

  it('keeps the plain seal and the real refusal as they were', () => {
    const sealed = log({ RELEASE_RESULT: 'sealed', SHIPPED: 'true', DEPLOY_RESULT: 'success' });
    expect(sealed).toContain('Result: SEALED\n');
    expect(sealed).not.toContain('Check after the swap');
    const refused = log({ RELEASE_RESULT: 'failed:observe', FAILED_STAGE: 'observe' });
    expect(refused).toContain('Result: REFUSED (the serving engine keeps running)');
    expect(refused).not.toMatch(/^Sealed SHA:/m);
  });

  it('reports a rollback as handed over only after the host took it', () => {
    expect(workflow.jobs.deploy.outputs.canary_rollback_handed).toContain(
      'steps.canary.outputs.rollback_handed'
    );
    expect(post.env.ROLLBACK_HANDED).toContain('needs.deploy.outputs.canary_rollback_handed');
    const script: string = canary.run;
    const handed = script.indexOf("echo 'rollback_handed=true'");
    expect(handed).toBeGreaterThan(script.lastIndexOf('\nREMOTE\n'));
    expect(script.split('rollback_handed=true')).toHaveLength(2);
  });
});
