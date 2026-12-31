/**
 * A PRIZE POOL IS WHOLE NUMBERS, AND A NUMBER IS NEVER STACKED
 * (Dan 2026-12-30, binding).
 *
 * Verbatim: "prize pool can never be displayed with a .50 at the end. ONLY USE
 * WHOLE NUMBERS, AND NUMBERS CAN NEVER BE STACKED LIKE THIS EVER!" Reported off
 * the Nightly 35K break card, which printed "65,152." with "50" beneath it.
 *
 * Every screen prints a pool through wholePrizePool. Payouts keep their two
 * decimals (payouts-always-show-two-decimal-places.law.test.ts) and no stored
 * amount or calculation changes.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { wholePrizePool } from '../src/utils/tournamentPrizeFunding';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(path);
  }
  return out;
}

const rule = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
};

describe('a prize pool is whole numbers', () => {
  it('drops the cents, never rounds up and never prints a bad figure', () => {
    expect(wholePrizePool(65152.5)).toBe(65152);
    expect(wholePrizePool('65152.99')).toBe(65152);
    expect(wholePrizePool(1656)).toBe(1656);
    // Float drift just under a whole chip is that whole chip.
    expect(wholePrizePool(4.35 * 100)).toBe(435);
    expect(wholePrizePool(null)).toBe(0);
    expect(wholePrizePool(Number.NaN)).toBe(0);
    expect(wholePrizePool(-5)).toBe(0);
  });

  it('no screen formats a raw prize pool', () => {
    const raw =
      /(?:formatStack|formatAmount|formatCount|formatChips|fmtChips|compactChips|chipsCompact|exactChips|number\.format|Math\.round)\(\s*(?:displayTotalPool\(|effectivePrizePool\(|(?:[\w?]+\.)*(?:prize_pool|prizePool|spinPrizePool|totalPrizePool|finishedPool)\b(?!\s*\/))/g;
    const offenders = sources(join(ROOT, 'src')).flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(raw)].map(
        (match) => `${relative(ROOT, path)}: ${match[0].replace(/\s+/g, ' ')}`
      )
    );
    // The break card's own `prizePool` is already whole where it is computed.
    expect(offenders).toEqual([
      'src/components/table/TournamentBreakScreen.tsx: formatStack(prizePool',
    ]);
    expect(read('src/components/table/TournamentBreakScreen.tsx')).toContain(
      'const prizePool = wholePrizePool(rawPrizePool);'
    );
  });
});

describe('a break card number is never stacked', () => {
  const css = read('src/components/table/TournamentBreakScreen.css');

  it('keeps every figure on one line and sizes the row by its longest one', () => {
    for (const selector of ['.break-screen__stat-value', '.break-screen__blind-value']) {
      expect(rule(css, selector)).toContain('white-space: nowrap');
      expect(rule(css, selector)).toContain('--figure-chars');
      expect(rule(css, selector)).not.toMatch(/overflow-wrap|word-break/);
    }
    expect(rule(css, '.break-screen__leader-stack')).toContain('white-space: nowrap');
    const card = read('src/components/table/TournamentBreakScreen.tsx');
    expect(card).toContain('style={longestFigure(...statFigures)}');
    expect(card).toContain('style={longestFigure(...addOnFigures)}');
    expect(card).toContain('style={longestFigure(blindFigure)}');
  });

  it('lets no lobby pool figure break inside the number', () => {
    expect(
      rule(read('src/components/lobby/MttSurfaces.css'), '.console-lobby .console-ledger dd')
    ).not.toContain('anywhere');
    expect(
      rule(
        read('src/components/lobby/GameLobbyPanel.css'),
        '.glp:not(.glp--cash) .glp__grid dd.glp__mono'
      )
    ).toContain('overflow-wrap: normal');
  });
});
