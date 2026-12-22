/**
 * A GATEWAY RELEASE BRINGS ITS SIGNATURE VERIFIER (2026-12-22, issue #13928).
 *
 * The activation helper proves each release with /usr/bin/gh. Nothing in this
 * repository installed it; the old static origin had it by hand and the box
 * that replaced it did not, so the first release there stopped (run
 * 50989511507). Behaviour: scripts/ci/private-record-gateway-verifier.test.mjs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const jobs = parse(read('.github/workflows/publish-club-arena-transaction.yml')).jobs;
const install = jobs['install-record-gateway-verifier'];
const publish = jobs['publish-record-gateway'];
const names = install.steps.map((step: any) => step.name).filter(Boolean);
const QUALIFY = 'Qualify every verifier refusal and the atomic install';
const FETCH = 'Fetch the pinned official verifier';
const INSTALL = 'Install the pinned verifier unless the origin already has it';
const step = (name: string) => install.steps.find((entry: any) => entry.name === name);

describe('a gateway release brings its signature verifier', () => {
  it('activation cannot start until the verifier job has passed', () => {
    expect(publish.needs).toBe('install-record-gateway-verifier');
    // A status function in the condition would let it run after a failure.
    expect(publish.if).not.toMatch(/always\(|failure\(|cancelled\(/);
    expect(install.if).toBe(publish.if);
    expect(install['continue-on-error']).toBeUndefined();
  });

  it('qualifies, then proves the download, and only then opens SSH', () => {
    expect(names.indexOf(QUALIFY)).toBeGreaterThan(-1);
    expect(names.indexOf(FETCH)).toBeGreaterThan(names.indexOf(QUALIFY));
    expect(names.indexOf(INSTALL)).toBeGreaterThan(names.indexOf(FETCH));
    expect(step(FETCH).run).toContain('verifier-transport.mjs prepare');
    expect(step(FETCH).run).not.toContain('latest');
    for (const entry of install.steps)
      if (entry.name !== INSTALL) expect(JSON.stringify(entry)).not.toContain('secrets.');
  });

  it('uses the pinned host key and reports the host answer, never a guess', () => {
    const { run } = step(INSTALL);
    for (const option of ['BatchMode=yes', 'IdentitiesOnly=yes', 'StrictHostKeyChecking=yes'])
      expect(run).toContain(option);
    expect(run).toContain('verifier-transport.mjs verdict');
    expect(install.permissions).toEqual({ contents: 'read' });
  });

  it('the activation identity still cannot install anything', () => {
    const rules = read('infra/ca-origin/ca-private-record-gateway.sudoers')
      .split('\n')
      .filter((line) => line.trim() && !line.startsWith('#'));
    expect(rules).toEqual([
      'ca-record-publisher ALL=(root) NOPASSWD: /usr/local/libexec/ca-private-record-gateway-activate *',
    ]);
    expect(JSON.stringify(publish)).not.toContain('CA_ORIGIN_SSH_KEY');
  });

  it('the hosting qualification runs the verifier tests too', () => {
    expect(read('scripts/ci/test-private-record-hosting.sh')).toContain(
      'private-record-gateway-verifier.test.mjs'
    );
  });
});
