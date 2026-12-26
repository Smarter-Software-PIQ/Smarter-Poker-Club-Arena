import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Permanent hardening guards for the Club Arena Leaderboard (Option #2 1:1
 * Pro Analytics & Standings). Each assertion pins a concrete failure mode
 * discovered and fixed across the v1-v4 passes so it cannot regress silently.
 */
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const page = read('src/pages/LeaderboardPage.tsx');
const css = read('src/pages/LeaderboardPage.css').replace(/\/\*[\s\S]*?\*\//g, '');
const icons = read('src/components/leaderboard/LeaderboardIcons.tsx');

describe('leaderboard 1:1 visual, UX, and mobile hardening', () => {
  it('keeps prize and rank-movement badges on the subline so mobile usernames never crush', () => {
    const sublineStart = page.indexOf('const renderRowContext =');
    const sublineEnd = page.indexOf('const rowKeyActivate =', sublineStart);
    const sublineBlock = page.slice(sublineStart, sublineEnd);
    expect(sublineBlock).toContain('renderPrizeBadge(entry)');
    expect(sublineBlock).toContain('renderChangeBadge(entry.change)');

    // Neither podium nor standard rows may stack prize/change inside .entry-value.
    const valueBlocks = [...page.matchAll(/<div className=\{`entry-value[\s\S]*?<\/div>/g)].map(
      (match) => match[0]
    );
    expect(valueBlocks.length).toBeGreaterThanOrEqual(2);
    for (const block of valueBlocks) {
      expect(block).not.toContain('renderPrizeBadge');
      expect(block).not.toContain('renderChangeBadge');
    }
  });

  it('hides the sticky mobile prize bar while the search input is focused', () => {
    expect(page).toContain('onFocus={() => setSearchFocused(true)}');
    expect(page).toContain('onBlur={() => setSearchFocused(false)}');
    expect(page).toMatch(/const showStickyPrizeBar =[\s\S]*!searchFocused/);
  });

  it('supports rank (#14) search, match count, and URL-synced period/metric deep links', () => {
    expect(page).toContain("normalizedSearch.replace(/^#/, '')");
    expect(page).toContain('lb-search-count');
    expect(page).toContain("params.get('period')");
    expect(page).toContain("params.get('metric')");
  });

  it('ties Your Standing progress to the real club prize bubble and draws a paid-zone cutoff', () => {
    expect(page).toContain('Prize Bubble');
    expect(page).toContain('lb-paid-cutoff');
    expect(page).toContain('Prize Cutoff');
    expect(page).toContain('jumpToMyRank');
    expect(page).toContain('shareMyStanding');
  });

  it('renders metallic shimmer skeletons while loading and pulses live value updates', () => {
    expect(page).toContain('renderLoadingSkeleton');
    expect(page).toContain('lb-skeleton-row');
    expect(page).toContain('is-value-pulsed');
    expect(css).toContain('@keyframes lb-shimmer-pulse');
    expect(css).toContain('@keyframes lb-row-value-pulse');
  });

  it('keeps owner Manage and Last Period quick actions inside the prize surfaces', () => {
    expect(page).toContain('Last Period');
    expect(page).toMatch(/canManagePrizes && settings[\s\S]*?Manage/);
  });

  it('preserves brushed-chrome title, chamfered HUD frame, sculpted wings, interactive sparkline, and sticky desktop sidebar', () => {
    expect(css).toContain('background-clip: text');
    expect(css).toContain('.lb-standing-frame');
    expect(css).toContain('clip-path: polygon(');
    expect(css).toContain('contain: layout style');
    expect(css).toMatch(/\.lb-sidebar-standing\s*\{[^}]*position:\s*sticky/);
    expect(icons).toContain('selectedDate');
    expect(icons).toContain('lb-spark-halo');
    expect(icons).toContain('lb-shield-wing');
  });
});
