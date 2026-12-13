/**
 * LAW: server tests do not introduce unpinned Date.now() or Math.random(),
 * or a fake clock that never sets a time (shift-left anti-flake determinism
 * guard, Wave A-1; fake clock added 2026-12-07).
 *
 * Unpinned wall-clock reads and unmocked Math.random() calls in server/src
 * tests cause CI / prequalification flakes that depend on runner timing or
 * random draws (#12247-class flakes). `scripts/ci/check-server-test-determinism.mjs`
 * scans every `server/src` test file against a closed ratchet baseline and is
 * wired into `.github/workflows/ci.yml`'s required `Invariant guards (parallel)`
 * step.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error ESM CI script tested through its public exports.
import {
  analyzeTestSource,
  evaluateDeterminism,
  runCheck,
} from '../scripts/ci/check-server-test-determinism.mjs';

const ROOT = join(__dirname, '..');

describe('server test determinism guard', () => {
  it('refuses unpinned Date.now() and Math.random() in new test files', () => {
    const analysis = analyzeTestSource(
      `
      import { describe, it, expect } from 'vitest';
      describe('flaky', () => {
        it('reads wall clock and Math.random without pinning', () => {
          const ts = Date.now();
          const r = Math.random();
          expect(ts).toBeGreaterThan(0);
          expect(r).toBeGreaterThanOrEqual(0);
        });
      });
      `,
      'server/src/engine/NewFlakyTest.test.ts'
    );
    expect(analysis.dateNowLines).toEqual([5]);
    expect(analysis.mathRandomLines).toEqual([6]);

    const violations = evaluateDeterminism([analysis], { files: {} });
    expect(violations).toHaveLength(1);
    expect(violations[0].kind).toBe('new_unpinned');
    expect(violations[0].message).toContain('NewFlakyTest.test.ts');
  });

  it('allows Date.now() when the clock is frozen or spied, and Math.random() when spied/mocked', () => {
    const fakeTimers = analyzeTestSource(
      `
      vi.useFakeTimers();
      vi.setSystemTime(Date.UTC(2026, 10, 28, 12, 0, 0));
      const t = Date.now();
      `,
      'server/src/engine/PinnedClock.test.ts'
    );
    expect(fakeTimers.clockPinned).toBe(true);
    expect(fakeTimers.dateNowLines).toEqual([]);

    const spiedDateAndMath = analyzeTestSource(
      `
      vi.spyOn(Date, 'now').mockReturnValue(1770000000000);
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const t = Date.now();
      const r = Math.random();
      `,
      'server/src/engine/SpiedBoth.test.ts'
    );
    expect(spiedDateAndMath.clockPinned).toBe(true);
    expect(spiedDateAndMath.randomPinned).toBe(true);
    expect(spiedDateAndMath.dateNowLines).toEqual([]);
    expect(spiedDateAndMath.mathRandomLines).toEqual([]);
  });

  it('ignores comments and plain prose strings while still catching template interpolations', () => {
    const commentOnly = analyzeTestSource(
      `
      // Date.now() and Math.random() in a comment must not trip the guard
      /* block Date.now() Math.random() */
      const doc = "never call Date.now() or Math.random() here";
      `,
      'server/src/engine/CommentOnly.test.ts'
    );
    expect(commentOnly.dateNowLines).toEqual([]);
    expect(commentOnly.mathRandomLines).toEqual([]);

    const templateInterp = analyzeTestSource(
      'const id = `hand-${Date.now()}`;',
      'server/src/engine/TemplateDate.test.ts'
    );
    expect(templateInterp.dateNowLines).toEqual([1]);

    // Template literal containing // (URL) must NOT blank ${Date.now()}.
    const templateUrl = analyzeTestSource(
      'const url = `https://example.com/${Date.now()}`;',
      'server/src/engine/TemplateUrl.test.ts'
    );
    expect(templateUrl.dateNowLines).toEqual([1]);

    // Template literal containing apostrophes must NOT blank ${Math.random()}.
    const templateQuotes = analyzeTestSource(
      "const msg = `it's ${Math.random()} and it's ok`;",
      'server/src/engine/TemplateQuotes.test.ts'
    );
    expect(templateQuotes.mathRandomLines).toEqual([1]);

    // Nested template literal with // and braces inside ${...}.
    const nestedTemplate = analyzeTestSource(
      'const s = `outer ${`https://x.test/${({ t: Date.now() }).t}`}`;',
      'server/src/engine/NestedTemplate.test.ts'
    );
    expect(nestedTemplate.dateNowLines).toEqual([1]);

    // Static prose inside template literal (no interpolation) must NOT false-positive.
    const templateProse = analyzeTestSource(
      'const err = `Date.now() failed and Math.random() failed`;',
      'server/src/engine/TemplateProse.test.ts'
    );
    expect(templateProse.dateNowLines).toEqual([]);
    expect(templateProse.mathRandomLines).toEqual([]);

    // Regex literal containing // or ' must NOT swallow subsequent calls.
    const afterRegex = analyzeTestSource(
      "const re = /https:\\/\\/example\\.com\\/'/;\nconst t = Date.now();",
      'server/src/engine/AfterRegex.test.ts'
    );
    expect(afterRegex.dateNowLines).toEqual([2]);
  });

  it('honors an explicit documented @determinism-exempt annotation', () => {
    const exempt = analyzeTestSource(
      `
      // @determinism-exempt: stress probe intentionally samples live clock
      const t = Date.now();
      const r = Math.random();
      `,
      'server/src/engine/ExplicitExempt.test.ts'
    );
    expect(exempt.exempt).toBe(true);
    expect(exempt.dateNowLines).toEqual([]);
    expect(exempt.mathRandomLines).toEqual([]);
  });

  it('enforces a strict count ratchet on grandfathered baseline entries (blocks growth and stale entries)', () => {
    const file = 'server/src/engine/Legacy.test.ts';
    const base = { files: { [file]: { dateNow: 1, mathRandom: 0 } } };

    // Exact match passes
    expect(evaluateDeterminism([analyzeTestSource('const a = Date.now();', file)], base)).toEqual(
      []
    );

    // Growing above baseline fails
    const grown = evaluateDeterminism(
      [analyzeTestSource('const a = Date.now();\nconst b = Date.now();', file)],
      base
    );
    expect(grown).toHaveLength(1);
    expect(grown[0].kind).toBe('baseline_exceeded');

    // Fixing without shrinking baseline fails (ratchet)
    const stale = evaluateDeterminism([analyzeTestSource('const a = 42;', file)], base);
    expect(stale).toHaveLength(1);
    expect(stale[0].kind).toBe('stale_baseline');

    // Deleted file left in baseline fails
    const missing = evaluateDeterminism([], base);
    expect(missing).toHaveLength(1);
    expect(missing[0].kind).toBe('missing_baseline_file');
  });

  it('refuses a fake clock that never sets a time: it starts at the real wall clock (2026-12-06 overnight break)', () => {
    // The shape that shipped in #12816: fake timers, no instant, code under
    // test that asks whether a horse is on shift. Green by day, red 23:00-09:00
    // Chicago, and every engine build failed prequalification overnight.
    const bare = analyzeTestSource(
      `
      afterEach(() => { vi.useRealTimers(); });
      it('rescues the lone human', async () => {
        vi.useFakeTimers();
        await vi.advanceTimersByTimeAsync(2000);
      });
      `,
      'server/src/engine/NewBareFakeClock.test.ts'
    );
    expect(bare.clockTimeSet).toBe(false);
    expect(bare.fakeClockLines).toEqual([4]);
    const violations = evaluateDeterminism([bare], { files: {} });
    expect(violations).toHaveLength(1);
    expect(violations[0].kind).toBe('new_unset_fake_clock');
    expect(violations[0].message).toContain('never sets a deterministic time');

    for (const pinned of [
      `afterEach(() => vi.useRealTimers()); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-06T18:00:00Z'));`,
      `afterEach(() => vi.useRealTimers()); vi.useFakeTimers({ now: new Date('2026-12-06T18:00:00Z') });`,
      `afterEach(() => vi.useRealTimers()); vi.useFakeTimers({ toFake: ['setTimeout'], now: 1_796_580_000_000 });`,
      `afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); }); vi.useFakeTimers(); vi.spyOn(Date, 'now').mockReturnValue(1_796_580_000_000);`,
      // ES6 shorthand `{ now }` must be accepted without false positives.
      `afterEach(() => vi.useRealTimers()); const now = Date.UTC(2026, 11, 11, 18, 0, 0); vi.useFakeTimers({ now, toFake: ['Date'] });`,
    ]) {
      const analysis = analyzeTestSource(pinned, 'server/src/engine/PinnedFakeClock.test.ts');
      expect(analysis.clockTimeSet, pinned).toBe(true);
      expect(analysis.fakeClockLines, pinned).toEqual([]);
      expect(evaluateDeterminism([analysis], { files: {} })).toEqual([]);
    }
  });

  it('ratchets grandfathered unset fake clocks: no growth, and a fixed file must leave the baseline', () => {
    const relPath = 'server/src/engine/OldBareFakeClock.test.ts';
    const two = analyzeTestSource(
      `afterEach(() => vi.useRealTimers());\nvi.useFakeTimers();\nvi.useFakeTimers();`,
      relPath
    );
    expect(two.fakeClockLines).toEqual([2, 3]);

    expect(
      evaluateDeterminism([two], {
        files: { [relPath]: { dateNow: 0, mathRandom: 0, fakeClock: 2 } },
      })
    ).toEqual([]);

    const grown = evaluateDeterminism([two], {
      files: { [relPath]: { dateNow: 0, mathRandom: 0, fakeClock: 1 } },
    });
    expect(grown.map((v: { kind: string }) => v.kind)).toEqual(['unset_fake_clock_exceeded']);

    const fixed = analyzeTestSource(
      `afterEach(() => vi.useRealTimers());\nvi.useFakeTimers({ now: 0 });`,
      relPath
    );
    const stale = evaluateDeterminism([fixed], {
      files: { [relPath]: { dateNow: 0, mathRandom: 0, fakeClock: 2 } },
    });
    expect(stale.map((v: { kind: string }) => v.kind)).toEqual(['stale_baseline']);
  });

  it('catches all 12 adversarial non-determinism bypasses, shouldAdvanceTime: true, and uncleaned fake timers/spies', () => {
    const checkFails = (src: string, expectedKind?: string) => {
      const a = analyzeTestSource(src, 'server/src/engine/Adversarial.test.ts');
      const v = evaluateDeterminism([a], { files: {} });
      expect(v.length, `expected violation for:\n${src}`).toBeGreaterThan(0);
      if (expectedKind) {
        expect(
          v.some((item: { kind: string }) => item.kind === expectedKind),
          `expected ${expectedKind}, got ${JSON.stringify(v)} for:\n${src}`
        ).toBe(true);
      }
      return { a, v };
    };

    // (1) new Date() with 0 args (while explicit fixed Date is allowed)
    checkFails(`const d = new Date();`, 'new_unpinned');
    expect(
      evaluateDeterminism(
        [
          analyzeTestSource(
            `const d = new Date('2026-12-11T18:00:00Z');`,
            'server/src/engine/Ok.test.ts'
          ),
        ],
        { files: {} }
      )
    ).toEqual([]);

    // (2) Destructured, bracketed, and bound Math.random
    checkFails(`const { random } = Math; const r = random();`, 'new_unpinned');
    checkFails(`const r = Math['random']();`, 'new_unpinned');
    checkFails(`const fn = Math.random.bind(Math);`, 'new_unpinned');

    // (3) crypto.randomUUID / randomInt / randomBytes (global and imported)
    checkFails(`const id = crypto.randomUUID();`, 'new_cryptoRandom');
    checkFails(
      `import { randomInt, randomBytes } from 'node:crypto'; randomInt(10); randomBytes(8);`,
      'new_cryptoRandom'
    );

    // (4) Real setTimeout(..., >0) sleep without fake timers
    checkFails(`await new Promise((r) => setTimeout(r, 50));`, 'new_realSleep');

    // (5) process.hrtime and process.hrtime.bigint()
    checkFails(`const t = process.hrtime();`, 'new_hrtime');
    checkFails(`const t = process.hrtime.bigint();`, 'new_hrtime');

    // (6) Fake clock pinned to live wall clock
    checkFails(
      `afterEach(() => vi.useRealTimers()); vi.useFakeTimers({ now: Date.now() });`,
      'new_unset_fake_clock'
    );
    checkFails(
      `afterEach(() => vi.useRealTimers()); vi.useFakeTimers(); vi.setSystemTime(new Date());`,
      'new_unset_fake_clock'
    );

    // (7) vi.spyOn(Date, 'now') in test 1 must NOT silence unpinned Date.now() in test 2
    checkFails(
      `
      afterEach(() => vi.restoreAllMocks());
      describe('scoped spies', () => {
        it('pins in test 1', () => {
          vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
          expect(Date.now()).toBe(1_700_000_000_000);
        });
        it('forgets to pin in test 2', () => {
          expect(Date.now()).toBeGreaterThan(0);
        });
      });
      `,
      'new_unpinned'
    );

    // (8) Aliased, destructured, and Reflect.apply Date.now
    checkFails(`const nowFn = Date.now; nowFn();`, 'new_unpinned');
    checkFails(`const { now } = Date; now();`, 'new_unpinned');
    checkFails(`Reflect.apply(Date.now, Date, []);`, 'new_unpinned');

    // (9) Second describe calling bare vi.useFakeTimers() must NOT be masked by first describe
    checkFails(
      `
      afterEach(() => vi.useRealTimers());
      describe('first', () => {
        beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 11, 18, 0, 0)); });
        it('ok', () => expect(Date.now()).toBeGreaterThan(0));
      });
      describe('second', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        it('bare fake clock', () => expect(Date.now()).toBeGreaterThan(0));
      });
      `,
      'new_unset_fake_clock'
    );

    // (10) Date['now'](), toLocaleString(), getTimezoneOffset()
    checkFails(`const t = Date['now']();`, 'new_unpinned');
    checkFails(`const s = new Date('2026-12-11T18:00:00Z').toLocaleString();`, 'new_unpinned');
    checkFails(`const tz = new Date('2026-12-11T18:00:00Z').getTimezoneOffset();`, 'new_unpinned');

    // (11) Bogus short @determinism-exempt reason (< 15 chars) must NOT exempt
    checkFails(`// @determinism-exempt: x\nconst t = Date.now();`, 'invalid_exempt');
    checkFails(`// @determinism-exempt: x\nconst t = Date.now();`, 'new_unpinned');

    // (12) globalThis.Date / globalThis['Date']
    checkFails(`const D = globalThis.Date;`, 'new_unpinned');
    checkFails(`const D = globalThis['Date'];`, 'new_unpinned');

    // shouldAdvanceTime: true is flagged as wall-clock dependent
    checkFails(
      `afterEach(() => vi.useRealTimers()); vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0), shouldAdvanceTime: true });`,
      'new_shouldAdvanceTime'
    );

    // Missing afterEach/afterAll/finally cleanup for fake timers and clock spies
    checkFails(
      `vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });`,
      'new_uncleanedTimers'
    );
    checkFails(`vi.spyOn(Date, 'now').mockReturnValue(123456);`, 'new_uncleanedTimers');

    // Escaped / globalThis.Math obfuscation must never bypass the token pre-filter
    checkFails(`const t = \\u0044ate.now();`, 'new_unpinned');
    checkFails(`const t = Date['\\x6eow']();`, 'new_unpinned');
    checkFails(`const M = globalThis.Math;`, 'new_unpinned');
  });

  it('passes cleanly on the real repository tree with zero violations', () => {
    const result = runCheck({ rootDir: ROOT });
    expect(result.scanned).toBeGreaterThan(2000);
    expect(result.violations).toEqual([]);
  }, 120_000);

  it('is wired into .github/workflows/ci.yml parallel invariant guards', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const guardsBlock =
      /- name: Invariant guards \(parallel\)[\s\S]*?<<'GUARDS'\n([\s\S]*?)\n\s*GUARDS\n/.exec(ci);
    expect(guardsBlock, 'Invariant guards (parallel) block missing in ci.yml').toBeTruthy();
    expect(guardsBlock![1]).toContain('node scripts/ci/check-server-test-determinism.mjs');
  });
});
