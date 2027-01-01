/**
 * THE CSS BEAT GATE REQUIRES BOTH HALVES (2026-10-01).
 *
 * "CSS Beat E2E (multi-table + animations)" is a required check on main. Its
 * browser work now runs as two jobs side by side: css-beats-e2e (the beats,
 * Table Studio and the decision gate on one shared build) and
 * diamond-playfield-e2e (the real Diamond scenes, which bundle themselves).
 * The required NAME belongs to css-beats-gate, which runs no browser and
 * passes only when both halves passed.
 *
 * The danger in any aggregator is the skip. A job skipped by `needs:` reports
 * SKIPPED, and a ruleset counts a skipped required check as SATISFIED: if a
 * failed half could skip the gate, a red browser suite would merge green.
 * This law pins every piece that prevents it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkName, DRAFT_RUN_STOPS } from './helpers/ciShards';

const root = resolve(__dirname, '..');
const ci = parse(readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<
    string,
    {
      name?: string;
      needs?: string | string[];
      if?: string;
      steps?: { name?: string; run?: string; env?: Record<string, string> }[];
    }
  >;
};
const REQUIRED = 'CSS Beat E2E (multi-table + animations)';
const ruleset = readFileSync(resolve(root, 'scripts/ci/apply-main-ruleset.mjs'), 'utf8');
const squash = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

describe('the CSS Beat gate requires both halves', () => {
  const gate = ci.jobs['css-beats-gate'];

  it('the required name is still required, and only the gate carries it', () => {
    expect(ruleset).toContain(`'${REQUIRED}'`);
    const carriers = Object.entries(ci.jobs).filter(
      ([, job]) => checkName(job.name ?? '') === REQUIRED
    );
    expect(carriers.map(([id]) => id)).toEqual(['css-beats-gate']);
  });

  it('waits for both halves and the change classifier', () => {
    expect(gate.needs).toEqual([
      'changes',
      'css-beats-e2e',
      'css-beats-components',
      'diamond-playfield-e2e',
    ]);
  });

  it('evaluates even when a half failed, so a failure can never skip it green', () => {
    expect(squash(gate.if)).toMatch(/^always\(\) && /);
  });

  // The halves start `!cancelled() && ` (a run cancelled because its head was
  // replaced lets them stop) and the gate keeps `always() && ` (a cancelled run
  // still reports red, never skipped-as-green). Everything after that prefix is
  // one admission. tests/superseded-ci-stops-at-the-push.law.test.ts.
  const admission = (s: string | undefined, prefix: string) => {
    expect(squash(s).startsWith(prefix)).toBe(true);
    return squash(s).slice(prefix.length);
  };
  // A half also stays out of a draft; the gate does not, and reads its skip as
  // "did not run": tests/a-draft-is-tested-when-it-is-ready.law.test.ts.
  // Nor does a half start on a light pull request run, while main has a merge queue:
  // tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts.
  const HALF =
    "!cancelled() && needs.changes.outputs.draft != 'true' && needs.changes.outputs.light != 'true' && ";
  it('is admitted whenever a half is; each half may stand down only on its own answer', () => {
    // The gate itself runs on every current head since 2027-01-01 and says when nothing was due:
    // its name is an expression, and a skipped job publishes one unread. So a half is admitted
    // where the gate is AND a client file changed (or nobody could say).
    const every = admission(gate.if, `always() && ${DRAFT_RUN_STOPS} && `);
    expect(every).not.toContain('needs.changes.outputs.src');
    const own = every.replace(
      "needs.changes.outputs.head_current != 'false')",
      "needs.changes.outputs.head_current != 'false' && " +
        "(needs.changes.result != 'success' || needs.changes.outputs.src == 'true'))"
    );
    expect(own).not.toBe(every);
    // change-tier.mjs, 2026-12-27; the verdict on a stood-down half is not-every-change-is-the-same.
    const unless = (answer: string) =>
      own.replace(
        "needs.changes.outputs.src == 'true'",
        `(needs.changes.outputs.src == 'true' && needs.changes.outputs.${answer})`
      );
    expect(admission(ci.jobs['css-beats-build'].if, HALF)).toBe(
      unless("browser_tier != 'simple'") +
        " && needs.changes.outputs.server == 'true'" +
        " && needs.changes.outputs.listed_client_only != 'true'"
    );
    expect(admission(ci.jobs['css-beats-e2e'].if, HALF)).toBe(unless("browser_tier != 'simple'"));
    expect(admission(ci.jobs['css-beats-components'].if, HALF)).toBe(
      unless("component_shards != '[]'")
    );
    expect(admission(ci.jobs['diamond-playfield-e2e'].if, HALF)).toBe(
      unless("playfield != 'false'")
    );
  });

  it('fails unless both results are exactly success', () => {
    const step = gate.steps!.find((s) => s.name === 'Both halves passed')!;
    expect(step.env!.BEATS_RESULT).toBe('${{ needs.css-beats-e2e.result }}');
    expect(step.env!.COMPONENTS_RESULT).toBe('${{ needs.css-beats-components.result }}');
    expect(step.env!.PLAYFIELD_RESULT).toBe('${{ needs.diamond-playfield-e2e.result }}');
    for (const half of ['BEATS', 'COMPONENTS', 'PLAYFIELD'])
      expect(step.run).toContain(`! passed "$${half}_RESULT" "$${half}_DUE"`);
    expect(step.run).toContain('exit 1');
  });

  it('each suite runs in exactly one half', () => {
    const run = (job: string) => (ci.jobs[job].steps ?? []).map((s) => s.run ?? '').join('\n');
    expect(run('css-beats-e2e')).toContain('tests/e2e/multi-table.spec.ts');
    expect(run('css-beats-e2e')).not.toContain('diamond-games-playfield.spec.ts');
    expect(run('diamond-playfield-e2e')).toContain('tests/e2e/css/diamond-games-playfield.spec.ts');
    expect(run('diamond-playfield-e2e')).not.toContain('multi-table.spec.ts');
  });
});
