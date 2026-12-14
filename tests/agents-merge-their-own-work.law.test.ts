/**
 * LAW - AGENTS PUSH AND PUBLISH THEIR OWN CODE (owner ruling, Dan 2026-12-13
 * 19:40 Chicago).
 *
 * Dan, verbatim: "I DON'T APPROVE ANYTHING, AND NO OTHER AGENT HAS EVER HAD
 * THIS PROBLEM UNTIL RIGHT NOW AND TODAY, FIGURE OUT WHAT BROKE OR WHAT IS
 * CAUSING THIS, AND REMOVE IT. ALL AGENTS PUSH AND PUBLISH THERE OWN CODE!!"
 *
 * What broke: #13235 (2026-12-11, opened by the autopilot account, never
 * ordered by the owner) made the required sensitive-paths-reviewed step fail
 * any pull request touching a migration, .github/ or a CI guardrail until a
 * DIFFERENT agent session posted "Independent security review: ACCEPT <sha>".
 * An agent cannot review its own work and cannot merge past a required check,
 * so a finished change sat unmerged (#13359, the Sunday cash tables ruling).
 *
 * The rule: no required check may make a pull request wait for another agent
 * session or a person to review it. The body "Security review:" section, which
 * the author writes, stays.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('agents push and publish their own code (2026-12-13)', () => {
  it('the outside-review module is gone and nothing runs it', () => {
    expect(existsSync(join(ROOT, 'scripts/ci/independent-security-review.mjs'))).toBe(false);
    expect(read('scripts/ci/check-sensitive-paths-reviewed.mjs')).not.toMatch(
      /independent-security-review|evaluateIndependentReview|authorSessions/
    );
    expect(read('.github/workflows/ci.yml')).not.toContain('independent-security-review');
  });

  it('no required check asks for a review by a different session or person', () => {
    const check = read('scripts/ci/check-sensitive-paths-reviewed.mjs');
    expect(check).not.toMatch(/Independent security review:\s*ACCEPT/);
    expect(check).not.toMatch(/DIFFERENT agent session/);
    expect(read('.github/CODEOWNERS')).not.toMatch(/^#\s*independent-review\s*:/m);
    expect(read('.github/pull_request_template.md')).not.toMatch(/Independent security review/);
  });

  it('the author-written body section stays', () => {
    expect(read('scripts/ci/check-sensitive-paths-reviewed.mjs')).toContain('## Security review:');
  });
});
