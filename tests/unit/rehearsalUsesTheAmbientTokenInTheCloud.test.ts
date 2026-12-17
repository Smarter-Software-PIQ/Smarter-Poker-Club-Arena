/**
 * scripts/dev/rehearse-migration.sh decides which GitHub identity to use the way
 * scripts/agent-push.sh does (CLAUDE.md section 11): gh's own login when it has
 * one (the owner's Mac, where the exported fine-grained GH_TOKEN is refused a
 * workflow dispatch), otherwise the ambient token, which in a cloud session is
 * the only identity there is. Until 2026-12-17 it stripped the token
 * unconditionally, so every cloud run ended "UNKNOWN: the repository could not
 * be read from GitHub". docs/changelog/2026-12-17-installed-migrations-recorded-and-drift-tracked.md
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = readFileSync(join(__dirname, '..', '..', 'scripts/dev/rehearse-migration.sh'), 'utf8');

/** The identity decision exactly as the script carries it. */
function identityBlock(): string {
  const start = SCRIPT.indexOf('GH_TOKEN_STRIP=()');
  const end = SCRIPT.indexOf('\n', SCRIPT.indexOf('gh_own() {', start));
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return SCRIPT.slice(start, end);
}

/** Run gh_own with a stand-in gh whose own login exists or not. */
function tokenSeenByGh(ghHasOwnLogin: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'rehearse-gh-'));
  const fake = join(dir, 'gh');
  writeFileSync(
    fake,
    [
      '#!/usr/bin/env bash',
      'if [ "$1" = auth ] && [ "$2" = status ]; then',
      // Without the ambient token, only an own login answers.
      `  if [ -z "\${GH_TOKEN:-}" ] && [ ${ghHasOwnLogin ? 1 : 0} = 1 ]; then exit 0; fi`,
      '  [ -n "${GH_TOKEN:-}" ] && exit 0',
      '  exit 1',
      'fi',
      'echo "token=${GH_TOKEN:-none}"',
    ].join('\n')
  );
  chmodSync(fake, 0o755);
  return execFileSync('bash', ['-c', `set -euo pipefail\n${identityBlock()}\ngh_own repo view`], {
    env: { PATH: `${dir}:/usr/bin:/bin`, GH_TOKEN: 'ambient-test-token' },
    encoding: 'utf8',
  }).trim();
}

describe('the rehearsal reaches GitHub from a cloud session and from the Mac', () => {
  it('keeps the ambient token when gh has no login of its own (cloud session)', () => {
    expect(tokenSeenByGh(false)).toBe('token=ambient-test-token');
  });

  it("strips the ambient token when gh has its own login (owner's Mac)", () => {
    expect(tokenSeenByGh(true)).toBe('token=none');
  });

  it('never strips the token unconditionally again', () => {
    expect(SCRIPT).not.toMatch(/gh_own\(\)\s*\{\s*env -u GH_TOKEN -u GITHUB_TOKEN gh/);
    expect(SCRIPT).toMatch(/if env -u GH_TOKEN -u GITHUB_TOKEN gh auth status/);
  });

  it('reads the repository over REST, because a cloud session refuses GraphQL', () => {
    expect(SCRIPT).not.toMatch(/gh_own repo view/);
    expect(SCRIPT).toMatch(/gh_own api 'repos\/\{owner\}\/\{repo\}' --jq \.full_name/);
  });
});
