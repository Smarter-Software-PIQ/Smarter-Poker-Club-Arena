import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { describe, it, expect } from 'vitest';
import { conservativeClientInput } from '../../scripts/ci/client-runtime-inputs.mjs';
import { publisherJobKey } from '../../scripts/ci/publisher-job-identity.mjs';
import { unpinUses } from '../support/pinnedActions';

// 2026-12-11: every uses: is pinned to a commit SHA (check-actions-pinned.mjs).
// The golden hashes were reviewed against tags, so each pin reads back as its tag.
const caller = unpinUses(parse(readFileSync('.github/workflows/publish-club-arena.yml', 'utf8')));
const client = unpinUses(
  parse(readFileSync('.github/workflows/publish-club-arena-client.yml', 'utf8'))
);
const transaction = unpinUses(
  parse(readFileSync('.github/workflows/publish-club-arena-transaction.yml', 'utf8'))
);
const golden = JSON.parse(
  readFileSync('tests/operations/publication-transaction-source.json', 'utf8')
);
const moved = [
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
];
const replacements: Record<string, string> = {
  'inputs.selection_base': 'needs.publish-needed.outputs.selection_base',
  'inputs.target_sha': 'needs.publish-needed.outputs.target_sha',
  'inputs.component': 'needs.publish-needed.outputs.component',
  'inputs.publish': 'needs.publish-needed.outputs.publish',
  'inputs.tests_proven': 'needs.publish-needed.outputs.tests_proven',
  'inputs.client_result': 'needs.client-tests.result',
  'inputs.build_result': 'needs.build-and-store.result',
  'inputs.gateway_build_result': 'needs.build-record-gateway.result',
};
// Snapshot from protected7447: only flow-control contexts are rebound.
const normalizeSteps = (body: unknown) => {
  let source = JSON.stringify(body);
  for (const [from, to] of Object.entries(replacements)) source = source.replaceAll(from, to);
  return source;
};
const gate = (overrides: Record<string, string> = {}) => {
  const values = {
    component: 'client',
    publish: 'true',
    tests_proven: 'false',
    client: 'success',
    build: 'success',
    gateway: 'skipped',
    admission: 'success',
    floor: 'success',
    published: 'false',
    superseded: 'false',
    ...overrides,
  };
  const expr = (
    values.component === 'client' ? client.jobs.production.if : caller.jobs.production.if
  )
    .replaceAll('needs.admit.outputs.published', JSON.stringify(values.published))
    .replaceAll('needs.admit.outputs.superseded', JSON.stringify(values.superseded))
    .replaceAll('needs.build-and-store.outputs.superseded', JSON.stringify(values.superseded))
    .replaceAll('needs.admit.result', JSON.stringify(values.admission))
    .replaceAll('inputs.component', JSON.stringify(values.component))
    .replaceAll('inputs.publish', JSON.stringify(values.publish))
    .replaceAll('inputs.tests_proven', JSON.stringify(values.tests_proven))
    .replaceAll('needs.publish-needed.outputs.component', JSON.stringify(values.component))
    .replaceAll('needs.publish-needed.outputs.publish', JSON.stringify(values.publish))
    .replaceAll('needs.publish-needed.outputs.tests_proven', JSON.stringify(values.tests_proven))
    .replaceAll('needs.publish-needed.result', JSON.stringify(values.admission))
    .replaceAll('needs.publication-floor.result', JSON.stringify(values.floor))
    .replaceAll('needs.client-tests.result', JSON.stringify(values.client))
    .replaceAll('needs.build-and-store.result', JSON.stringify(values.build))
    .replaceAll('needs.build-record-gateway.result', JSON.stringify(values.gateway))
    // A person's push or dispatch; the job-token refusal is pinned in its own law.
    .replaceAll('github.triggering_actor', JSON.stringify('Smarter-Poker'))
    .replaceAll('github.actor', JSON.stringify('Smarter-Poker'))
    .replaceAll('github.run_attempt', JSON.stringify('1'))
    .replaceAll('github.event_name', JSON.stringify('push'));
  return Function('always', `return (${expr})`)(() => true);
};

