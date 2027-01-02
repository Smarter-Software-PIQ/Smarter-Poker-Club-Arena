/**
 * THE CSS BEAT RUNS ON MAIN DAILY (2026-12-17).
 *
 * Until 2026-12-17 CSS Beat ran only on pull requests and the merge queue.
 * Main's scheduled runs skipped all three jobs, so when a WebKit lobby-title
 * case began timing out it showed up only as a red shard on unrelated pull
 * requests (#13588 at 390px, swarm1217/intended-wait at 616px), and main
 * itself was never told.
 *
 * The daily "is main actually green" run (35 6 * * *) now runs the beats, the
 * Diamond playfield and the gate against main. It has no diff, so the beats
 * run every case (ui-test-selection treats missing base and head as "select
 * everything"), and the WebKit reload probe qualifies main's own worker
 * instead of comparing it with a base that does not exist.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { selectionInputs } from '../scripts/ci/ui-test-selection.mjs';
import { admission } from './helpers/ciShards';

const root = resolve(__dirname, '..');
const text = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
const ci = parse(text) as {
  on: { schedule?: { cron: string }[] };
  jobs: Record<string, { if?: string; steps?: { name?: string; run?: string }[] }>;
};
const squash = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const DAILY = "(github.event_name == 'schedule' && github.event.schedule == '35 6 * * *')";

describe('the CSS Beat runs on main daily', () => {
  it('the daily schedule still exists', () => {
    expect((ci.on.schedule ?? []).map((s) => s.cron)).toContain('35 6 * * *');
  });

  it.each(['css-beats-e2e', 'css-beats-components', 'diamond-playfield-e2e'])(
    '%s is admitted on the daily run',
    (job) => {
      // A scheduled run is never a draft and never a light run: `changes` does not run, so both answers are empty.
      expect(squash(ci.jobs[job].if)).toMatch(
        /^!cancelled\(\) && needs\.changes\.outputs\.draft != 'true' && needs\.changes\.outputs\.light != 'true' && \(/
      );
      expect(squash(ci.jobs[job].if)).toContain(`(${DAILY} ||`);
    }
  );

  it('the required gate reports on the daily run too, so a red half is seen', () => {
    expect(admission(ci.jobs['css-beats-gate'].if)).toMatch(/^always\(\) && \(/);
    expect(squash(ci.jobs['css-beats-gate'].if)).toContain(`(${DAILY} ||`);
  });

  it('the reload probe qualifies main when there is no base to compare', () => {
    const probe = ci.jobs['css-beats-components'].steps?.find(
      (step) => step.name === 'Verify bounded table reloads in Linux WebKit'
    );
    const run = probe?.run ?? '';
    const guard = run.search(
      /if \[ -z "\$\{CI_BASE_SHA:-\}" \]; then\s+node "\$probe"\s+exit 0\s+fi/
    );
    expect(guard).toBeLessThan(run.indexOf('git diff'));
  });

  it('a run with no base and head selects every case instead of failing', () => {
    const proof = selectionInputs(root, '', '');
    expect(proof.focused).toBe(false);
    expect(proof.reason).toBe('Missing immutable inputs');
  });
});
