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

  it('hides the sticky mobile prize bar and closes the drawer while the search input is focused', () => {
    expect(page).toMatch(
      /onFocus=\{\(\) => \{\s*setSearchFocused\(true\);\s*setPrizeDrawerOpen\(false\);/
    );
    expect(page).toContain('onBlur={() => setSearchFocused(false)}');
    expect(page).toMatch(/const showStickyPrizeBar =[\s\S]*!searchFocused/);
  });

  it('clears the sticky mobile prize dock when scrolling or focusing scope buttons, tabs, and metric pills', () => {
    expect(css).toMatch(
      /\.leaderboard-page\.has-sticky-prize-bar\s*:is\(\.scope-toggle button,\s*\[role='tab'\],\s*\.lb-metric-pills button\)\s*\{\s*scroll-margin-bottom:\s*calc\(var\(--bottom-nav-stack-base,\s*72px\)\s*\+\s*64px\)/
    );
  });

  it('supports rank (#14) search on both tabs, accurate match count, and full URL deep-link round-trip', () => {
    expect(page.match(/normalizedSearch\.replace\(\/\^#\/, ''\)/g)?.length).toBeGreaterThanOrEqual(
      2
    );
    expect(page).toContain('lb-search-count');
    expect(page).toContain('filteredTournamentStats.length');
    expect(page).toContain("params.get('scope') === 'global'");
    expect(page).toContain("params.set('scope', 'global')");
    expect(page).toContain("params.set('tab', 'tournaments')");
    expect(page).toContain("params.get('period')");
    expect(page).toContain("params.get('metric')");
  });

  it('keys live value-pulse tracking by board context so view switches never false-pulse rows', () => {
    expect(page).toContain('previousValuesContextRef');
    expect(page).toMatch(/previousValuesContextRef\.current !== contextKey/);
  });

  it('uses unique React useId SVG gradient IDs and resets sparkline selection on data change', () => {
    expect(icons).toContain('useId');
    expect(icons).not.toContain('id="lb-trophy-metal"');
    expect(icons).not.toContain('id="lb-prize-trophy-metal"');
    expect(icons).not.toContain('id="lb-spark-area"');
    expect(icons).toContain('r={9} fill="transparent"');
    expect(icons).toMatch(/setSelectedDate\(null\);\s*\}, \[points, dates\]\)/);
  });

  it('renders Paid Zone cutoff for Top 1, Top 2, Top 3, and Top 4+ prize plans', () => {
    expect(page).toMatch(/paidCutoffRank >= 1 &&\s*paidCutoffRank < 3/);
    expect(page).toContain('activePrizes.length === 3');
    expect(page).toContain('Prize Cutoff · Top {paidCutoffRank} Paid');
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

  it('preserves the VIP mast and steel standing card, sculpted wings, interactive sparkline, and sticky desktop sidebar', () => {
    const finish = read('src/styles/vipRewards.css');
    expect(page).toContain("import '../styles/vipRewards.css'");
    expect(page).toContain('leaderboard-page arena-workspace vip-rewards');
    expect(page).toMatch(
      /<ArenaWorkspaceHeader[\s\S]*?id="leaderboard-title"[\s\S]*?panoramaSrc=\{skyline\}/
    );
    expect(finish).toMatch(/\.arena-workspace-mast h1[^{]*\{[^}]*color: #f7fbff/);
    expect(css).toContain('.lb-standing-frame');
    expect(page).toContain('lb-standing-card lb-metallic-panel vip-panel');
    expect(css).toContain('.lb-standing-card.vip-panel');
    expect(finish).toMatch(
      /\.vip-panel,[^{]*\{[^}]*var\(--vip-rim\) border-box[^}]*border-radius: 14px/
    );
    expect(css).toContain('contain: layout style');
    expect(css).toMatch(/\.lb-sidebar-standing\s*\{[^}]*position:\s*sticky/);
    expect(icons).toContain('selectedDate');
    expect(icons).toContain('lb-spark-halo');
    expect(icons).toContain('lb-shield-wing');
  });
});
