/**
 * THE RECEIPT NAMES THE HOST'S OWN REFUSAL (2026-12-11)
 *
 * Seven refused cutovers in thirty days (2026-11-12, 11-19 twice, 12-03,
 * 12-08, 12-10) all landed in ca_engine_deploy_attempts as "the durable
 * Hetzner release step failed at stage observe (exit 1)". Each had a
 * different host cause, readable only in the Actions log: 12-08 "the engine
 * did not present a restart certificate with enough proof time remaining",
 * 12-10 "foreign runtime ownership is unreadable" (a systemd re-exec by
 * unattended-upgrades during admission). The daily digest could only say
 * "1 engine deploy attempt did not ship". The release step's exit trap now
 * carries the transaction's first FATAL into failed_stage, so the receipt and
 * the digest name the cause. These tests EXECUTE the workflow's own shell.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const deploy = readFileSync(
  resolve(__dirname, '..', '.github/workflows/auto-deploy-hetzner.yml'),
  'utf8'
);

function stepScript(name: string): string {
  const start = deploy.indexOf(`      - name: ${name}\n`);
  expect(start, `missing step ${name}`).toBeGreaterThan(-1);
  const rest = deploy.slice(start + 1);
  const next = rest.search(/^ {6}- name: |^ {2}[A-Za-z0-9_-]+:\s*$/m);
  const step = next === -1 ? rest : rest.slice(0, next);
  const body = step.slice(step.indexOf('        run: |\n') + '        run: |\n'.length);
  return body
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');
}

function outputsOf(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
  }
  return out;
}

const RUN_KEY = '48546418984-1';

/** A budget refusal (the earliest exit) with a release log already on disk. */
function refuseWithLog(log: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-refusal-'));
  const output = join(dir, 'out');
  writeFileSync(output, '');
  if (log !== null) writeFileSync(join(dir, `engine-release-${RUN_KEY}.log`), log);
  const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
    encoding: 'utf8',
    timeout: 5000,
    env: {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: dir,
      RUN_KEY,
      RELEASE_JOB_DEADLINE_EPOCH: '1000',
      RELEASE_DISPATCH_DEADLINE_EPOCH: '900',
      POST_RELEASE_RESERVE_SECONDS: '600',
    },
  });
  return { status: result.status, outputs: outputsOf(output) };
}

const script = stepScript('Dispatch the staged SHA through the durable Hetzner intake');

const DEC_10_LOG = [
  'ENGINE_RELEASE_INTAKE=durable',
  'ENGINE_RELEASE_SHA=c7967faa4c4a1db4395276851dbf4a851aad01de',
  '[observe-engine-release] FATAL: release attempt failed permanently (status=1); sealed desired runtime a12559230a063cce82cf72905688626be613ad60 was recovered',
  '[engine-release-transaction] FATAL: foreign runtime ownership is unreadable',
  '[engine-release-recover] transient release interruption recovered; durable request retained',
  '',
].join('\n');

describe("a refused cutover's receipt names the host's own refusal", () => {
  it('carries the transaction FATAL, not the observer summary, into failed_stage', () => {
    const r = refuseWithLog(DEC_10_LOG);
    expect(r.status).not.toBe(0);
    expect(r.outputs.result).toBe('failed:budget');
    expect(r.outputs.failed_stage).toMatch(
      /^budget \(exit \d+\): host refused: foreign runtime ownership is unreadable$/
    );
  });

  it('takes only the first transaction FATAL, on one line, bounded to 200 characters', () => {
    const long = 'x'.repeat(500);
    const r = refuseWithLog(
      `[engine-release-transaction] FATAL: ${long}\r\n[engine-release-transaction] FATAL: second\n`
    );
    const refusal = r.outputs.failed_stage.split(': host refused: ')[1];
    expect(refusal).toBe('x'.repeat(200));
  });

  it('a window-migration door refusal still outranks it', () => {
    const r = refuseWithLog(
      '[engine-release-transaction] FATAL: WINDOW MIGRATION DOORS REFUSED: REFUSED - fn_x\n'
    );
    expect(r.outputs.failed_stage).toMatch(/: window migration doors refused: REFUSED - fn_x$/);
  });

  it('with no log, or no transaction FATAL, the receipt is exactly what it was', () => {
    expect(refuseWithLog(null).outputs.failed_stage).toMatch(/^budget \(exit \d+\)$/);
    expect(refuseWithLog('[observe-engine-release] FATAL: summary only\n').outputs.failed_stage).toMatch(
      /^budget \(exit \d+\)$/
    );
  });

  it('the receipt carries the stage text into ca_engine_deploy_attempts.reason within its 500 character bound', () => {
    expect(deploy).toContain("release_failure: ${{ steps.release.outputs.failed_stage || '' }}");
    const longest =
      'the durable Hetzner release step failed at stage observe (exit 1): host refused: ' +
      'x'.repeat(200) +
      '; read its owning state and current production identity before retrying';
    expect(longest.length).toBeLessThanOrEqual(500);
  });
});
