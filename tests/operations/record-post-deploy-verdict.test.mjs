import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyVerificationFailure,
  decide,
} from '../../scripts/ci/record-post-deploy-verdict.mjs';

test('classifyVerificationFailure classifies all six structured failure classes deterministically', () => {
  assert.equal(
    classifyVerificationFailure(
      'live-table: Reconnecting became visible after its grace period (elapsedMs=2150 online=true url=https://smarter.poker/hub/club-arena/table/1 class=table-conn-banner)'
    ),
    'ws_grace_exhausted'
  );
  assert.equal(
    classifyVerificationFailure(
      'live-table: Reconnecting became visible after its grace period (elapsedMs=1900 online=false url=https://smarter.poker/hub/club-arena/table/1 class=table-conn-banner)'
    ),
    'network_offline'
  );
  assert.equal(
    classifyVerificationFailure('page.goto: net::ERR_INTERNET_DISCONNECTED at https://smarter.poker'),
    'network_offline'
  );
  assert.equal(
    classifyVerificationFailure('build-info.json ca_sha mismatch: expected abc1234, served def5678'),
    'cdn_stale_sha'
  );
  assert.equal(
    classifyVerificationFailure('Auth session login timed out after 30000ms'),
    'auth_timeout'
  );
  assert.equal(
    classifyVerificationFailure('Error: expect(locator).toBeVisible() failed: element(s) not found'),
    'ui_assertion'
  );
  assert.equal(classifyVerificationFailure('something completely unexpected'), 'unknown');
  assert.equal(classifyVerificationFailure(''), 'unknown');
});

test('decide() attaches failure_class to payload and description on failed verification', () => {
  const outcome = decide(
    {
      workflow: 'Post-Deploy E2E',
      source: 'club-arena.post-deploy-e2e',
      alertName: 'PostDeployVerificationIncomplete',
      runId: '123456',
      runAttempt: '1',
      headSha: 'a'.repeat(40),
      gate: { name: 'Confirm publish', result: 'success', shouldRun: 'true' },
      lanes: [{ name: 'Live table realtime', result: 'failure', owed: true }],
      detail: [
        'Failed steps: Live table realtime',
        'First error: lobby: Reconnecting became visible after its grace period (elapsedMs=1800 online=true url=https://smarter.poker class=table-conn-banner)',
      ],
    },
    null
  );

  assert.equal(outcome.action, 'fire');
  assert.equal(outcome.payload.failure_class, 'ws_grace_exhausted');
  assert.match(outcome.payload.description, /Failure class: ws_grace_exhausted/);
});
