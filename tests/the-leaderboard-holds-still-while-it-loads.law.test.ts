import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { leaderboardMetricLabel, METRIC_OPTIONS } from '../src/utils/leaderboardMetrics';

/*
 * 2026-12-23. The redesigned leaderboard threw its controls down the page when
 * the players arrived, and on a wide screen carried the prizes more than a
 * thousand pixels below Your Standing. The rendered proof is in
 * tests/e2e/css/leaderboardLoadingLayoutCases.ts; these pin the causes, so a
 * change that removes one is refused in seconds.
 */
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const css = read('src/pages/LeaderboardPage.css').replace(/\/\*[\s\S]*?\*\//g, '');
const page = read('src/pages/LeaderboardPage.tsx');
const proof = read('tests/e2e/routes/leaderboard-console.spec.ts');

describe('the leaderboard holds still while it loads', () => {
  it('a loading board holds a screen of height', () => {
    expect(css).toMatch(/\.leaderboard-list > \.lb-loading \{[^}]*min-height: 100svh/);
  });

  it('an empty board on a phone does not pull the controls up under the thumb', () => {
    expect(css).toMatch(
      /@media \(max-width: 1023px\) \{\s*\.leaderboard-page \.leaderboard-list > \.empty-state \{[^}]*min-height: 60svh/
    );
  });

  it('the long board never stretches the row above the prizes', () => {
    const desktop = css.slice(css.indexOf('@media (min-width: 1024px)'));
    expect(desktop).toMatch(/\.lb-dashboard-grid \{[^}]*grid-template-rows: auto 1fr/);
  });

  it('every virtual list draws its rows on the first frame', () => {
    const lists = page.match(/<Virtuoso\b[\s\S]*?itemContent/g) || [];
    expect(lists).toHaveLength(2);
    for (const list of lists) expect(list).toContain('initialItemCount=');
  });

  it('a row keeps its margin inside its own measured item', () => {
    expect(css).toMatch(/\[data-item-index\] \{[^}]*display: flow-root/);
  });

  it('no club chosen is not an empty board until the club list has answered', () => {
    expect(page).toMatch(
      /if \(scope === 'my-clubs' && !selectedClubId\) setLoading\(clubsLoading\)/
    );
  });

  it('the live proof presses the button by the name the page gives it', () => {
    expect(proof).toContain("leaderboardMetricLabel('profit')");
    expect(proof).not.toContain("name: 'Profit'");
    expect(page).toContain("from '../utils/leaderboardMetrics'");
    expect(leaderboardMetricLabel('profit')).toBe('Net Profit');
  });
});
