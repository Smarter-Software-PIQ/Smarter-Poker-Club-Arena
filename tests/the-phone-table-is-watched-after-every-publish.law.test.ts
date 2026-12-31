/**
 * LAW: a live phone table is watched after every publish, and no later publish
 * takes that away.
 *
 * 2026-12-26: the only live look at a phone table was inside the hour-long
 * Post-Deploy E2E suite, whose waiting run the next publish replaces. On a busy
 * day most releases were never seen on a phone. The scoped table proof is sent
 * once per published SHA; its phone half runs right after its desktop half.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

const read = (file: string) => readFileSync(file, 'utf8');
const SPEC = 'tests/e2e/production-phone-table-layout.spec.ts';
const job = parse(read('.github/workflows/post-deploy-e2e.yml')).jobs['desktop-table-layout-proof'];
type Step = { id?: string; if?: string; run?: string; env?: Record<string, string> };
const steps = job.steps as Step[];

describe('a live phone table is watched after every publish', () => {
  it('runs in the scoped proof, even when the desktop half is red, before the spectator goes', () => {
    const phone = steps.findIndex((step) => step.id === 'phone');
    const cleanup = steps.findIndex((step) =>
      /production-e2e-account\.mjs cleanup$/.test(step.run ?? '')
    );
    const ran = steps.findIndex((step) =>
      /assert-e2e-actually-ran\.mjs e2e-report\/phone-table-layout\.json/.test(step.run ?? '')
    );
    expect(phone).toBeGreaterThan(steps.findIndex((step) => step.id === 'measure'));
    expect(ran).toBeGreaterThan(phone);
    expect(cleanup).toBeGreaterThan(ran);
    expect(steps[phone].if).toContain('!cancelled()');
    expect(steps[phone].if).toContain("steps.spectator.outcome == 'success'");
    expect(steps[phone].if).not.toContain('steps.measure');
    expect(steps[phone].run).toContain(SPEC);
    expect(steps[phone].run).toContain('--retries=0');
    expect(steps[phone].env?.PHONE_TABLE_LAYOUT_CERTIFICATION).toBe('1');
    // A waiting proof for one publish is never killed by the running one.
    expect(job.concurrency['cancel-in-progress']).toBe(false);
  });

  it('is a real phone profile, never part of the ordinary sweep', () => {
    expect(existsSync(SPEC)).toBe(true);
    const config = read('playwright.phone-table-layout.config.ts');
    expect(config).toContain("devices['Pixel 7']");
    expect(config).toContain('testMatch: /production-phone-table-layout\\.spec\\.ts$/');
    expect(read('playwright.config.ts')).toMatch(/production-\(\?:[^)]*phone-table-layout/);
  });

  it('proves avatars off signed in, here and not in the suite the next publish replaces', () => {
    expect(read(SPEC)).toContain('await proveAvatarsOffNotes(page,');
    expect(read('tests/e2e/gameplay-customization-runtime.spec.ts')).not.toContain(
      'proveAvatarsOffNotes'
    );
    const journey = read('tests/e2e/support/avatarsOffJourney.ts');
    // The setting is switched and the note written the way a player does it.
    expect(journey).toContain("getByRole('switch', { name: 'Show Avatars', exact: true })");
    expect(journey).toContain('name.tap(');
    expect(journey).toMatch(/save\(NOTE\);\s*await open\(\);[\s\S]*toHaveValue\(NOTE\)/);
  });

  it('watches the bets, says how many looks had one, and never takes part', () => {
    const spec = read(SPEC);
    expect(spec).toContain('await watchWagers(page, { forMs: 20_000 })');
    expect(spec).toMatch(/bets\.standing,[\s\S]{0,240}\.toEqual\(\[\]\)/);
    expect(spec).toContain('looksWithBets');
    expect(spec).toContain('certifyMobileLiveTableLayout(page, testInfo');
    expect(spec).toContain('isSpectatorParticipationMutation(req.method(), req.url())');
  });
});
