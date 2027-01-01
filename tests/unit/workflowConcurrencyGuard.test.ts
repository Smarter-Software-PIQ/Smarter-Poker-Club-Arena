import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

// Runner relief (October 22, 2026). Superseded pure-check runs are cancelled,
// but nothing that mutates production may ever be cancelled mid-run, and the
// live merge helpers keep their triggers.
const dir = resolve(__dirname, '../../.github/workflows');
type Workflow = {
  on?: unknown;
  true?: unknown;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean | string } | string;
  jobs?: Record<string, { concurrency?: { 'cancel-in-progress'?: boolean | string } }>;
};

const triggers = (wf: Workflow): string[] => {
  const on = (wf.on ?? wf.true) as unknown;
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on as string[];
  return Object.keys((on as Record<string, unknown>) ?? {});
};
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));

// The same static workflows feed several assertions. Parse each file only once.
const workflows = new Map(
  files.map((file) => [file, parse(readFileSync(resolve(dir, file), 'utf8'))])
);
const load = (file: string): Workflow => workflows.get(file);

// Production mutators: publish origin upload, engine staging/deploy/cutover,
// migration apply/ledger, monitoring deploy, money recovery, post-deploy proof.
const NEVER_CANCEL = [
  'publish-club-arena.yml',
  'publish-club-arena-client.yml',
  'publish-club-arena-transaction.yml',
  'stage-engine-release.yml',
  'auto-deploy-hetzner.yml',
  'apply-merged-migration.yml',
  'applied-migrations-recorded.yml',
  'deploy-monitoring.yml',
  'money-trigger-recovery.yml',
  'post-deploy-e2e.yml',
  'engine-drill.yml',
  'engine-owner-restart.yml',
  'engine-rollback-drill.yml',
  'main-rewind-guard.yml',
];

