import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('the public engine diagnostic preserves the failed connection destination', () => {
  it('runs the real collector regression without a network or host mutation', () => {
    expect(() =>
      execFileSync('python3', ['-B', 'scripts/ci/test-inspect-engine-public-path.py'], {
        cwd: process.cwd(),
        encoding: 'utf8',
        timeout: 30_000,
        stdio: 'pipe',
      })
    ).not.toThrow();
  });
});
