/**
 * LAW (2026-12-24): a client published while the cashier proof runs is not a
 * cashier failure, and a real failure is never retried away.
 *
 * WHY IT BROKE. The proof pins the live client, runs its cases for over a
 * minute, pins again and refuses if the two differ. Clients publish many times
 * a day, so three of its last six failures were a publish landing in between:
 * every case had passed. A red that means nothing hides the red that does; the
 * other two that day were a real Terms Of Service incident.
 *
 * This runs the workflow's own shell step against a fake `node` and `npx`.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped verification module
import { sameClient } from '../scripts/verification-harness/cashier-ui-proof.mjs';

const steps = parse(
  readFileSync(join(__dirname, '../.github/workflows/cashier-ui-proof.yml'), 'utf8')
).jobs.verify.steps as { id?: string; name?: string; run?: string; env?: Record<string, string> }[];
const browser = steps.find((s) => s.id === 'browser')!;

/** `clients` is what each pin sees, starting after the first step's own pin; `cases` each browser exit code. */
function runStep(first: string, clients: string[], cases: number[]) {
  const dir = mkdtempSync(join(tmpdir(), 'cashier-loop-'));
  try {
    const proof = join(dir, 'e2e-report/cashier-ui-proof');
    mkdirSync(proof, { recursive: true });
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(proof, 'before.json'), first);
    writeFileSync(join(dir, 'clients'), clients.join('\n') + '\n');
    writeFileSync(join(dir, 'cases'), cases.join('\n') + '\n');
    const take = (file: string) => `$(head -1 ${file}); sed -i.bak 1d ${file}`;
    const put = (name: string, body: string) => {
      writeFileSync(join(dir, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(dir, 'bin', name), 0o755);
    };
    put(
      'node',
      `case "$2" in
      pin) [ -n "\${GITHUB_TOKEN:-}" ] || exit 9; v=${take('clients')}; printf '%s' "$v" > "$3" ;;
      same-client) [ "$(cat "$3")" = "$(cat "$4")" ] ;;
      *) exit 9 ;;
    esac`
    );
    put(
      'npx',
      `[ -z "\${PIN_TOKEN:-}\${GITHUB_TOKEN:-}" ] || exit 9; echo ran >> runs; c=${take('cases')}; exit "$c"`
    );
    const env = {
      ...process.env,
      PIN_TOKEN: 'fixture',
      PATH: `${dir}/bin:${process.env.PATH}`,
    } as Record<string, string>;
    delete env.GITHUB_TOKEN;
    const { status, stdout } = spawnSync('bash', ['-e', '-c', browser.run!], {
      cwd: dir,
      encoding: 'utf8',
      env,
    });
    const runs = readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n').length;
    return {
      status,
      stdout,
      runs,
      before: readFileSync(join(proof, 'before.json'), 'utf8'),
      after: readFileSync(join(proof, 'after.json'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('LAW - a new client during the cashier proof means run it again', () => {
  it('passes once when nothing was published', () => {
    expect(runStep('A', ['A'], [0])).toMatchObject({ status: 0, runs: 1, before: 'A', after: 'A' });
  });

  it('runs the cases again on the new client, and certifies only that one', () => {
    const r = runStep('A', ['B', 'B', 'B'], [0, 0]);
    expect(r).toMatchObject({ status: 0, runs: 2, before: 'B', after: 'B' });
  });

  it('never retries a case that failed on an unchanged client', () => {
    const r = runStep('A', ['A'], [1, 0]);
    expect(r.runs).toBe(1);
    expect(r.status).not.toBe(0);
  });

  it('reports the failure of the last client, not of the one that was replaced', () => {
    expect(runStep('A', ['B', 'B', 'B'], [1, 0])).toMatchObject({ status: 0, runs: 2 });
    expect(runStep('A', ['B', 'B', 'B'], [0, 1]).status).not.toBe(0);
  });

  it('gives no verdict when every attempt was interrupted', () => {
    const r = runStep('A', ['B', 'B', 'C', 'C', 'D'], [0, 0, 0]);
    expect(r.runs).toBe(3);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('no verdict');
  });

  it('still certifies the pins this step wrote, and refuses a pin it cannot read', () => {
    const certify = steps.find((s) => s.run?.includes('cashier-ui-proof.mjs assert'))!;
    expect(steps.indexOf(certify)).toBeGreaterThan(steps.indexOf(browser));
    const pin = { clientSha: 'a'.repeat(40), publisherRunId: '1' };
    expect(sameClient(pin, { ...pin })).toBe(true);
    expect(sameClient(pin, { ...pin, clientSha: 'b'.repeat(40) })).toBe(false);
    expect(sameClient(pin, { ...pin, publisherRunId: '2' })).toBe(false);
    expect(() => sameClient(pin, {})).toThrow('incomplete');
  });
});
