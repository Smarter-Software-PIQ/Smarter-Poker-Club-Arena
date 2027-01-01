/**
 * LAW - THE SCOPED PROOFS RUN AFTER EVERY CLIENT PUBLISH (2026-12-17)
 *
 * The scoped cashier and hero celebration proofs finish in minutes; the full
 * Post-Deploy E2E suite queues for hours. Until 2026-12-17 the scoped proofs
 * ran only when a person dispatched them. scoped-proofs-after-publish.yml now
 * sends each one ONE dispatch per completed client publish, for the exact SHA
 * both public endpoints serve, as the estate App, with no retry, and without
 * changing any receiver's admission or Prove step.
 */
import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error untyped CI module
import { decide, proofDispatches } from '../scripts/ci/scoped-proofs-after-publish.mjs';
// @ts-expect-error untyped CI module
import { admitDispatch } from '../scripts/verification-harness/cashier-ui-proof.mjs';

const WF = (f: string) => readFileSync(join(__dirname, '..', '.github', 'workflows', f), 'utf8');
const wf = parse(WF('scoped-proofs-after-publish.yml')) as any;
const SHA = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const origin = (over: Record<string, unknown> = {}) => ({
  name: 'client-publication / production / publish-to-origin',
  status: 'completed',
  conclusion: 'success',
  steps: [{ name: 'x' }],
  ...over,
});

describe('LAW: the scoped proofs run after every client publish', () => {
  it('listens only to the exact publisher on protected main', () => {
    expect(wf.on).toEqual({
      workflow_run: { workflows: ['Publish Club Arena'], types: ['completed'] },
    });
    const cond = String(wf.jobs.decide.if);
    expect(cond).toContain(
      "github.event.workflow_run.path == '.github/workflows/publish-club-arena.yml'"
    );
    expect(cond).toContain(
      'github.event.workflow_run.head_repository.full_name == github.repository'
    );
    expect(cond).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(JSON.stringify(wf.jobs.decide.steps)).toContain('selected-revision-is-on-main.sh');
  });

  it('dispatches only a publish that reached the origin and is serving at both endpoints', () => {
    expect(decide({ jobs: [origin()] }, SHA, [SHA, SHA])).toMatchObject({
      dispatch: true,
      sha: SHA,
    });
    // A newer publish already serves: its own run sends the proofs.
    expect(decide({ jobs: [origin()] }, SHA, [NEWER, NEWER]).dispatch).toBe(false);
    expect(decide({ jobs: [origin()] }, SHA, [SHA, NEWER]).dispatch).toBe(false);
    // Nothing published by this run.
    expect(
      decide({ jobs: [{ name: 'publish-needed', conclusion: 'success' }] }, SHA, [SHA, SHA])
        .dispatch
    ).toBe(false);
    expect(
      decide({ jobs: [origin({ conclusion: 'skipped', steps: [] })] }, SHA, [SHA, SHA]).dispatch
    ).toBe(false);
    expect(decide({ jobs: [origin({ conclusion: 'failure' })] }, SHA, [SHA, SHA]).dispatch).toBe(
      false
    );
    // Unreadable is never "nothing to do".
    expect(() => decide({}, SHA, [SHA, SHA])).toThrow();
    expect(() => decide({ jobs: [origin()] }, SHA, [SHA])).toThrow();
    expect(() => decide({ jobs: [origin(), origin()] }, SHA, [SHA, SHA])).toThrow();
  });

  it('sends exactly the four bodies the receivers admit, once each, as the estate App', () => {
    expect(proofDispatches(SHA)).toEqual([
      { event_type: 'run-hero-celebration-proof', client_payload: { client_sha: SHA } },
      { event_type: 'run-desktop-table-layout-proof', client_payload: { client_sha: SHA } },
      { event_type: 'verify-cashier-ui', client_payload: {} },
      { event_type: 'run-loss-card-certification', client_payload: { client_sha: SHA } },
    ]);
    // The cashier receiver admits that exact payload.
    expect(() =>
      admitDispatch(
        {
          GITHUB_EVENT_NAME: 'repository_dispatch',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REPOSITORY_ID: '1132369872',
          GITHUB_SHA: SHA,
          PROOF_RUN_ID: '123',
          GITHUB_REPOSITORY: 'o/r',
        },
        { action: 'verify-cashier-ui', client_payload: proofDispatches(SHA)[2].client_payload }
      )
    ).not.toThrow();
    const send = wf.jobs.send;
    expect(send.environment).toBe('github-app-main');
    expect(String(send.if)).toContain("needs.decide.outputs.dispatch == 'true'");
    const steps = JSON.stringify(send.steps);
    expect(steps).toContain('actions/create-github-app-token@');
    expect(steps).toContain('GH_TOKEN":"${{ steps.app-token.outputs.token }}');
    expect(steps).not.toContain('github.token');
    // One POST per body, no retry and no wait loop.
    const run = send.steps.at(-1).run as string;
    expect(run.match(/--method POST/g)).toHaveLength(1);
    expect(run).not.toMatch(/sleep|until |while |retry|attempt/i);
    // Neither job continues past a failed send.
    expect(steps).not.toContain('continue-on-error');
  });

  it('the receivers admit an App dispatch without any change to their Prove step', () => {
    const e2e = parse(WF('post-deploy-e2e.yml')) as any;
    for (const job of [
      'certification-cleanup-safety',
      'hero-celebration-proof',
      'desktop-table-layout-proof',
    ]) {
      const cond = String(e2e.jobs[job].if).replace(/\s+/g, ' ');
      // Refuses only the job token; any other dispatcher is admitted.
      expect(cond).toContain(
        "!((github.event_name == 'workflow_dispatch' || github.event_name == 'repository_dispatch') && (github.actor == 'github-actions[bot]' || github.triggering_actor == 'github-actions[bot]'))"
      );
      // The App is proved only when it cites an intent; this dispatch cites none.
      expect(String(e2e.jobs[job].steps[0].if)).toContain(
        "github.event.client_payload.intent_nonce != ''"
      );
    }
    expect(proofDispatches(SHA)[0].client_payload).not.toHaveProperty('intent_nonce');
    expect(proofDispatches(SHA)[1].client_payload).not.toHaveProperty('intent_nonce');
    const cashier = parse(WF('cashier-ui-proof.yml')) as any;
    expect(String(cashier.jobs.verify.if)).toContain(
      "(github.actor != 'github-actions[bot]' && github.triggering_actor != 'github-actions[bot]')"
    );
  });
});

