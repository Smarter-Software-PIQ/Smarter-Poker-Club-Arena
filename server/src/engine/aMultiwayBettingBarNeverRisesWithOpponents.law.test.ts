/**
 * LAW: A MULTIWAY BETTING BAR NEVER RISES WITH THE NUMBER OF OPPONENTS WITHOUT A PRICED REASON (2026-12-22).
 *
 * `equity` in `decidePostflop` is measured against up to four opponents, so a fair share falls from 0.50 heads-up to
 * 0.33 three ways. On 2026-08-30 every value bar was moved to that scale (`multiwayValueBar`, HorseEval.ts). On
 * 2026-10-25 the V58 low-stack bet arrived with a raw `0.45 + mw * 0.5`: 0.45 heads-up, 0.465 three ways. Nothing
 * failed, and in multiway tournament pots Horses checked hands that were well ahead of their share.
 *
 *  1. The scale itself: `multiwayValueBar` plus its 0.03 per opponent never rises from one to four opponents.
 *  2. Source census: every equity comparison that reads the opponent count is on that scale, or is named below with the
 *     reason it is tolerated. The list only shrinks.
 *  3. A priced answer counts too: the lowest equity at which an option's price bets must not rise with opponents. The
 *     one known to rise may exist only while its option is default OFF.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { multiwayValueBar } from './HorseEval.js';
import { priceHoldemTournamentLowSprDecision } from './HorseHoldemTournamentAggressionPriced.js';
import {
  OPTION_SWITCH_RELEASE_DEFAULT_OFF,
  OPTION_SWITCH_RELEASE_DEFAULT_ON,
} from './HorseOptionSwitch.js';

/** Raw bars that read the opponent count, with how many times each appears. Remove an entry when its site is priced. */
const TOLERATED: Readonly<Record<string, { count: number; why: string }>> = {
  'equity >= 0.45 + Math.max(0, mw) * 0.5': {
    count: 1,
    why: 'V58 low-stack bet (tournaments): KNOWN DEFECT, waits for its priced successor',
  },
  'equity < 0.62 + mw': {
    count: 4,
    why: 'three are heads-up only; the river thin-value frequency is reached multiway: KNOWN DEFECT',
  },
  'equity >= 0.7 + mw': { count: 2, why: 'river lead, heads-up only (leadValueSpot)' },
  'eq15 < 0.42 + mw + dominationPenalty * 0.5': {
    count: 1,
    why: 'facing a bet, not a betting bar',
  },
  'eq15 >= Math.max(required, 0.42 + mw + dominationPenalty * 0.5)': {
    count: 1,
    why: 'facing a bet, not a betting bar',
  },
};

/** Code only: comments out, line count kept. */
function codeOf(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

/** Every `equity <op> <expression>` whose expression reads the opponent count, whitespace squashed. */
function opponentCountBars(source: string): string[] {
  const t = codeOf(source);
  const out: string[] = [];
  for (const m of t.matchAll(/\b(equity|eq15)\s*(>=|<=|>|<)\s*/g)) {
    let depth = 0;
    let j = m.index + m[0].length;
    const from = j;
    for (; j < t.length; j++) {
      const c = t[j]!;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) {
        if (depth === 0) break;
        depth--;
      } else if (
        depth === 0 &&
        (t.startsWith('&&', j) || t.startsWith('||', j) || ';?,'.includes(c))
      )
        break;
    }
    const bar = t.slice(from, j).replace(/\s+/g, ' ').trim();
    if (/\b(mw|oppCount|opponents\.length)\b/.test(bar)) out.push(`${m[1]} ${m[2]} ${bar}`);
  }
  return out;
}

const onTheScale = (bar: string): boolean =>
  /multiwayValueBar\([^)]*\b(oppCount|opponents\.length)(, equityScale)?\)/.test(bar) ||
  /multiwayRiverAirBar\(/.test(bar);

describe('a multiway betting bar never rises with the number of opponents', () => {
  it('the shared scale falls from one to four opponents, its multiway step included', () => {
    for (let bar = 0.4; bar <= 0.9; bar += 0.01) {
      for (let n = 2; n <= 4; n++) {
        const now = multiwayValueBar(bar, n) + 0.03 * (n - 1);
        const before = multiwayValueBar(bar, n - 1) + 0.03 * (n - 2);
        expect(now, `bar ${bar.toFixed(2)} at ${n} opponents`).toBeLessThanOrEqual(before);
      }
    }
  });

  it('every equity bar that reads the opponent count is on that scale or is a named, counted exception', () => {
    const source = readFileSync(fileURLToPath(new URL('./HorseLogic.ts', import.meta.url)), 'utf8');
    const bars = opponentCountBars(source);
    expect(bars.filter(onTheScale).length).toBeGreaterThanOrEqual(5);
    const raw: Record<string, number> = {};
    for (const bar of bars) if (!onTheScale(bar)) raw[bar] = (raw[bar] ?? 0) + 1;
    expect(raw).toEqual(
      Object.fromEntries(Object.entries(TOLERATED).map(([bar, { count }]) => [bar, count]))
    );
  });

  it('the census sees a raw bar that is added, however it is laid out', () => {
    expect(
      opponentCountBars('if (ok && equity >=\n  0.5 + // note\n  mw && x) {}').filter(
        (b) => !onTheScale(b)
      )
    ).toEqual(['equity >= 0.5 + mw']);
    expect(
      opponentCountBars('equity >= multiwayValueBar(0.5, oppCount) + mw;').every(onTheScale)
    ).toBe(true);
  });

  it('a price whose lowest betting equity rises with opponents stays default OFF', () => {
    const lowestBet = (oppCount: number): number => {
      for (let equity = 0.02; equity < 1; equity += 0.005) {
        const v = priceHoldemTournamentLowSprDecision({
          street: 'turn',
          equity,
          cat: 1,
          pot: 10,
          heroStack: 6,
          effBehind: 6,
          minBet: 1,
          inPosition: true,
          hasInitiative: true,
          oppCount,
          wetness: 0.35,
          texture: 'unpaired_nonmono',
          drawsLive: false,
          icmRisk: 0,
          bubblePressure: 0,
          ownBountyScale: 1,
        });
        if (v.action !== 'check') return equity;
      }
      return 1;
    };
    if (lowestBet(2) > lowestBet(1)) {
      expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain('holdemTournamentAggressionIsPriced');
      expect(OPTION_SWITCH_RELEASE_DEFAULT_ON).not.toContain('holdemTournamentAggressionIsPriced');
    }
  });
});
