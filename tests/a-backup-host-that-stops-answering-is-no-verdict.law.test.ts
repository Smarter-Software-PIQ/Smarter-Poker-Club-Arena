/**
 * LAW: a Backup host that stops answering is no verdict on the build
 * (2026-12-18, run 50274149704).
 *
 * At 10:50:53Z the Backup host stopped answering in the middle of a soak; the
 * live engine went dark in the same second. The session ended with ssh's own
 * "Timeout, server ... not responding", no certificate was printed, and the
 * run published `failure` "Backup Engine refused: see run", which reads as a
 * refusal of a build that was never judged.
 *
 * The certify step keeps ssh's real exit status, asks
 * `backup-step-helpers.py host-lost` whether the session ended in ssh's own
 * transport loss with no certificate, and the verdict step publishes `error`
 * naming the host (never `failure`, never replacing a success).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const workflow = readFileSync(resolve(root, '.github/workflows/backup-engine.yml'), 'utf8');
const helper = readFileSync(resolve(root, 'scripts/release/backup-step-helpers.py'), 'utf8');

describe('a Backup host that stops answering is no verdict', () => {
  it('certify keeps ssh\'s own exit status instead of folding it into rc=1', () => {
    expect(workflow).toContain('ssh_rc=0; wait "$ssh_pid" || ssh_rc=$?');
    expect(workflow).not.toContain('if wait "$ssh_pid"; then rc=0; else rc=1; fi');
  });

  it('certify asks the helper and records host_lost', () => {
    expect(workflow).toContain('backup-step-helpers.py host-lost certificate.out "$ssh_rc"');
    expect(workflow).toContain('echo "host_lost=1" >> "$GITHUB_OUTPUT"');
    expect(workflow).toContain("HOST_LOST: '${{ steps.certify.outputs.host_lost }}'");
  });

  it('the verdict step publishes error naming the host, never a refusal', () => {
    const hostlost = workflow.indexOf('then state=hostlost');
    const failure = workflow.indexOf('then state=failure', hostlost);
    expect(hostlost).toBeGreaterThan(0);
    // hostlost is decided before the generic refusal branch can claim the run.
    expect(failure).toBeGreaterThan(hostlost);
    expect(workflow).toMatch(/\[ "\$state" = hostlost \] \|\|/);
    expect(workflow).toContain("the Backup host stopped answering mid-certification (host down, not this build)");
  });

  it('only ssh transport loss with no certificate counts', () => {
    expect(helper).toMatch(/if ssh_rc != 255:\s*\n\s*return False/);
    expect(helper).toContain('club-arena-standby-certificate/v1');
  });
});
