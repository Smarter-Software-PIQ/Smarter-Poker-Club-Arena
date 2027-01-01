import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const AGENT_PUSH_PATH = resolve(process.cwd(), 'scripts/agent-push.sh');

function evalSsdIdleTimeout({ treeTop, env = {} }) {
  const script = `
    set -euo pipefail
    ca_resolved_tree="$1"
    if [ -z "\${CA_VITEST_IDLE_TIMEOUT_SECONDS:-}" ] && [ -z "\${CA_VITEST_IDLE_TIMEOUT_MS:-}" ]; then
      case "$ca_resolved_tree" in
        "\${CA_VOLUMES:-/Volumes}"/?*)
          export CA_VITEST_IDLE_TIMEOUT_SECONDS=600
          ;;
      esac
    fi
    printf '%s' "\${CA_VITEST_IDLE_TIMEOUT_SECONDS:-}"
  `;
  const cleanEnv = { ...process.env };
  delete cleanEnv.CA_VITEST_IDLE_TIMEOUT_SECONDS;
  delete cleanEnv.CA_VITEST_IDLE_TIMEOUT_MS;
  delete cleanEnv.CA_VOLUMES;
  Object.assign(cleanEnv, env);
  return execFileSync('bash', ['-c', script, '_', treeTop], {
    env: cleanEnv,
    encoding: 'utf8',
  });
}

test('scripts/agent-push.sh contains the /Volumes/ external SSD idle-timeout auto-tune guard', () => {
  const src = readFileSync(AGENT_PUSH_PATH, 'utf8');
  assert.match(src, /CA_VITEST_IDLE_TIMEOUT_SECONDS=600/);
  assert.match(src, /"\$\{CA_VOLUMES:-\/Volumes\}"\/\?\*/);
  assert.match(src, /\[ -z "\$\{CA_VITEST_IDLE_TIMEOUT_SECONDS:-\}" \] && \[ -z "\$\{CA_VITEST_IDLE_TIMEOUT_MS:-\}" \]/);
});

test('auto-tunes CA_VITEST_IDLE_TIMEOUT_SECONDS to 600 on /Volumes/ worktrees when unset', () => {
  assert.equal(
    evalSsdIdleTimeout({ treeTop: '/Volumes/SmarterWork/agent-work/my-wt/club-arena' }),
    '600'
  );
  assert.equal(
    evalSsdIdleTimeout({ treeTop: '/Users/smarter.poker/Documents/club-arena' }),
    ''
  );
});

test('preserves explicit caller overrides for CA_VITEST_IDLE_TIMEOUT_SECONDS and _MS', () => {
  assert.equal(
    evalSsdIdleTimeout({
      treeTop: '/Volumes/SmarterWork/agent-work/my-wt/club-arena',
      env: { CA_VITEST_IDLE_TIMEOUT_SECONDS: '300' },
    }),
    '300'
  );
  assert.equal(
    evalSsdIdleTimeout({
      treeTop: '/Volumes/SmarterWork/agent-work/my-wt/club-arena',
      env: { CA_VITEST_IDLE_TIMEOUT_MS: '180000' },
    }),
    ''
  );
});