it('the dispatch jobs load their real entrypoints using only checked out files', () => {
  for (const name of ['decide', 'send']) {
    const checkout = wf.jobs[name].steps.find((step: { uses?: string }) =>
      step.uses?.startsWith('actions/checkout@')
    );
    expect(checkout.with['persist-credentials']).toBe(false);
    expect(checkout.with['sparse-checkout-cone-mode']).toBe(false);
    const files = checkout.with['sparse-checkout'].trim().split('\n');
    const dir = mkdtempSync(join(tmpdir(), 'proof-source-'));
    try {
      for (const file of files) {
        expect(file).toMatch(/^\/scripts\/ci\/[a-z0-9-]+\.(mjs|sh)$/);
        copyFileSync(join(__dirname, '..', file), join(dir, file.split('/').pop()));
      }
      if (name === 'decide') {
        execFileSync('bash', ['-n', 'selected-revision-is-on-main.sh'], { cwd: dir });
        execFileSync(
          process.execPath,
          ['--input-type=module', '-e', "import './read-publisher-jobs.mjs'"],
          { cwd: dir }
        );
      }
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "import { proofDispatches } from './scoped-proofs-after-publish.mjs'; proofDispatches('a'.repeat(40))",
        ],
        { cwd: dir }
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

it('attributes a carried main tip to its one verified writer before sending proofs', () => {
  const steps = [
    'Publish through the host-owned immutable transaction',
    'Verify the origin serves this bundle',
  ].map((name) => ({ name, conclusion: 'success' }));
  const jobs = [origin({ run_id: 21, run_attempt: 1, head_sha: SHA, steps })];
  const source = { runId: '21', attempt: '1', writers: ['21', '21'] };
  for (const target of [SHA, NEWER]) {
    expect(decide({ jobs }, SHA, [target, target], source)).toMatchObject({
      dispatch: true,
      sha: target,
    });
    expect(
      decide({ jobs }, SHA, [target, target], { ...source, writers: ['20', '21'] }).dispatch
    ).toBe(false);
  }
  expect(() => decide({ jobs }, SHA, [SHA, NEWER], source)).toThrow();
  expect(() => decide({ jobs }, SHA, [NEWER, NEWER], { ...source, attempt: '2' })).toThrow();
  expect(() =>
    decide({ jobs }, SHA, [NEWER, NEWER], { ...source, writers: [null, '21'] })
  ).toThrow();
  steps[0].conclusion = 'skipped';
  expect(decide({ jobs }, SHA, [NEWER, NEWER], source).dispatch).toBe(false);
  const run = wf.jobs.decide.steps.find((step: { id?: string }) => step.id === 'decide').run;
  expect(run).toContain('selected-revision-is-on-main.sh "$target"');
  expect(run).toContain('.status == "ahead" and .merge_base_commit.sha == $base');
  expect(run.indexOf('/compare/')).toBeLessThan(run.indexOf('echo "dispatch='));
});
