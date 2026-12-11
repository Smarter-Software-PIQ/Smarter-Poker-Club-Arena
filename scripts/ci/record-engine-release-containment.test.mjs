import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { containedShas, gitIsAncestor } from './record-engine-release-containment.mjs';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'containment-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'fixture');
  const commit = (name) => {
    writeFileSync(join(dir, name), name);
    git('add', name);
    git('commit', '-q', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('base');
  const failed = commit('failed'); // the attempt that failed at observe
  const shipped = commit('shipped'); // the later release that shipped
  git('checkout', '-q', '-b', 'side', base);
  const unrelated = commit('unrelated');
  git('checkout', '-q', 'main');
  return {
    dir,
    failed,
    shipped,
    unrelated,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('a shipped release contains the failed attempt it descends from (2026-12-10 c7967faa / 002233c5)', () => {
  const r = repo();
  try {
    assert.deepEqual(containedShas([r.failed, r.unrelated], r.shipped, gitIsAncestor(r.dir)), [
      r.failed,
    ]);
  } finally {
    r.cleanup();
  }
});

test('a later attempt, an unrelated branch, the target itself and junk are never recorded', () => {
  const r = repo();
  try {
    const later = r.shipped; // an attempt newer than the target is not contained by an older target
    assert.deepEqual(
      containedShas(
        [r.unrelated, 'not-a-sha', r.failed.toUpperCase()],
        r.failed,
        gitIsAncestor(r.dir)
      ),
      []
    );
    assert.deepEqual(containedShas([later], r.failed, gitIsAncestor(r.dir)), []);
    assert.deepEqual(containedShas([r.shipped], r.shipped, gitIsAncestor(r.dir)), []);
    assert.deepEqual(containedShas([r.failed], 'abc', gitIsAncestor(r.dir)), []);
  } finally {
    r.cleanup();
  }
});

test('a SHA git cannot resolve is unknown and never recorded', () => {
  const r = repo();
  try {
    const missing = 'f'.repeat(40);
    assert.deepEqual(containedShas([missing, r.failed], r.shipped, gitIsAncestor(r.dir)), [
      r.failed,
    ]);
  } finally {
    r.cleanup();
  }
});
