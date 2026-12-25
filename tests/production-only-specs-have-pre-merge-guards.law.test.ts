/**
 * LAW - A PRODUCTION-ONLY SPEC'S CONTRACT HAS A PRE-MERGE GUARD (2026-12-17)
 *
 * production-customization-realtime.spec.ts and gameplay-customization-runtime.spec.ts
 * run only in post-deploy-e2e.yml. #13267 changed the header portrait address
 * (and its component test, not the spec) and #13456 broke the Lightning deal;
 * both merged green and only the post-publication run saw them.
 *
 * tests/e2e/production-spec-guards.json names, for each production-only spec,
 * the contracts it asserts, the sources they read and the pre-merge guards
 * that assert the same contract. scripts/ci/production-spec-guards.mjs runs
 * the guards of every touched contract in .husky/pre-push. This law keeps the
 * manifest honest: every guard exists and runs on a pull request, a new
 * production-only spec cannot arrive unmapped, and the unmapped list only
 * shrinks.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadManifest,
  preMergeRunner,
  problems,
  productionOnlySpecs,
  specSupportModules,
  touched,
} from '../scripts/ci/production-spec-guards.mjs';

const ROOT = join(__dirname, '..');
const manifest = loadManifest(ROOT);
const UNMAPPED_ON_2026_12_17 = 38;

describe('LAW: production-only specs have pre-merge guards', () => {
  const productionOnly = productionOnlySpecs(ROOT);

  it('derives the production-only specs from the workflows', () => {
    expect(productionOnly).toContain('tests/e2e/production-customization-realtime.spec.ts');
    expect(productionOnly).toContain('tests/e2e/gameplay-customization-runtime.spec.ts');
    // A spec a pull request already runs is not production-only.
    expect(productionOnly).not.toContain('tests/e2e/header-portrait-frame.spec.ts');
  });

  it('every production-only spec is mapped or listed as not yet mapped, and nothing else is', () => {
    const mapped = Object.keys(manifest.specs);
    for (const spec of productionOnly) {
      expect(mapped.includes(spec) || manifest.unmapped.includes(spec), `${spec} is new and unmapped`).toBe(true);
    }
    for (const spec of [...mapped, ...manifest.unmapped]) {
      expect(productionOnly, `${spec} is no longer production-only`).toContain(spec);
    }
    expect(mapped.filter((s) => manifest.unmapped.includes(s))).toEqual([]);
  });

  it('the not-yet-mapped list only shrinks', () => {
    expect(manifest.unmapped.length).toBeLessThanOrEqual(UNMAPPED_ON_2026_12_17);
  });

  it('every contract names real sources and at least one guard that runs before merge', () => {
    for (const [spec, entry] of Object.entries(manifest.specs) as [string, any][]) {
      expect(entry.contracts.length, spec).toBeGreaterThan(0);
      for (const contract of entry.contracts) {
        expect(contract.asserts.length).toBeGreaterThan(10);
        for (const source of contract.sources) expect(existsSync(join(ROOT, source)), source).toBe(true);
        expect(contract.guards.length, contract.asserts).toBeGreaterThan(0);
        for (const guard of contract.guards) {
          expect(existsSync(join(ROOT, guard)), guard).toBe(true);
          expect(preMergeRunner(guard, ROOT), `${guard} runs in no pull-request job`).not.toBeNull();
        }
      }
    }
  });

  it('the two specs that failed on 2026-12-17 carry the contracts that failed', () => {
    const header = manifest.specs['tests/e2e/production-customization-realtime.spec.ts'].contracts;
    expect(header.some((c: any) => c.sources.includes('src/components/navigation/GlobalHeader.tsx'))).toBe(true);
    const gameplay = manifest.specs['tests/e2e/gameplay-customization-runtime.spec.ts'].contracts;
    expect(
      gameplay.some(
        (c: any) =>
          c.sources.includes('src/pages/TablePage.tsx') &&
          c.guards.includes('tests/live-turn/lightning-hero-cards.pw.ts')
      )
    ).toBe(true);
    expect(gameplay.some((c: any) => c.guards.includes('tests/hero-only-showdown-celebration.law.test.ts'))).toBe(true);
  });

  it('fires on a touched contract source and stays quiet otherwise', () => {
    const fired = touched(['src/components/navigation/GlobalHeader.tsx'], ROOT, manifest);
    expect(fired.contracts.map((c) => c.spec)).toEqual(['tests/e2e/production-customization-realtime.spec.ts']);
    expect(fired.contracts[0].guards.map((g) => g.runner)).toEqual(['vitest', 'vitest']);
    expect(problems(fired)).toEqual([]);

    const lightning = touched(['src/lightning/lightningTransitionMotion.ts'], ROOT, manifest);
    expect(lightning.contracts[0].guards.find((g) => g.path.endsWith('.pw.ts'))?.runner).toBe('ci');

    const quiet = touched(['src/pages/ClubSettingsPage.tsx', 'docs/changelog/x.md'], ROOT, manifest);
    expect(quiet.contracts).toEqual([]);
    expect(quiet.support).toEqual([]);
  });

  it('refuses a touched contract with no pre-merge guard', () => {
    const synthetic = {
      version: 1,
      unmapped: [],
      specs: {
        'tests/e2e/production-customization-realtime.spec.ts': {
          contracts: [
            { asserts: 'a contract nobody pins before merge', sources: ['src/x.tsx'], guards: [] },
            { asserts: 'a guard that is not real', sources: ['src/x.tsx'], guards: ['tests/e2e/nowhere.spec.ts'] },
          ],
        },
      },
    };
    const result = touched(['src/x.tsx'], ROOT, synthetic);
    const found = problems(result);
    expect(found.some((p) => p.includes('has no pre-merge guard'))).toBe(true);
    expect(found.some((p) => p.includes('tests/e2e/nowhere.spec.ts does not exist'))).toBe(true);
  });

  it("follows the spec's own support imports to the pre-merge tests that read them", () => {
    const support = specSupportModules('tests/e2e/production-customization-realtime.spec.ts', ROOT);
    expect(support).toContain('tests/e2e/support/headerPortraitSource.ts');
    const result = touched(['tests/e2e/support/headerPortraitSource.ts'], ROOT, manifest);
    expect(result.support[0].readers).toContain('tests/unit/theHeaderPortraitSpecExpectsWhatTheHeaderRenders.test.tsx');
  });

  it('the pre-push hook runs the guards of what a push touches', () => {
    const hook = readFileSync(join(ROOT, '.husky', 'pre-push'), 'utf8');
    expect(hook).toMatch(/scripts\/ci\/production-spec-guards\.mjs" --run --files \$FILES/);
  });
});
