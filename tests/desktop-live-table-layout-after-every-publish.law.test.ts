/**
 * LAW - THE DESKTOP TABLE IS MEASURED LIVE AFTER EVERY PUBLISH (2026-12-17)
 *
 * Phones got a live table layout check after each publish
 * (tests/e2e/support/mobileLiveTableLayout.ts); desktop had only the
 * pre-merge Cobalt fixture matrix (tests/e2e/table-proportions.spec.ts), so a
 * desktop layout regression that only real production data, art or the
 * served CSS bundle could show reached players with nothing looking.
 *
 * scoped-proofs-after-publish.yml now sends run-desktop-table-layout-proof
 * for every published client SHA. post-deploy-e2e.yml's
 * desktop-table-layout-proof job opens one dealing table of every seat count
 * (2 to 9) as an isolated spectator in Desktop Chrome and measures it at the
 * common desktop sizes: every chair on its station, nothing over the board.
 * This law keeps each link of that chain from being dropped quietly.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error untyped CI module
import { proofDispatches } from '../scripts/ci/scoped-proofs-after-publish.mjs';
import {
  DESKTOP_LIVE_TABLE_CAPACITIES,
  DESKTOP_LIVE_TABLE_SIZES,
  desktopLayoutViolations,
} from './e2e/support/desktopLiveTableLayout';
import { isSpectatorParticipationMutation } from './e2e/support/spectatorParticipation';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const SPEC = 'tests/e2e/production-desktop-table-layout.spec.ts';
const CONFIG = 'playwright.desktop-table-layout.config.ts';
const SHA = 'c'.repeat(40);
const workflow = parse(read('.github/workflows/post-deploy-e2e.yml')) as any;
const job = workflow.jobs['desktop-table-layout-proof'];
const steps = job.steps as { name?: string; if?: string; run?: string; id?: string }[];
const stepIndex = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step.run ?? ''));

describe('LAW: the desktop table is measured live after every publish', () => {
  it('every client publish dispatches the desktop proof for its exact SHA', () => {
    expect(proofDispatches(SHA)).toContainEqual({
      event_type: 'run-desktop-table-layout-proof',
      client_payload: { client_sha: SHA },
    });
    expect(workflow.on.repository_dispatch.types).toContain('run-desktop-table-layout-proof');
  });

  it('only the scoped job answers that dispatch, behind the installed cleanup', () => {
    expect([job.needs].flat()).toEqual(['certification-cleanup-safety']);
    const cond = String(job.if);
    expect(cond).toContain("needs.certification-cleanup-safety.result == 'success'");
    expect(cond).toContain('!cancelled()');
    expect(cond).toContain("github.event.action == 'run-desktop-table-layout-proof'");
    expect(cond).toContain("github.ref == 'refs/heads/main'");
    expect(String(workflow.jobs['certification-cleanup-safety'].if)).toContain(
      "github.event.action == 'run-desktop-table-layout-proof'"
    );
    // The full suite must not start for a scoped dispatch.
    expect(String(workflow.jobs['publication-gate'].if)).toContain(
      "github.event.action != 'run-desktop-table-layout-proof'"
    );
    expect(workflow.jobs['stood-down-is-not-green'].needs).toContain('desktop-table-layout-proof');
    expect(job.concurrency).toEqual({
      group: 'desktop-table-layout-proof-production',
      'cancel-in-progress': false,
    });
  });

  it('runs the spec as an isolated spectator that is always deleted', () => {
    const create = stepIndex(/production-e2e-account\.mjs create-spectator$/);
    const prepare = stepIndex(/production-e2e-account\.mjs prepare-spectator$/);
    const measure = steps.findIndex((step) => step.id === 'measure');
    const assert = stepIndex(/assert-e2e-actually-ran\.mjs e2e-report\/desktop-table-layout\.json/);
    const cleanup = stepIndex(/production-e2e-account\.mjs cleanup$/);
    expect(create).toBeGreaterThan(-1);
    expect([create, prepare, measure, assert, cleanup]).toEqual(
      [...[create, prepare, measure, assert, cleanup]].sort((a, b) => a - b)
    );
    expect(String(steps[cleanup].if)).toMatch(/^always\(\)/);
    const run = String(steps[measure].run);
    expect(run).toContain(SPEC);
    expect(run).toContain(`--config=${CONFIG}`);
    expect(run).toContain('--retries=0');
    expect(JSON.stringify(steps[measure])).toContain('DESKTOP_TABLE_LAYOUT_CERTIFICATION":"1');
  });

  it('measures in Desktop Chrome only, and never inside the ordinary sweep', () => {
    const config = read(CONFIG);
    expect(config).toContain('testMatch: /production-desktop-table-layout\\.spec\\.ts$/');
    expect(config).toContain("devices['Desktop Chrome']");
    expect(config).not.toMatch(/iPhone|isMobile/);
    expect(read('playwright.config.ts')).toMatch(
      /testIgnore:\s*\/production-\(\?:[^)]*desktop-table-layout[^)]*\)\\\.spec\\\.ts\$\//
    );
  });

  it('covers every desktop seat count at the common desktop sizes', () => {
    expect([...DESKTOP_LIVE_TABLE_CAPACITIES]).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    const sizes = DESKTOP_LIVE_TABLE_SIZES.map(({ width, height }) => `${width}x${height}`);
    for (const size of ['1280x800', '1920x1080']) expect(sizes).toContain(size);
    for (const { width } of DESKTOP_LIVE_TABLE_SIZES) expect(width).toBeGreaterThanOrEqual(1024);
  });

  it('measures the same rules as the pre-merge Cobalt matrix', () => {
    const live = read('tests/e2e/support/desktopLiveTableLayout.ts');
    const cobalt = read('tests/e2e/table-proportions.spec.ts');
    // Rules both checks share word for word: the live table is held to the
    // same rail and crown geometry the pre-merge matrix already enforces.
    for (const rule of [
      // the cap plate stands on the felt; side plates hug their rail
      'box.top > felt.top + 1',
      'parseFloat(wrapper.style.left) < 50',
      '> box.width / 5',
      // the cap's painted crown is measured from real opaque pixels
      "avatar.closest('.seat-wrapper--cap')",
      'alpha > 12',
    ]) {
      expect(live, rule).toContain(rule);
      expect(cobalt, rule).toContain(rule);
    }
    // Rules only a live table needs: a chair never drifts sideways off its
    // own station, wagers never sit on plates, captions, the pot or another
    // wager, nothing lands on a dealt board card, and six-max (whose cap
    // portrait is designed to rise above the stage) is the only crown
    // exception.
    for (const rule of [
      'Math.abs(box.left + box.width / 2 - (station.left + station.width / 2)) > box.width / 5',
      '.seat__info,.seat__action,.pot-display,.seat__bet-chips',
      '.community-cards__card',
      "ringSeats !== 6 && avatar.closest('.seat-wrapper--cap')",
    ]) {
      expect(live, rule).toContain(rule);
    }
  });

  it('checks the selected portrait anonymously and rejects stale reads in both live proofs', () => {
    const source = read('tests/e2e/support/livePortraitSources.ts');
    expect(source).toContain("probe.crossOrigin = 'anonymous'");
    expect(source).toContain('(image.currentSrc || image.src) === probe.src');
    expect(source).toContain('probe.naturalWidth === image.naturalWidth');
    expect(source).toContain('probe.naturalHeight === image.naturalHeight');
    for (const device of ['desktop', 'mobile']) {
      expect(read(`tests/e2e/support/${device}LiveTableLayout.ts`)).toContain(
        'await livePortraitSources(page)'
      );
    }
  });

  it('names every violation, so a clean frame is the only pass', () => {
    const clean = {
      seats: 9,
      occupied: 9,
      canonicalStage: true,
      viewport: { width: 1280, height: 800 },
      detachedChairs: [],
      boardCovered: [],
      coveredStacks: [],
      portraitOverPlate: [],
      unreadablePortraits: [],
      offScreen: [],
    };
    expect(desktopLayoutViolations(clean)).toEqual([]);
    expect(desktopLayoutViolations({ ...clean, unreadablePortraits: ['Photo'] })).toEqual([
      'unreadable portrait pixels: Photo',
    ]);
    expect(
      desktopLayoutViolations({
        ...clean,
        detachedChairs: ['KingFish'],
        boardCovered: [{ seat: 'Burls', kind: 'wager', over: 'board cards' }],
        coveredStacks: [{ seat: 'TonySr', over: 'the pot' }],
        portraitOverPlate: [{ portrait: 'YoungDan', plate: 'LOUAce' }],
        offScreen: ['CHIMania'],
      })
    ).toHaveLength(5);
  });

  it('watches live bets instead of accepting one frame that may have none', () => {
    const live = read('tests/e2e/support/desktopLiveTableLayout.ts');
    expect(live).toContain('await watchWagers(page)');
    expect(live).toMatch(/bets\.standing,[\s\S]{0,240}\.toEqual\(\[\]\)/);
    expect(live).toContain('looksWithBets');
  });

  it('clicks a real stack at a live cash table and a live tournament table (Dan 2026-12-25)', () => {
    const spec = read(SPEC);
    expect(spec).toContain("for (const kind of ['cash', 'tournament'] as const)");
    expect(spec).toContain('switchByClickingAStack(page, other');
    expect(spec).toContain('switchByClickingAStack(page, before');
    const click = read('tests/e2e/support/liveChipDisplaySwitch.ts');
    // A forced or scripted click would pass with something lying over the stack.
    expect(click).not.toMatch(/force:|dispatchEvent|\.evaluate\(/);
  });

  it('the spectator never takes part in the game it measures', () => {
    const spec = read(SPEC);
    expect(spec).toContain('isSpectatorParticipationMutation(req.method(), req.url())');
    expect(spec).toContain('route.abort()');
    expect(spec).toContain('recordNonVerdict(');
    const base = 'https://kuklfnapbkmacvwxktbh.supabase.co';
    expect(
      isSpectatorParticipationMutation('POST', `${base}/rest/v1/rpc/fn_take_seat_and_buy_in`)
    ).toBe(true);
    expect(isSpectatorParticipationMutation('POST', `${base}/rest/v1/table_seats`)).toBe(true);
    expect(
      isSpectatorParticipationMutation('POST', 'https://engine.smarter.poker/tables/x/action')
    ).toBe(true);
    expect(isSpectatorParticipationMutation('GET', `${base}/rest/v1/table_seats`)).toBe(false);
    // The rule matches the live-table certification's own copy.
    const realtime = read('tests/e2e/production-live-table-realtime.spec.ts');
    const body = (source: string) =>
      source.slice(source.indexOf("if (method === 'GET'"), source.indexOf('fn_join_waitlist') + 40);
    expect(body(read('tests/e2e/support/spectatorParticipation.ts'))).toBe(body(realtime));
  });
});
