import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { inputFingerprint, executionPlan } from '../../scripts/ci/agent-execution.mjs';
import { fileURLToPath } from 'node:url';
const temporary = fn => { const p = mkdtempSync(join(tmpdir(), 'execution-')); try { fn(p); } finally { rmSync(p, { recursive: true }); } };
test('preview preserves legacy gates and reports clean/dirty independently', () => temporary(root => {
  execFileSync('git', ['init', '-q', root], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  });
  const plan = executionPlan({ root, classification: { complete: true, flags: { server: true }, paths: ['supabase/migrations/a.sql'] } });
  assert.equal(plan.mode, 'shadow');
  assert.equal(plan.readiness.trackedClean, true);
  writeFileSync(join(root, 'tracked.txt'), 'pending');
  execFileSync('git', ['-C', root, 'add', 'tracked.txt'], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  });
  const dirty = executionPlan({ root, classification: { complete: true, flags: {}, paths: [] } });
  assert.equal(dirty.readiness.trackedClean, false);
  const adapter = readFileSync(new URL('../../scripts/ci/agent-execution.mjs', import.meta.url), 'utf8');
  assert.match(adapter, /timeout: args\[0\] === 'status' \? 600_000 : 30_000/);
  assert.equal(executionPlan({ root, classification: { complete: false, flags: { server: true } } }).engineActivationRequired, null);
  assert.equal(plan.checks.find(c => c.id === 'accounting-postgres').selected, true);
  assert.equal(plan.engineActivationRequired, false);
  assert.deepEqual(plan.components, ['database']);
}));
test('pre-push signal handlers retain nonzero exit in EXIT receipt', () => {
  const hook = readFileSync(new URL('../../.husky/pre-push', import.meta.url), 'utf8');
  const traps = hook.match(/^trap 'exit (?:129|130|143)' (?:HUP|INT|TERM)$/gm);
  assert.equal(traps?.length, 3);
  for (const [signal, code] of [['HUP',129], ['INT',130], ['TERM',143]]) {
    const script = `trap 'rc=$?; printf "%s" "$rc"' EXIT\n${traps.join('\n')}\nkill -${signal} $$\n`;
    try { execFileSync('bash', ['-c', script]); assert.fail('signal passed'); }
    catch (error) { assert.equal(error.status, code); assert.equal(error.stdout.toString(), String(code)); }
  }
});

test('execution CLI exposes bounded explicit operations and rejects unknown requests', () => temporary(root => {
  const input = join(root, 'input.json');
  writeFileSync(input, JSON.stringify({ outcome: 'timeout', source: 'provider' }));
  const cli = fileURLToPath(new URL('../../scripts/ci/agent-execution-cli.mjs', import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, [cli, 'failure', input], { encoding: 'utf8' }));
  assert.deepEqual(result, { action: 'readback', retry: false });
  assert.throws(() => execFileSync(process.execPath, [cli, 'release', input], { stdio: 'pipe' }));
}));


test('normal required Node gate executes the preview for the actual checkout', () => {
  const output = execFileSync(process.execPath, ['scripts/ci/execution-preview.mjs'], {
    cwd: process.cwd(), env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(output, /Execution preview \(shadow\)/);
});

test('Club Arena consumes exact protected shared source instead of a private implementation', () => {
  const source = readFileSync(new URL('../../scripts/ci/vendor/agentExecution.mjs', import.meta.url));
  const receipt = JSON.parse(readFileSync(new URL('../../scripts/ci/vendor/agentExecution.source.json', import.meta.url)));
  assert.equal(receipt.repository, 'Smarter-Poker/commander-shared');
  assert.match(receipt.revision, /^[0-9a-f]{40}$/);
  assert.equal(createHash('sha256').update(source).digest('hex'), receipt.sha256);
  assert.equal(typeof inputFingerprint, 'function');
});

test('push previews keep simulation coverage without walking untracked directories', () => temporary(root => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'README.md'), 'candidate');
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'change');
  const head = git('rev-parse', 'HEAD');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(root, 'git'), '#!/bin/sh\necho "$*" >> calls\nexec "$REAL_GIT" "$@"\n', { mode: 0o755 });
  const cli = fileURLToPath(new URL('../../scripts/ci/execution-preview.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [cli, '--push'], {
    cwd: root, encoding: 'utf8', env: { ...env, REAL_GIT: realGit, PATH: root + ':' + env.PATH,
      CI_BASE_SHA: base, CI_HEAD_SHA: head, GITHUB_STEP_SUMMARY: '', GITHUB_ACTIONS: 'true' },
  });
  assert.doesNotMatch(readFileSync(join(root, 'calls'), 'utf8'), /ls-files .*--others/);
  assert.match(output, /isolated-simulations/);
  assert.match(readFileSync(new URL('../../scripts/agent-push.sh', import.meta.url), 'utf8'),
    /owned node "\$SCRIPT_DIR\/ci\/execution-preview\.mjs" --push/);
}));
