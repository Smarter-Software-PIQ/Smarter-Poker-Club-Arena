/**
 * LAW: THE CHIPS HOLD STILL ON THE FELT (Dan 2026-12-18).
 *
 * "THE CHIPS MOVE BACK AND FORTH WHEN THEY ARE PUT IN THE POT, INSTEAD OF
 * BEING 100% AND ALWAYS FIXED, AND SOMETIMES THEY EVEN SUPER GLITCH WHERE THEY
 * MOVE BACK AND FORTH REALL FAST."
 *
 * Three causes, all on one recording of one hand, each pinned here:
 *
 *  1. Under Reduce Motion a universal rule gave every element a 1ms transition
 *     on every property. The layout moved a bet, measured it, and read the spot
 *     it was leaving, so every pass undid the one before, and each transition
 *     ending asked for another pass.
 *  2. The pot in the middle was the snapshot's pot less the felt's bets. The
 *     two arrive separately, so it fell to 0 on an all-in and bounced on a new
 *     street.
 *  3. A bet's amount stayed printed on the felt while its chips swept away.
 *
 * The drawn result is proved in Chromium and in the iPhone's WebKit by
 * tests/e2e/css/the-chips-hold-still-on-the-felt.spec.ts.
 */
import { act, render } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PotDisplay } from '../src/components/table/PotDisplay';
import {
  SWEEP_ARM_MS,
  nextCollectedPot,
  type CollectedPotInput,
  type CollectedPotState,
} from '../src/hooks/useCollectedPot';

const read = (file: string) => readFileSync(file, 'utf8');
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const sheets = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.css'))
  .map((file) => join('src', file));

/** Innermost `selector { declarations }` pairs, at-rules included or not. */
const rules = (css: string) =>
  [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim().replace(/\s+/g, ' '),
    body: m[2],
  }));

/** A bare `*` as the subject: `*`, `.page *`, `*:not(...)::before`. */
const isUniversal = (selector: string) =>
  selector
    .replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')
    .split(',')
    .some((part) => /(?:^|[\s>+~])\*(?:::?[\w-]+)*$/.test(part.trim()));

const milliseconds = (value: string) =>
  [...value.matchAll(/(-?\d*\.?\d+)(ms|s)\b/g)].map(
    (m) => Number(m[1]) * (m[2] === 's' ? 1000 : 1)
  );

describe('LAW: no rule gives every element a transition', () => {
  it('reads selectors the way the cascade does', () => {
    expect(isUniversal("*:not([data-motion='keep']):not([data-motion='keep'] *)")).toBe(true);
    expect(isUniversal('.table-page *::before')).toBe(true);
    expect(isUniversal('.page, .page *')).toBe(true);
    expect(isUniversal('.seat:not(.seat--hero *) .seat__info')).toBe(false);
    expect(sheets.length).toBeGreaterThan(200);
  });

  it('a universal transition-duration is exactly 0, in every stylesheet', () => {
    /* transition-property defaults to `all`, so 1ms here is not "almost no
       motion". It is a transition on every property of every element, which is
       what made the bets flip. It was in fifteen stylesheets. */
    const broken = sheets.flatMap((file) =>
      rules(read(file))
        .filter((rule) => isUniversal(rule.selector))
        .flatMap((rule) =>
          [...rule.body.matchAll(/transition-(?:duration|delay)\s*:\s*([^;]+)/g)]
            .filter((m) => milliseconds(m[1]).some((ms) => ms !== 0))
            .map((m) => `${file}: ${rule.selector.slice(0, 80)} { ${m[0].trim()} }`)
        )
    );
    expect(broken).toEqual([]);
  });

  it('the table page, which out-ranks the global rule, carries the same 0s', () => {
    const table = rules(read('src/pages/TablePage.css')).find(
      (rule) =>
        rule.selector.startsWith('.table-page *:not(') && /transition-duration/.test(rule.body)
    );
    expect(table?.body).toMatch(/transition-duration:\s*0s\s*!important/);
    expect(table?.body).toMatch(/transition-delay:\s*0s\s*!important/);
  });

  it('a bet never transitions, in any motion setting', () => {
    const own = rules(read('src/components/table/SeatSlot.css')).find(
      (rule) => rule.selector === '.seat__wager-group, .seat__bet-chips'
    );
    expect(own?.body).toMatch(/transition:\s*none/);
    const moving = sheets.flatMap((file) =>
      rules(read(file))
        .filter((rule) =>
          /\.seat__(?:bet-chips|wager-group)(?![\w-])[^\s>+~,]*(?:,|$)/.test(rule.selector)
        )
        .filter((rule) => /transition(?:-property)?\s*:(?!\s*none)/.test(rule.body))
        .map((rule) => `${file}: ${rule.selector.slice(0, 80)}`)
    );
    expect(moving).toEqual([]);
  });

  it('the browser proof runs in CI, in Chromium and in WebKit', () => {
    const spec = 'the-chips-hold-still-on-the-felt';
    expect(read('.github/workflows/ci.yml')).toContain(`tests/e2e/css/${spec}.spec.ts`);
    const webkit = /name: 'webkit-footer'[\s\S]*?testMatch:\s*\/(.+)\/,/.exec(
      read('playwright.config.ts')
    );
    expect(webkit?.[1]).toContain(spec);
    expect(read(`tests/e2e/css/${spec}.spec.ts`)).toContain("['reduce', 'no-preference']");
  });
});

