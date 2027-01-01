/**
 * LAW (2026-12-27, owner order): A CHANGE RUNS THE CHECKS IT CAN BREAK, AND NO OTHERS.
 *
 * Dan: "IF IT DOESN'T TOUCH THE POKER ENGINE IT DOESN'T NEED 30 CHECKS!" That day four files that
 * made the felt brighter ran 63 checks and 226 machine minutes, three of them ten minutes of
 * Diamond 3D scenes and eight of them nearly the whole client suite.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { load } from 'js-yaml';
import { jobsFor, placesTheTable, tierOf } from '../scripts/ci/change-tier.mjs';
import { simpleBrowserSpecs, simpleUnitTests } from '../scripts/ci/ui-test-selection.mjs';
import { brokenFiles } from '../scripts/ci/changed-files-open.mjs';
import { requireFixtureNativeResult } from '../scripts/ci/fixture-native-gate.mjs';

const ROOT = resolve(__dirname, '..');
type Job = {
  outputs?: Record<string, string>;
  if?: string;
  steps: Array<{ env?: Record<string, string>; name?: string; run?: string; if?: string }>;
};
const { jobs } = load(readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, Job>;
};
const plain = () => '+  const a = 1;';
const tier = (files: string[], diff: (file: string) => string = plain) => tierOf(files, diff).tier;

describe('which changes are simple', () => {
  it.each([
    'src/stores/useClubMessageStore.ts',
    'public/assets/avatars/ninja.webp',
    'public/assets/store/vip-pack.webp',
    'src/components/table/SeatSlot.css',
    'src/components/table/FeltGlow.tsx',
    'src/components/table/wagerSettlement.ts',
    'src/components/lobby/TournamentCard.tsx',
    'src/pages/ClubHomePage.tsx',
  ])('%s', (file) => expect(tier([file, 'docs/changelog/x.md', 'tests/x.test.ts'])).toBe('simple'));

  it.each([
    'server/src/engine/HandController.ts',
    'supabase/migrations/20261227000000_a.sql',
    'src/services/CashierService.ts',
    'src/components/wallet/ClubWallet.tsx',
    'src/components/table/RebuyModal.tsx',
    'src/components/table/AddOnModal.tsx',
    'src/lib/walletPushPace.ts',
    'src/hooks/useConfirmedAddOnStack.ts',
    'src/pages/marketplace/StoreTab.tsx',
    'src/lib/supabase.ts',
    'src/stores/useWalletStore.ts',
    'src/stores/useTableStore.ts',
    'src/lib/authUtils.ts',
    'src/components/auth/Guard.tsx',
    'src/App.tsx',
    'src/config/RakeConfig.ts',
    'public/sw.js',
    'package.json',
    'vite.config.ts',
    '.github/workflows/ci.yml',
    'scripts/ci/x.mjs',
    'a-new-folder/x.txt',
  ])('%s is not', (file) => expect(tier(['public/a.webp', file])).toBe('full'));

  it('a screen that starts to write, or to act in a hand, is not', () => {
    const file = 'src/pages/ClubHomePage.tsx';
    expect(tier([file], () => "+  await supabase.rpc('x');")).toBe('full');
    expect(tier([file], () => "-  await supabase.from('x').insert(y);")).toBe('full');
    expect(tier([file], () => "+  // supabase.rpc('x')")).toBe('simple');
    expect(tierOf([file]).tier).toBe('full');
  });

  it('an amount beside the call that sends it, and a service that writes, are not (2026-12-28)', () => {
    const beside =
      "   await supabase.rpc('fn_agent_wallet_send', {\n-    p_amount: a,\n+    p_amount: b,";
    expect(tier(['src/pages/ClubHomePage.tsx'], () => beside)).toBe('full');
    const body = (file: string, text: string) => tierOf([file], plain, () => text).tier;
    expect(body('src/services/GameServerAPI.ts', 'return engineFetch(url);')).toBe('full');
    expect(body('src/services/SoundService.ts', '// never supabase.rpc(\nplay();')).toBe('simple');
    expect(body('src/pages/ClubHomePage.tsx', "supabase.rpc('x')")).toBe('simple');
  });

  it('could not tell runs everything', () => {
    expect(tierOf([]).tier).toBe('full');
    expect(jobsFor({ complete: false, paths: ['public/a.webp'] }, plain)).toMatchObject({
      tier: 'full',
      browser_tier: 'full',
      component_shards: null,
      playfield: true,
      images: true,
    });
  });
});

describe('what a simple change runs', () => {
  /* A pull request that changed only tests/live-turn/ was green with none of its cases run (2027-01-01). */
  it('a suite that opens the built client runs when it, or what it imports, changes', () => {
    const dir = 'tests/live-turn';
    const read: string[] = ['playwright.live-turn.config.ts'];
    for (const name of readdirSync(join(ROOT, dir))) {
      if (!name.endsWith('.ts') || name.startsWith('phone-table-layout')) continue;
      read.push(`${dir}/${name}`);
      for (const m of readFileSync(join(ROOT, dir, name), 'utf8').matchAll(
        /from '(\.\.\/(?!\.\.\/)[^']+)'/g
      ))
        read.push(`${join(dir, m[1])}.ts`);
    }
    expect(read.length).toBeGreaterThan(8);
    for (const file of read) {
      expect(existsSync(join(ROOT, file)), file).toBe(true);
      expect(
        jobsFor({ complete: true, paths: [file, 'docs/a.md'] }, plain).browser_tier,
        `${file} is read by a suite only the full browser run opens`
      ).toBe('full');
    }
  });

  it('runs the seat matrix on the existing browser for all-in geometry changes', () => {
    for (const file of [
      'src/components/table/PotDisplay.css',
      'tests/live-turn/phone-table-layout.pw.ts',
    ]) {
      expect(jobsFor({ complete: true, paths: [file] }, plain)).toMatchObject({
        all_in: true,
        component_shards: [1],
      });
    }
    expect(
      jobsFor({ complete: true, paths: ['src/components/table/FeltGlow.tsx'] }, plain).all_in
    ).toBe(false);
    const step = jobs['css-beats-components'].steps.find((s) => s.if?.includes('outputs.all_in'));
    expect(step?.run).toContain('all-in anchors');
  });

  it.each([
    'src/components/table/SeatSlot.css',
    'src/components/table/SeatSlot.tsx',
    'src/components/table/portraitRail.ts',
    'src/components/table/opponentAvatarLayout.ts',
    'src/components/table/seatPortrait.ts',
    'src/components/table/tableGeometry.ts',
    'src/components/table/wagerSettlement.ts',
    'src/hooks/useProtectedCardLayout.ts',
    'src/lib/tableSeatGeometry.ts',
    'src/pages/TablePage.css',
    'src/pages/TablePage.tsx',
  ])(
    'runs both browser matrices for shared geometry in %s without expanding unit or engine scope',
    (file) => {
      expect(
        jobsFor({ complete: true, paths: [file, 'tests/seatPortrait.law.test.ts'] }, plain)
      ).toMatchObject({
        tier: 'simple',
        browser_tier: 'full',
        component_shards: null,
        all_in: false,
        playfield: false,
      });
    }
  );

  it('every file the placement of the table is computed from is in that set', () => {
    // One hook places every seat, card, button and bet. What it imports, and what those import, is the
    // list; a file is left out only by name, because it draws, times or sounds and places nothing.
    const PLACES_NOTHING = [
      'src/components/motion/mysteryChestScore',
      'src/components/table/tableAnimationClock',
      'src/config/spinSpec',
      'src/lib/appBase',
      'src/lib/audioContexts',
      'src/lib/leavingDocument',
      'src/services/SoundService',
      'src/utils/',
    ];
    const seen = new Set<string>();
    const open = ['src/hooks/useProtectedCardLayout.ts'];
    while (open.length) {
      const file = open.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const [, from] of readFileSync(resolve(ROOT, file), 'utf8').matchAll(
        /from\s+'(\.[^']+)'/g
      )) {
        const base = relative(ROOT, resolve(ROOT, dirname(file), from));
        const found = [base, `${base}.ts`, `${base}.tsx`].find(
          (path) => /\.[jt]sx?$/.test(path) && existsSync(resolve(ROOT, path))
        );
        if (found) open.push(found);
      }
    }
    expect(seen.size).toBeGreaterThanOrEqual(25);
    expect([...seen]).toContain('src/lib/protectedWagerPlacement.ts');
    const missed = [...seen].filter(
      (file) => !placesTheTable(file) && !PLACES_NOTHING.some((name) => file.startsWith(name))
    );
    expect(
      missed.sort(),
      'add each to sharedGeometry in scripts/ci/change-tier.mjs, or to PLACES_NOTHING if it moves nothing on the felt'
    ).toEqual([]);
  });

  it('passes the browser decision to the component runner independently of unit selection', () => {
    expect(jobs.changes.outputs?.browser_tier).toBe('${{ steps.tier.outputs.browser_tier }}');
    expect(jobs.changes.outputs?.tier).toBe('${{ steps.tier.outputs.tier }}');
    const component = jobs['css-beats-components'].steps.find((step) =>
      step.run?.includes('ui-test-selection.mjs browser')
    );
    expect(component?.env?.CHANGE_TIER).toBe('${{ needs.changes.outputs.browser_tier }}');
  });

  it('keeps the reduced selection for a cosmetic change outside shared geometry', () => {
    const of = (file: string) => jobsFor({ complete: true, paths: [file] }, plain);
    expect(of('src/components/table/FeltGlow.tsx')).toMatchObject({
      browser_tier: 'simple',
      component_shards: [1],
      playfield: false,
      images: false,
    });
    expect(of('public/assets/avatars/a.webp')).toMatchObject({
      component_shards: [],
      playfield: false,
      images: true,
    });
  });

  it('the tests that name the file or list its folder, the portrait sizes among them', () => {
    const tests = simpleUnitTests(ROOT, ['src/components/table/SeatSlot.css']);
    expect(tests).toContain('tests/mobile-avatars-never-ratchet-smaller.law.test.ts');
    expect(tests.length).toBeLessThan(700);
    const all = ['tests/e2e/hero-card-row.spec.ts', 'tests/e2e/diamond-checkout-mobile.spec.ts'];
    expect(simpleBrowserSpecs(ROOT, ['src/components/table/FeltGlow.tsx'], all)).toEqual([all[0]]);
    // A case file is run by the spec that imports it, and a lobby change opens no table.
    const lobby = 'tests/e2e/mobile-lobby-chrome.spec.ts';
    expect(
      simpleBrowserSpecs(ROOT, ['tests/e2e/support/gameLobbyCardCases.ts'], [...all, lobby])
    ).toEqual([lobby]);
  });

  it('no merge has zero checks: compiled, opened and built (owner, December 27)', async () => {
    const { steps } = jobs.typecheck_compile;
    const opens = steps.find((step) => step.name === 'Every changed picture and data file opens');
    expect(opens?.if).toBeUndefined();
    expect(opens?.run).toContain('node scripts/ci/changed-files-open.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'opens-'));
    try {
      const whole = readFileSync(resolve(ROOT, 'public/default-avatar.png'));
      const put = {
        'good.png': whole,
        'cut.png': whole.subarray(0, whole.length / 2),
        'page.webp': '<html>',
        'bad.json': '{,}',
      };
      for (const [name, bytes] of Object.entries(put)) writeFileSync(join(dir, name), bytes);
      const broken = await brokenFiles(dir, Object.keys(put));
      expect(broken.map((line) => line.split(':')[0])).toEqual([
        'cut.png',
        'page.webp',
        'bad.json',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(jobs.build.if).not.toContain('tier');
    expect(jobs.typecheck_compile.if).not.toContain('tier');
    for (const name of [
      'TypeScript Check',
      'Invariant guards (parallel)',
      'sensitive-paths-reviewed',
    ])
      expect(
        jobs.typecheck_compile.steps.find((step) => step.name === name)?.if ?? ''
      ).not.toContain('tier');
  });
});

describe('a skipped part passes only where the answer said so', () => {
  const gate = jobs['css-beats-gate'].steps[0].run ?? '';
  const verdict = (env: Record<string, string>) =>
    spawnSync('bash', ['-c', gate], { env: { PATH: process.env.PATH ?? '', ...env } }).status;
  const ran = {
    BEATS_RESULT: 'success',
    COMPONENTS_RESULT: 'success',
    PLAYFIELD_RESULT: 'success',
  };
  const none = {
    BEATS_RESULT: 'skipped',
    COMPONENTS_RESULT: 'skipped',
    PLAYFIELD_RESULT: 'skipped',
  };
  const due = { BEATS_DUE: 'true', COMPONENTS_DUE: 'true', PLAYFIELD_DUE: 'true' };
  const notDue = { BEATS_DUE: 'false', COMPONENTS_DUE: 'false', PLAYFIELD_DUE: 'false' };

  it('in the browser check', () => {
    expect(verdict({ ...ran, ...due })).toBe(0);
    expect(verdict({ ...none, ...notDue })).toBe(0);
    expect(verdict({ ...none, ...due })).toBe(1);
    for (const key of Object.keys(ran)) {
      expect(verdict({ ...none, ...notDue, [key]: 'failure' }), key).toBe(1);
      expect(verdict({ ...none, ...notDue, [key]: 'cancelled' }), key).toBe(1);
    }
  });

  it('in the TypeScript check', () => {
    const base = {
      eventName: 'pull_request',
      credentialResult: 'success',
      compileResult: 'success',
      chipJournalResult: 'skipped',
      fleetThroughputResult: 'skipped',
      diffResult: 'success',
      fixtureChanged: 'false',
      nativeResult: 'skipped',
    };
    expect(() => requireFixtureNativeResult({ ...base, changeTier: 'simple' })).not.toThrow();
    for (const wrong of [
      { changeTier: 'full' },
      { changeTier: undefined },
      { changeTier: 'simple', diffResult: 'failure' },
      { changeTier: 'simple', chipJournalResult: 'failure' },
    ])
      expect(() => requireFixtureNativeResult({ ...base, ...wrong })).toThrow();
  });
});