describe('one publication transaction follows parallel preparation', () => {
  it('has one event entry point and one continuous unchanged production lock', () => {
    expect(Object.keys(transaction.on)).toEqual(['workflow_call']);
    expect(transaction.concurrency).toBeUndefined();
    // Preparation has two lanes of its own (publishing-has-two-lanes.law).
    expect(caller.concurrency.group).not.toContain('publish-club-arena-production');
    expect(caller.jobs.production.concurrency).toEqual({
      group: 'publish-club-arena-production',
      'cancel-in-progress': false,
      queue: 'max',
    });
    expect(caller.jobs.production.uses).toBe(
      './.github/workflows/publish-club-arena-transaction.yml'
    );
    expect(Object.keys(transaction.jobs).sort()).toEqual(moved.sort());
    const verification = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8'));
    for (const name of ['hero-celebration-proof', 'desktop-table-layout-proof']) {
      const job = verification.jobs[name];
      expect(job.needs).toBe('certification-cleanup-safety');
      expect(job.if).toContain("needs.certification-cleanup-safety.result == 'success'");
      expect(job.if).toContain(
        `github.event_name == 'repository_dispatch' && github.event.action == 'run-${name}'`
      );
      expect(verification.jobs['publication-gate'].if).toContain(
        `github.event.action != 'run-${name}'`
      );
      expect(job.concurrency).toEqual({ group: `${name}-production`, 'cancel-in-progress': false });
    }
    expect(verification.concurrency).toEqual({
      group: expect.stringContaining("|| 'club-arena-public-client-window' }}"),
      'cancel-in-progress': false,
      queue: 'max',
    });
    for (const [key, job] of Object.entries(transaction.jobs) as [string, any][]) {
      if (key === 'publish-to-origin')
        expect(job.concurrency).toEqual({
          ...verification.concurrency,
          group: 'club-arena-origin-writer',
        });
      else expect(job.concurrency).toBeUndefined();
    }
    for (const job of Object.values(verification.jobs) as any[]) {
      expect(job.concurrency?.group).not.toBe(verification.concurrency.group);
    }
  });
  it('keeps qualification outside the lock and binds all exact preparation results', () => {
    expect(client.jobs.production.needs).toEqual([
      'admit',
      'client-tests',
      'build-and-store',
      'publication-floor',
    ]);
    expect(client.jobs.production.with).toEqual({
      target_sha: '${{ inputs.target_sha }}',
      component: '${{ inputs.component }}',
      publish: '${{ inputs.publish }}',
      tests_proven: '${{ inputs.tests_proven }}',
      client_result: '${{ needs.client-tests.result }}',
      build_result: '${{ needs.build-and-store.result }}',
      gateway_build_result: 'skipped',
    });
    expect(client.jobs.production.concurrency).toEqual(caller.jobs.production.concurrency);
    expect(caller.jobs.production.needs).toEqual(['publish-needed', 'build-record-gateway']);
    expect(caller.jobs['client-publication'].concurrency).toEqual({
      group:
        'publish-club-arena-client-${{ github.repository_id }}-${{ needs.publish-needed.outputs.target_sha }}',
      'cancel-in-progress': false,
    });
    for (const key of [
      'publish-needed',
      'client-tests',
      'build-and-store',
      'build-record-gateway',
    ]) {
      const job = caller.jobs[key] ?? client.jobs[key];
      expect(job).toBeDefined();
      expect(job.concurrency).toBeUndefined();
    }
    expect(transaction.jobs['publish-to-app'].needs).toBe('publish-to-origin');
  });
  for (const key of Object.keys(golden))
    it(`preserves every existing step, secret scope and command for ${key}`, () => {
      const job = caller.jobs[key] ?? client.jobs[key] ?? transaction.jobs[key];
      expect(job).toBeDefined();
      const body = { ...job };
      // Pin the extra proof output to the positive branch and keep the original
      // transaction fingerprint for every other byte, including the tree comparison.
      if (key === 'publish-needed') {
        const { proven_head, ...outputs } = body.outputs;
        expect(proven_head).toBe('${{ steps.proven.outputs.proven_head }}');
        body.outputs = outputs;
        const proof = body.steps.find((step: any) => step.id === 'proven');
        const line = '  echo "proven_head=$HEAD" >> "$GITHUB_OUTPUT"\n';
        expect(proof.run).toContain('  echo "tests_proven=true" >> "$GITHUB_OUTPUT"\n' + line);
        body.steps = body.steps.map((step: any) =>
          step === proof ? { ...step, run: step.run.replace(line, '') } : step
        );
      }
      // The exact cross-workflow lock is asserted above. Keep the reviewed
      // fingerprint for every existing field and step of the origin job.
      if (key === 'publish-to-origin') delete body.concurrency;
      // 2026-12-25: every checkout has a limit of its own, and the ones on the way to players get
      // one fresh try. Exercised by tests/a-hung-checkout-never-holds-publishing.law.test.ts;
      // taken out here so every other byte still answers to its reviewed fingerprint.
      const checkouts = (body.steps ?? []).filter((step: any) =>
        /^actions\/checkout@/.test(step.uses ?? '')
      );
      for (const step of checkouts) expect(step['timeout-minutes']).toBeLessThanOrEqual(5);
      const again = 'Check out once more when the first try did not finish';
      body.steps = (body.steps ?? [])
        .filter((step: any) => step.name !== again)
        .map((step: any) => {
          if (!checkouts.includes(step)) return step;
          const { 'timeout-minutes': _limit, ...plain } = step;
          if (checkouts.length === 1) return plain;
          const { id, 'continue-on-error': forgiven, ...first } = plain;
          expect([id, forgiven]).toEqual(['source', true]);
          return first;
        });
      // 2026-12-30: the undo checks out the four things it reads. Every other byte is as reviewed.
      if (key === 'undo-client') {
        const {
          'sparse-checkout': only,
          'sparse-checkout-cone-mode': cone,
          ...inputs
        } = body.steps[0].with;
        expect(cone).toBe(false);
        expect(only.trim().split('\n')).toEqual([
          '/.github/scripts/client-undo-origin.sh',
          '/scripts/ci/',
          '/server/package.json',
          '/server/package-lock.json',
        ]);
        body.steps[0] = { ...body.steps[0], with: inputs };
      }
      if (key === 'client-tests' || key === 'build-and-store') {
        const prior = key === 'client-tests' ? 20 : 30;
        expect(body['timeout-minutes']).toBe(prior * 2);
        body['timeout-minutes'] = prior;
      }
      delete body.if;
      delete body.needs;
      // Moved 2026-11-11 (secrets leave repository scope ahead of the merge
      // queue): every secret-reading publication job reads them from the
      // main-only ci-main environment. Normalize back to the reviewed snapshot.
      if (JSON.stringify(job).includes('secrets.')) {
        expect(body.environment).toBe('ci-main');
        delete body.environment;
      } else expect(body.environment).toBeUndefined();
      // These independent gateway jobs retain their original snapshots too.
      if (
        [
          'build-record-gateway',
          'publish-record-gateway',
          'bootstrap-record-gateway',
          'install-record-gateway-credentials',
          'inspect-record-gateway-host',
          'rebind-record-gateway-host',
          'install-record-gateway-verifier',
        ].includes(key)
      ) {
        expect(body['runs-on']).toBe('ubuntu-latest');
        const label = key === 'build-record-gateway' ? 'ca-linux-8core' : 'ca-linux-4core';
        body['runs-on'] =
          "${{ github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872' && '" +
          label +
          "' || 'ubuntu-latest' }}";
      }
      // Assert only the standard hosted client routes and hardware-bounded client worker cap, then
      // retain the complete original command/permission/secret snapshot.
      if (
        [
          'publish-needed',
          'client-tests',
          'build-and-store',
          'retain-runtime',
          'publish-to-app',
          'publish-to-origin',
        ].includes(key)
      ) {
        expect(body['runs-on']).toBe('ubuntu-latest');
        const label = key === 'publish-needed' ? 'ca-linux-4core' : 'ca-linux-8core';
        body['runs-on'] =
          "${{ github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872' && '" +
          label +
          "' || 'ubuntu-latest' }}";
        if (key === 'client-tests') {
          expect(body.strategy).toEqual({
            'fail-fast': true,
            matrix: { shard: Array.from({ length: 16 }, (_, index) => index + 1) },
          });
          body.strategy = { 'fail-fast': true, matrix: { shard: [1, 2, 3, 4] } };
          const suite = body.steps.filter((step: any) =>
            step.name?.startsWith('Client tests must pass')
          );
          expect(suite).toHaveLength(1);
          expect(suite[0].name).toBe(
            'Client tests must pass before the bundle ships (shard ${{ matrix.shard }}/16)'
          );
          expect(suite[0].run).toBe(
            'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/16'
          );
          body.steps = body.steps.map((step: any) =>
            step === suite[0]
              ? {
                  ...step,
                  name: 'Client tests must pass before the bundle ships (shard ${{ matrix.shard }}/4)',
                  run: 'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/4',
                }
              : step
          );
          expect(body.env.VITEST_MAX_THREADS).toBe(8);
          body.env = {
            ...body.env,
            VITEST_MAX_THREADS:
              "${{ github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872' && '4' || '2' }}",
          };
        }
      }

      // The qualified gateway URL is the only intentionally changed build input.
      // Assert its exact value, then compare every other byte with the retained baseline.
      if (key === 'build-and-store' || key === 'publish-to-app') {
        const builds = body.steps.filter((step: any) =>
          Object.hasOwn(step.env ?? {}, 'VITE_PRIVATE_RECORD_FALLBACK_URL')
        );
        expect(builds).toHaveLength(1);
        expect(builds[0].env.VITE_PRIVATE_RECORD_FALLBACK_URL).toBe(
          'https://ca-static.smarter.poker/private-record'
        );
        body.steps = body.steps.map((step: any) =>
          step === builds[0]
            ? { ...step, env: { ...step.env, VITE_PRIVATE_RECORD_FALLBACK_URL: '' } }
            : step
        );
      }

      // 2026-12-22 (issue #13928): one more admitted component, and the inspector
      // compares the installed helpers with this checkout. Assert exactly those
      // additions, then compare every other byte with the reviewed snapshot. The
      // new job itself is pinned by
      // tests/a-replaced-origin-is-rebound-by-review.law.test.ts and its own golden.
      const withoutReviewedAddition = (stepName: string, additions: Array<[string, string]>) => {
        const steps = body.steps.filter((step: any) => step.name === stepName);
        expect(steps).toHaveLength(1);
        let run: string = steps[0].run;
        for (const [added, reviewed] of additions) {
          expect(run.split(added)).toHaveLength(2);
          run = run.replace(added, () => reviewed);
        }
        body.steps = body.steps.map((step: any) => (step === steps[0] ? { ...step, run } : step));
      };
      // 2026-12-25: client-undo, pinned by
      // tests/players-can-be-put-back-on-the-last-good-client.law.test.ts.
      if (key === 'publish-needed')
        withoutReviewedAddition('Resolve the tip of main', [
          ['|private-record-rebind)', ')'],
          ['in client|client-undo|', 'in client|'],
        ]);
      if (key === 'inspect-record-gateway-host')
        withoutReviewedAddition('Read fixed gateway host metadata without changing host state', [
          [
            "import {reviewedHelperHashes} from './scripts/ci/private-record-gateway-rebind-transport.mjs';\n",
            '',
          ],
          [
            "runInspectionCli(process.argv.slice(2),undefined,'+JSON.stringify(reviewedHelperHashes(process.cwd()))+');",
            'runInspectionCli(process.argv.slice(2));',
          ],
          [
            "if(result.hostIdentity?.qualified!==true) console.log('::warning::Gateway publication is refused on this host: '+(result.hostIdentity?.failed??['unknown']).join(', '));\n",
            '',
          ],
          [
            "if(result.helpers?.current!==true) console.log('::warning::Installed gateway helpers are not this checkout: '+(result.helpers?.files??[]).filter(f=>!f.current).map(f=>f.name).join(', '));\n",
            '',
          ],
        ]);

      if (key === 'publish-needed') {
        // 2026-12-11 (Wave N) + 2026-12-12 (Wave Q): paginate and server-side filter
        // PR head check-runs via `gh api --paginate --slurp ... | jq -r '...'` (never
        // combining --slurp with --jq, which gh 2.86+ refuses) and surface stderr
        // warnings instead of swallowing CLI failures with `2>/dev/null`.
        const proven = body.steps.filter((step: any) => step.id === 'proven');
        expect(proven).toHaveLength(1);
        const paginatedLookup =
          'CHECK_RUNS_ERR=$(mktemp)\n' +
          'OK=(\n' +
          '  timeout 30s gh api --paginate --slurp \\\n' +
          '    "repos/${{ github.repository }}/commits/$HEAD/check-runs?check_name=Client%20Unit%20Tests%20%28vitest%29&status=completed&per_page=100" 2>"$CHECK_RUNS_ERR" \\\n' +
          '    | jq -r \'[.[].check_runs[] | select(.name=="Client Unit Tests (vitest)" and .conclusion=="success")] | length\'\n' +
          ') || OK=0\n' +
          'if [ -s "$CHECK_RUNS_ERR" ]; then\n' +
          '  echo "::warning::check-runs lookup failed: $(tr \'\\n\' \' \' < "$CHECK_RUNS_ERR")"\n' +
          'fi\n' +
          'rm -f "$CHECK_RUNS_ERR"';
        const exactPaginatedLookup = paginatedLookup.replace('OK=(', 'OK=$(');
        const baselineLookup =
          'OK=$(timeout 30s gh api "repos/${{ github.repository }}/commits/$HEAD/check-runs?per_page=100" \\\n' +
          '       --jq \'[.check_runs[] | select(.name=="Client Unit Tests (vitest)" and .conclusion=="success")] | length\' 2>/dev/null || echo 0)';
        expect(proven[0].run).toContain(exactPaginatedLookup);
        // 2026-12-28: a green verdict can be a narrowed run, so a full run's eighth shard is asked for too
        // (tests/a-change-runs-the-tests-it-can-break.law.test.ts).
        const everyClientTest = /\n# Green can also mean[^]*?\n\) \|\| EVERY=0/;
        expect(proven[0].run).toMatch(everyClientTest);
        body.steps = body.steps.map((step: any) =>
          step === proven[0]
            ? {
                ...step,
                run: step.run
                  .replace(exactPaginatedLookup, baselineLookup)
                  .replace(everyClientTest, '')
                  .replace(' && [ "${EVERY:-0}" -ge 1 ]', '')
                  .replace('no green run of every client test', 'no green Client Unit Tests'),
              }
            : step
        );
      }

      if (key === 'retain-runtime') {
        // Added 2026-11-24 (publisher run 45334000482, incident 838c2142): when another
        // publisher moves the origin while this run waits for the production lock,
        // finalize re-admits against what the origin now serves. Re-admission reads
        // the publisher run and its sealed artifact exactly as admission does, so the
        // job may read actions and the verification step carries the job token.
        // Independently exercised by tests/operations/client-runtime-retention.test.mjs.
        expect(body.permissions).toEqual({ contents: 'read', actions: 'read' });
        body.permissions = { contents: 'read' };
        const verified = body.steps.filter((step: any) => step.id === 'retained_verified');
        expect(verified).toHaveLength(1);
        expect(verified[0].env).toEqual({ GH_TOKEN: '${{ github.token }}' });
        body.steps = body.steps.map((step: any) => {
          if (step !== verified[0]) return step;
          const { env: _env, ...rest } = step;
          return rest;
        });
        // Added 2026-12-25 (publisher run 51899837026): a retention overtaken by a newer
        // publication that contains it ends with one named step and keeps no evidence.
        // Independently exercised by
        // tests/operations/an-overtaken-publish-is-not-a-failure.test.mjs.
        const standDown = body.steps.filter(
          (step: any) => step.if === "steps.retained_verified.outputs.superseded == 'true'"
        );
        expect(standDown).toHaveLength(1);
        expect(standDown[0].run).toMatch(/^echo '[^']*' >> "\$GITHUB_STEP_SUMMARY"$/);
        body.steps = body.steps.filter((step: any) => step !== standDown[0]);
        const retainedOnly = "steps.retained_verified.outputs.superseded != 'true'";
        expect(
          body.steps.filter((step: any) => step.if === retainedOnly).map((step: any) => step.name)
        ).toEqual([
          'Record qualified retained runtime',
          'Preserve original retained runtime verdict evidence',
          'Upload immutable original retained verdict',
        ]);
        body.steps = body.steps.map((step: any) => {
          if (step.if !== retainedOnly) return step;
          const { if: _if, ...rest } = step;
          return rest;
        });
      }

      if (key === 'publish-needed' || key === 'client-tests' || key === 'build-and-store') {
        // Added 2026-12-25: the packs an earlier publication kept go in place
        // before the unchanged checkout. Independently exercised by
        // tests/a-publish-checkout-starts-from-kept-packs.law.test.ts.
        // publish-needed resolves the tip of main first.
        const at = key === 'publish-needed' ? 1 : 0;
        expect(body.steps.slice(at, at + 2).map((step: any) => step.name)).toEqual([
          'Restore the packs an earlier publication kept',
          'Start the checkout from them',
        ]);
        // The retry-only integrity step runs before any consumer. Its command is
        // exercised on a damaged checkout by the kept-packs law.
        expect(body.steps[at + 3].name).toBe('Verify the complete tree after a checkout retry');
        body.steps.splice(at + 3, 1);
        body.steps.splice(at, 2);
      }

      if (key === 'build-and-store') {
        // Added 2026-12-24: the last look for a newer proven publication, before
        // the production lock. Independently exercised by
        // tests/a-waiting-publication-ends-early-only-for-a-proven-newer-one.law.test.ts.
        expect(body.permissions).toEqual({ contents: 'read', actions: 'read' });
        body.permissions = { contents: 'read' };
        expect(body.outputs).toEqual({ superseded: '${{ steps.newer.outputs.superseded }}' });
        delete body.outputs;
        const looks = [
          'Is a newer proven publication already carrying this commit',
          'End early because a newer proven publication carries this commit',
        ];
        expect(body.steps.slice(-2).map((step: any) => step.name)).toEqual(looks);
        body.steps = body.steps.slice(0, -2);
      }

      if (key === 'publish-to-origin') {
        // 2026-12-25: this job checks out only what it reads and the origin is sent only
        // what changed. Both are exercised for real by
        // tests/a-publish-sends-only-what-changed.law.test.ts; every other byte keeps its pin.
        const [checkout] = body.steps;
        expect(checkout.with['sparse-checkout-cone-mode']).toBe(false);
        delete checkout.with['sparse-checkout-cone-mode'];
        delete checkout.with['sparse-checkout'];
        const send = body.steps.find((step: any) => step.id === 'immutable_publish');
        const [before, after] = send.run.split(
          /#\n# WHAT DID NOT CHANGE IS NOT SENT AGAIN[\s\S]*?its ETag\.\n/
        );
        expect(after.startsWith('timeout 240s rsync -rlpz --checksum --delete --fsync ')).toBe(
          true
        );
        send.run = before + after.replace('rsync -rlpz --checksum', 'rsync -az');
        // Independently exercised by mttPayoutPublication.test.ts; the original
        // transaction snapshot must remain identical after this narrow addition.
        const additions = [
          'Use the production Node major for payout admission',
          'Install locked payout publication driver',
          'Verify installed MTT payout policy before origin publication',
          // 2026-12-24: independently exercised by
          // tests/a-client-never-ships-terms-production-refuses.law.test.ts.
          "Verify the live database accepts this client's terms before origin publication",
          // 2026-12-24: independently exercised by
          // tests/a-broken-entry-check-pages-and-holds-publishing.law.test.ts.
          'Hold unrelated work while a live entry check is failing',
          // 2026-12-10: the origin's web server config is published too.
          // Independently exercised by
          // tests/the-static-origin-sends-its-security-headers.law.test.ts.
          'Install the reviewed origin web server config',
          'Verify the origin sends its security headers',
          'Hold this publication to the origin config it installed',
        ];
        expect(body.steps.filter((step: any) => additions.includes(step.name))).toHaveLength(8);
        body.steps = body.steps.filter((step: any) => !additions.includes(step.name));
      }

      // 2026-12-02: Node 24-native official Actions upgrade (checkout@v5, setup-node@v6,
      // upload-artifact@v6, download-artifact@v7, cache@v5) preserves every step, secret
      // scope and command. Assert no deprecated @v4 remains and normalize back to the
      // baseline action tags before comparing against the immutable golden SHA256.
      const upgradedActions: Array<[string, string]> = [
        ['actions/checkout@v5', 'actions/checkout@v4'],
        ['actions/setup-node@v6', 'actions/setup-node@v4'],
        ['actions/upload-artifact@v6', 'actions/upload-artifact@v4'],
        ['actions/download-artifact@v7', 'actions/download-artifact@v4'],
        ['actions/cache@v5', 'actions/cache@v4'],
      ];
      body.steps = body.steps.map((step: any) => {
        if (typeof step?.uses !== 'string') return step;
        expect(step.uses).not.toMatch(
          /^actions\/(?:checkout|setup-node|upload-artifact|download-artifact|cache)@v4$/
        );
        const match = upgradedActions.find(([upgraded]) => step.uses === upgraded);
        return match ? { ...step, uses: match[1] } : step;
      });

      expect(createHash('sha256').update(normalizeSteps(body)).digest('hex')).toBe(
        golden[key].bodySHA256
      );
    });
  for (const key of moved)
    it(`refuses foreign or branch-authored callers for ${key}`, () => {
      const condition = transaction.jobs[key].if;
      let original = String(golden[key].condition);
      for (const [to, from] of Object.entries(replacements))
        original = original.replaceAll(from, to);
      original = original.replaceAll("needs.publish-needed.result == 'success' &&", '');
      // 2026-12-26: a run that ships nothing skips the client tests, so a skip
      // needs no proof here (tests/a-run-that-ships-nothing-tests-nothing.law.test.ts).
      if (key === 'retain-runtime') {
        const proof = "(inputs.client_result == 'skipped' &&\n  inputs.tests_proven == 'true')";
        expect(original).toContain(proof);
        original = original.replace(proof, "inputs.client_result == 'skipped'");
      }
      expect(condition.replace(/\s/g, '')).toContain(original.replace(/\s/g, ''));
      expect(condition).toContain("github.repository_id == '1132369872'");
      expect(condition).toContain("github.ref == 'refs/heads/main'");
      expect(condition).toContain(
        "github.workflow_ref == format('{0}/.github/workflows/publish-club-arena.yml@refs/heads/main', github.repository)"
      );
      expect(condition).toContain(
        "github.event_name == 'push' || github.event_name == 'repository_dispatch'"
      );
    });
  it('requires successful preparation, accepting only the existing proven-test skip', () => {
    expect(gate()).toBe(true);
    expect(gate({ published: 'true' })).toBe(false);
    expect(gate({ superseded: 'true' })).toBe(false);
    expect(gate({ superseded: '' })).toBe(true);
    expect(gate({ client: 'skipped', tests_proven: 'true' })).toBe(true);
    expect(gate({ client: 'skipped', publish: 'false', build: 'skipped' })).toBe(true);
    for (const status of ['failure', 'cancelled', 'skipped', 'unknown', '']) {
      expect(gate({ client: status })).toBe(false);
      expect(gate({ build: status })).toBe(false);
      expect(gate({ admission: status })).toBe(false);
      expect(gate({ floor: status })).toBe(false);
    }
    expect(
      gate({
        component: 'private-record-gateway',
        gateway: 'success',
        client: 'skipped',
        build: 'skipped',
      })
    ).toBe(true);
    expect(gate({ component: 'private-record-gateway', gateway: 'failure' })).toBe(false);
    expect(gate({ component: 'unknown' })).toBe(false);
  });
  it('treats transaction source as a conservative client release input', () => {
    for (const path of [
      '.github/workflows/publish-club-arena-transaction.yml',
      '.github/workflows/publish-club-arena-client.yml',
    ])
      expect(conservativeClientInput(path)).toBe(true);
  });
  it('normalizes only exact legacy or protected transaction job names', () => {
    for (const key of ['publish-to-origin', 'retain-runtime']) {
      expect(publisherJobKey(key)).toBe(key);
      expect(publisherJobKey(`production / ${key}`)).toBe(key);
      expect(publisherJobKey(`client-publication / production / ${key}`)).toBe(key);
      for (const bad of [`other / ${key}`, `production / other / ${key}`, `${key} extra`, '', null])
        expect(publisherJobKey(bad)).toBeNull();
    }
  });
  it('paginates and server-side filters check-runs so page-2 Client Unit Tests (vitest) are found', () => {
    const proven = caller.jobs['publish-needed'].steps.find((step: any) => step.id === 'proven');
    expect(proven).toBeDefined();
    expect(proven.run).toContain('gh api --paginate --slurp');
    expect(proven.run).toContain(
      'check-runs?check_name=Client%20Unit%20Tests%20%28vitest%29&status=completed&per_page=100'
    );
    expect(proven.run).not.toMatch(/gh\s+api[^\n|]*--slurp[^\n|]*(?:--jq|--template)/);
    expect(proven.run).not.toContain('2>/dev/null || echo 0');
    const jqMatch = proven.run.match(/\|\s*jq\s+-r\s+'([^']+)'/);
    expect(jqMatch).not.toBeNull();
    const jqFilter = jqMatch![1];

    const twoPageHit = [
      {
        total_count: 101,
        check_runs: [
          { name: 'Other Required Check', conclusion: 'success' },
          { name: 'Client Unit Tests (vitest)', conclusion: 'failure' },
        ],
      },
      {
        total_count: 101,
        check_runs: [{ name: 'Client Unit Tests (vitest)', conclusion: 'success' }],
      },
    ];
    const hitCount = execFileSync('jq', ['-r', jqFilter], {
      input: JSON.stringify(twoPageHit),
      encoding: 'utf8',
    }).trim();
    expect(hitCount).toBe('1');

    const twoPageMiss = [
      {
        total_count: 101,
        check_runs: [{ name: 'Other Required Check', conclusion: 'success' }],
      },
      {
        total_count: 101,
        check_runs: [{ name: 'Client Unit Tests (vitest)', conclusion: 'cancelled' }],
      },
    ];
    const missCount = execFileSync('jq', ['-r', jqFilter], {
      input: JSON.stringify(twoPageMiss),
      encoding: 'utf8',
    }).trim();
    expect(missCount).toBe('0');
  });
  it('never combines gh api --slurp with --jq or --template in any workflow or script', () => {
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
          walk(full, out);
        } else if (/\.(?:ya?ml|sh|bash|mjs|cjs|js|ts|py)$/.test(entry)) {
          out.push(full);
        }
      }
      return out;
    };
    const targets = [...walk('.github/workflows'), ...walk('.github/actions'), ...walk('scripts')];
    const offenders: string[] = [];
    for (const file of targets) {
      // Collapse shell line continuations so multi-line `gh api ... \` commands are checked whole.
      const collapsed = readFileSync(file, 'utf8').replace(/\\\r?\n/g, ' ');
      for (const line of collapsed.split(/\r?\n/)) {
        // Split shell pipelines so `gh api --slurp ... | jq ...` is allowed while
        // `gh api --slurp ... --jq ...` or `gh api --jq ... --slurp` is refused.
        for (const segment of line.split(/[|;&]/)) {
          if (
            /\bgh\s+api\b/.test(segment) &&
            /(?:^|\s)--slurp(?:\s|$|=)/.test(segment) &&
            /(?:^|\s)(?:--jq|-q|--template|-t)(?:\s|$|=)/.test(segment)
          ) {
            offenders.push(`${file}: ${segment.trim()}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
  it('content-addresses dynamic font kit assets before pooling so immutable origin activation cannot collide on Google edge drift', () => {
    const selfHostFonts = readFileSync('scripts/self-host-fonts.mjs', 'utf8');
    const fetchIdx = selfHostFonts.indexOf(
      "const buf = await fetchFontInput(url, { kind: 'woff2', userAgent: UA });"
    );
    const nameIdx = selfHostFonts.indexOf('const name = fontFileName(url, buf);');
    expect(fetchIdx).toBeGreaterThan(-1);
    expect(nameIdx).toBeGreaterThan(fetchIdx);
    const activate = readFileSync('.github/scripts/publish-origin-activate.sh', 'utf8');
    expect(activate).toContain('pooled runtime URL would change bytes:');
    expect(activate).toContain('flock -w 45 9');
  });
});