describe('LAW: the pot and the bets taken off it come from one snapshot', () => {
  const page = read('src/pages/TablePage.tsx');

  it('the pill is never fed the bets on the felt', () => {
    const pill = page.slice(
      page.indexOf('<PotDisplay'),
      page.indexOf('handNumber={tableState', page.indexOf('<PotDisplay'))
    );
    expect(pill).toContain('streetBets={potShipView ? 0 : tableState.potStreetBets}');
    expect(pill).toContain('sweeping={collectingChipSeats.some(Boolean)}');
    expect(pill).not.toContain('lastBetAmounts');
  });

  it('every write of the pot writes its bets beside it', () => {
    for (const write of ['pot: mapped.pot,', 'pot: syncData.pot || 0,', 'pot: 0,']) {
      const at = [...page.matchAll(new RegExp(`^\\s+${write.replace(/[.|]/g, '\\$&')}$`, 'gm'))];
      expect(at.length, write).toBeGreaterThan(0);
      for (const m of at)
        expect(page.slice(m.index! + m[0].length).trimStart(), write).toMatch(/^potStreetBets: /);
    }
  });
});

describe('LAW: the pot in the middle only grows when chips reach it', () => {
  const run = (steps: Partial<CollectedPotInput>[]) => {
    let input: CollectedPotInput = { hand: 1, middle: 0, bets: 0, sweeping: false, pushing: false };
    let state: CollectedPotState = { hand: 1, shown: 0, bets: 0, sweeping: false, hold: 'none' };
    return steps.map((step) => {
      input = { ...input, ...step };
      // React may render a commit twice: the second must change nothing.
      state = nextCollectedPot(state, input);
      expect(nextCollectedPot(state, input)).toEqual(state);
      return state.shown;
    });
  };

  it('the river on the recording: 865 holds through the sweep, then 1,821', () => {
    expect(
      run([
        { middle: 865, bets: 478 },
        { middle: 1821, bets: 0 }, // the closing snapshot, before its sweep
        { sweeping: true },
        { sweeping: false },
      ])
    ).toEqual([865, 865, 865, 1821]);
  });

  it('a sweep that started first still holds the pot', () => {
    expect(
      run([
        { middle: 865, bets: 478 },
        { sweeping: true },
        { middle: 1821, bets: 0 },
        { sweeping: false },
      ])
    ).toEqual([865, 865, 865, 1821]);
  });

  it('a push, a new hand, a fall and an ante all apply at once', () => {
    const before = { middle: 865, bets: 478 };
    expect(run([before, { middle: 1821, bets: 0, pushing: true }])).toEqual([865, 1821]);
    expect(run([before, { middle: 900, bets: 0, hand: 2 }])).toEqual([865, 900]);
    expect(run([before, { middle: 0, bets: 0 }])).toEqual([865, 0]);
    expect(run([{ middle: 0 }, { middle: 450 }])).toEqual([0, 450]);
  });
});

describe('the pill on the felt', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const label = (root: HTMLElement) =>
    root.querySelector('.pot-display')!.getAttribute('aria-label')!.split(',  ')[0];

  it('an all-in leaves the pot and its chips exactly where they were', () => {
    const { container, rerender } = render(
      <PotDisplay mainPot={2544} streetBets={723} sweeping={false} handNumber={9} bigBlind={50} />
    );
    const chips = container.querySelector('.pot-display__pile')!;
    expect(label(container)).toContain('Pot: 1,821');
    // The next snapshot brings the all-in and the pot that contains it.
    rerender(
      <PotDisplay mainPot={4671} streetBets={2850} sweeping={false} handNumber={9} bigBlind={50} />
    );
    expect(label(container)).toContain('Pot: 1,821');
    expect(container.querySelector('.pot-display__pile')).toBe(chips);
  });

  it('a sweep that never comes cannot hold the pot', () => {
    const { container, rerender } = render(
      <PotDisplay mainPot={1343} streetBets={478} sweeping={false} handNumber={9} bigBlind={50} />
    );
    rerender(
      <PotDisplay mainPot={1821} streetBets={0} sweeping={false} handNumber={9} bigBlind={50} />
    );
    expect(label(container)).toContain('Pot: 865');
    act(() => {
      vi.advanceTimersByTime(SWEEP_ARM_MS);
    });
    expect(label(container)).toContain('Pot: 1,821');
  });

  it('a bet takes its amount with it when it sweeps in', () => {
    const own = rules(read('src/components/table/ChipPhysics.css')).find(
      (rule) => rule.selector === '.cp--collect .cp-amount'
    );
    expect(own?.body).toMatch(/visibility:\s*hidden/);
  });
});
