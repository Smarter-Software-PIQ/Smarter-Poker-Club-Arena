import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A BROWSER CHECK NEVER TYPES A PASSWORD (2026-12-22).
 *
 * This repository is public and its failed browser runs upload Playwright
 * traces. A trace keeps every fill() value and request body in plain text, and
 * GitHub's masking covers logs, not artifacts. Four suites and the global
 * setup fell back to typing the account's password into the live sign-in form
 * whenever a seeded session bounced to /auth. That could publish the password,
 * and it turned "a live session was lost" into a passing run.
 *
 * A check signs in through Supabase from Node and seeds the session.
 */
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'tests/e2e'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter((file) => /\.(?:ts|mjs|js)$/.test(file));
const code = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');

describe('a browser check never types a password', () => {
  it('no browser check finds or fills a password field', () => {
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) {
      const text = code(file);
      expect(text, file).not.toMatch(/(?<!grant_)type=\\?["']?password|getByLabel\([^)]*password/i);
      expect(text, file).not.toMatch(
        /\.(?:fill|type|pressSequentially|insertText)\([^)]*(?:password|SP_PASS)/i
      );
    }
  });

  it('a lost session fails by name in every suite that seeds one', () => {
    for (const file of [
      'tests/e2e/production-customization-realtime.spec.ts',
      'tests/e2e/production-customization-commerce.spec.ts',
      'tests/e2e/gameplay-customization-runtime.spec.ts',
      'tests/e2e/support/DailyMissionsPage.ts',
    ])
      expect(code(file), file).toMatch(/assertStillSignedIn\(page, account\.id\)/);
  });

  it('the assertion tells a lost session from a page inside the app', async () => {
    const { assertStillSignedIn } = await import('./e2e/support/completeCustomizationSignIn');
    const at = (url: string) => ({ url: () => url }) as never;
    expect(() => assertStillSignedIn(at('https://smarter.poker/auth/login?x=1'), 'u')).toThrow(
      /was sent to \/auth\/login with a live session/
    );
    expect(() =>
      assertStillSignedIn(at('https://smarter.poker/hub/club-arena/notifications?from=/auth'), 'u')
    ).not.toThrow();
  });
});