describe('workflow concurrency guards runner capacity without risking production', () => {
  it('holds one global lock around the complete reusable production transaction', () => {
    const caller = parse(readFileSync(resolve(dir, 'publish-club-arena.yml'), 'utf8'));
    const client = parse(readFileSync(resolve(dir, 'publish-club-arena-client.yml'), 'utf8'));
    const child = parse(readFileSync(resolve(dir, 'publish-club-arena-transaction.yml'), 'utf8'));
    // Two preparation lanes, never the production lock (publishing-has-two-lanes.law).
    expect(caller.concurrency['cancel-in-progress']).toBe(false);
    expect(caller.concurrency.group).not.toContain('publish-club-arena-production');
    expect(child.concurrency).toBeUndefined();
    expect(child.on).toHaveProperty('workflow_call');
    expect(Object.keys(child.on)).toEqual(['workflow_call']);
    const production = caller.jobs.production;
    expect(production.uses).toBe('./.github/workflows/publish-club-arena-transaction.yml');
    expect(production.concurrency).toEqual({
      group: 'publish-club-arena-production',
      'cancel-in-progress': false,
      queue: 'max',
    });
    expect(
      Object.entries(caller.jobs)
        .filter(([, value]: any) => value.concurrency)
        .map(([key]) => key)
    ).toEqual(['client-publication', 'production']);
    expect(client.on).toEqual({ workflow_call: { inputs: client.on.workflow_call.inputs } });
    expect(client.jobs.production.concurrency).toEqual(production.concurrency);
    expect(caller.jobs['client-publication'].concurrency).toEqual({
      group:
        'publish-club-arena-client-${{ github.repository_id }}-${{ needs.publish-needed.outputs.target_sha }}',
      'cancel-in-progress': false,
    });
    expect(Object.keys(child.jobs).filter((key) => child.jobs[key].concurrency)).toEqual([
      'publish-to-origin',
    ]);
    expect(child.jobs['publish-to-origin'].concurrency.group).not.toBe(
      load('post-deploy-e2e.yml').concurrency.group
    );
    expect(Object.keys(child.jobs).sort()).toEqual(
      [
        'retain-runtime',
        'publish-to-app',
        'publish-to-origin',
        'undo-client',
        'publish-record-gateway',
        'bootstrap-record-gateway',
        'install-record-gateway-credentials',
        'inspect-record-gateway-host',
        'rebind-record-gateway-host',
        'install-record-gateway-verifier',
      ].sort()
    );
    expect(production.with).toEqual({
      target_sha: '${{ needs.publish-needed.outputs.target_sha }}',
      component: '${{ needs.publish-needed.outputs.component }}',
      publish: '${{ needs.publish-needed.outputs.publish }}',
      tests_proven: '${{ needs.publish-needed.outputs.tests_proven }}',
      client_result: 'skipped',
      build_result: 'skipped',
      gateway_build_result: '${{ needs.build-record-gateway.result }}',
    });
    for (const key of Object.keys(production.with))
      expect(child.on.workflow_call.inputs[key]).toEqual({ required: true, type: 'string' });
  });

  it('never cancels a production-mutating workflow in progress', () => {
    for (const file of NEVER_CANCEL) {
      const wf = load(file);
      const c = wf.concurrency;
      if (c && typeof c === 'object') expect(c['cancel-in-progress'], file).not.toBe(true);
      for (const [job, def] of Object.entries(wf.jobs ?? {}))
        expect(def?.concurrency?.['cancel-in-progress'], `${file}:${job}`).not.toBe(true);
    }
  });

  it('cancels superseded pure pull_request checks per PR ref', () => {
    for (const file of [
      'midway-cash-rake-policy.yml',
      'migration-pg17-proofs.yml',
      'physical-safari-package.yml',
      'explicit-table-access.yml',
    ]) {
      const c = load(file).concurrency;
      expect(c && typeof c === 'object', file).toBe(true);
      const conc = c as { group: string; 'cancel-in-progress': boolean | string };
      expect(conc.group, file).toContain('github.ref');
      expect(conc['cancel-in-progress'], file).toBeTruthy();
    }
  });

  it('only cancels a main push run when its group cannot collide with a different SHA range', () => {
    const c = load('explicit-table-access.yml').concurrency as Record<string, string>;
    expect(c.group).toContain('github.sha');
    expect(c['cancel-in-progress']).toContain("github.event_name == 'pull_request'");
  });

  it('every pull_request-only workflow declares concurrency', () => {
    const missing = files.filter((f) => {
      const wf = load(f);
      const t = triggers(wf);
      return (
        t.includes('pull_request') &&
        t.every((x) => ['pull_request', 'workflow_dispatch'].includes(x)) &&
        !wf.concurrency
      );
    });
    expect(missing).toEqual([]);
  });

  it('one migration dispatch never cancels another file', () => {
    // A shared group keeps ONE pending run and cancels it when a newer one
    // joins: on 2026-10-24 22:53Z that dropped 20261024213143 unapplied.
    const wf = load('apply-merged-migration.yml');
    const c = wf.concurrency as { group: string; 'cancel-in-progress': boolean };
    expect(c.group).toContain('inputs.migration || github.event.client_payload.migration');
    expect(c['cancel-in-progress']).toBe(false);
    const text = readFileSync(resolve(dir, 'apply-merged-migration.yml'), 'utf8');
    const queue = text.indexOf('THE QUEUE.');
    const send = text.indexOf('node scripts/ci/apply-recorded-migration.mjs');
    expect(queue).toBeGreaterThan(0);
    expect(send).toBeGreaterThan(queue);
    expect(text).toContain('select(.id < $GITHUB_RUN_ID and .status != \\"completed\\")');
    // A run GitHub left queued with no job is skipped by name, never silently;
    // an unreadable job count keeps the run ahead.
    expect(text).toContain('with no job; GitHub will never start it, so it is not ahead');
    expect(text).toContain('[ "$jobs" = 0 ]');
    expect(text).toMatch(/permissions:\n {2}contents: read\n {2}actions: read\n/);
  });

  it('keeps the live protected-merge helpers triggered (they merge PRs today)', () => {
    expect(triggers(load('agent-autopilot.yml'))).toContain('pull_request_target');
    expect(triggers(load('agent-branch-proposal.yml'))).toContain('push');
    expect(triggers(load('agent-open-pr.yml'))).toContain('workflow_run');
  });

  it('keeps bulk assets out of both checkout attempts while browser verification is queued', () => {
    const { jobs } = workflows.get('post-deploy-e2e.yml');
    for (const name of [
      'publication-gate',
      'post-deploy-verdict',
      'live-entry-verdict',
      'record-production-check-outcomes',
    ]) {
      const checkouts = jobs[name].steps.filter((step: { uses?: string }) =>
        step.uses?.startsWith('actions/checkout@')
      );
      expect(checkouts, name).toHaveLength(2);
      for (const { with: inputs } of checkouts) {
        // The sparse checkout law follows imports. npm also needs the local tarball.
        const paths = inputs['sparse-checkout']?.trim().split('\n');
        expect(inputs['sparse-checkout-cone-mode'], name).toBe(false);
        expect(paths, name).toEqual([
          '/scripts/ci/*.mjs',
          '/scripts/ci/*.sh',
          '/scripts/ci/lib/',
          '/package.json',
          ...(name === 'publication-gate'
            ? []
            : ['/package-lock.json', '/vendor/supabase-auth-js/']),
        ]);
        if (name !== 'record-production-check-outcomes') {
          expect(inputs['fetch-depth'], name).toBe(0);
          expect(inputs.filter, name).toBe('blob:none');
        } else {
          expect(inputs['persist-credentials']).toBe(false);
        }
      }
    }
  });

  it('separates the browser queue from the non-evicting production writer queue', () => {
    // https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency
    // Each queue keeps its own waiters without displacing active work.
    const writerLock = {
      group: 'club-arena-origin-writer',
      queue: 'max',
      'cancel-in-progress': false,
    };
    expect(load('post-deploy-e2e.yml').concurrency).toEqual({
      ...writerLock,
      group:
        "${{ github.event_name == 'repository_dispatch' && (github.event.action == 'run-hero-celebration-proof' || github.event.action == 'run-desktop-table-layout-proof') && 'club-arena-scoped-checks' || 'club-arena-browser-checks' }}",
    });
    expect(
      load('publish-club-arena-transaction.yml').jobs?.['publish-to-origin'].concurrency
    ).toEqual(writerLock);
    const offenders: string[] = [];
    // A waiting origin writer is never replaced: the publication, and since 2026-12-30 the undo that
    // waits for the lock both callers hold (a-bad-client-is-undone-while-others-publish.law).
    const writers = [
      'publish-club-arena-transaction.yml:publish-to-origin',
      'publish-club-arena.yml:production',
      'publish-club-arena-client.yml:production',
    ];
    // In a burst a heavy shard waits its turn, and a dropped one would be a test that never ran
    // (a-burst-leaves-machines-for-publishing.law).
    const heavyShards = [
      'unit_shards',
      'accounting_postgres',
      'server_shards',
      'server_repository_readers',
      'css-beats-e2e',
      'css-beats-components',
      'diamond-playfield-e2e',
    ].map((job) => `ci.yml:${job}`);
    for (const file of files) {
      const wf = load(file);
      if (wf.concurrency && typeof wf.concurrency === 'object' && 'queue' in wf.concurrency) {
        if (file !== 'post-deploy-e2e.yml') offenders.push(`${file}:concurrency.queue`);
      }
      for (const [job, def] of Object.entries(wf.jobs ?? {})) {
        if (def?.concurrency && typeof def.concurrency === 'object' && 'queue' in def.concurrency) {
          if (![...writers, ...heavyShards].includes(`${file}:${job}`))
            offenders.push(`${file}:jobs.${job}.concurrency.queue`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

it('checks the full main history without materializing the application for rewind detection', () => {
  const wf = parse(readFileSync(resolve(dir, 'main-rewind-guard.yml'), 'utf8'));
  const steps = wf.jobs['detect-rewind'].steps;
  expect(steps[0].with).toMatchObject({
    'fetch-depth': 0,
    filter: 'blob:none',
    'sparse-checkout': '/AGENTS.md',
    'sparse-checkout-cone-mode': false,
  });
  expect(steps.find((step: { id?: string }) => step.id === 'check').run).toContain(
    'git merge-base --is-ancestor "$BEFORE" "$AFTER"'
  );
});
