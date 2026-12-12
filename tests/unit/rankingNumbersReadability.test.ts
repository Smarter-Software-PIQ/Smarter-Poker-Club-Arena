/**
 * RANKING CHIP COUNTS, BIG BLINDS AND ROW FIGURES STAY READABLE (2026-12-12)
 *
 * Source-level invariants paired with the real-browser Playwright measurements
 * in `tests/e2e/css/rankingNumbersReadabilityCases.ts`.
 *
 * Why this broke:
 *   1. `MttConsole.css` switched `.rk-panel` to `'DIN Condensed'` and scaled
 *      player names (`.rk-main .tl-name`) to 20px and `.rk-sub` to 14px in
 *      `'Arial Narrow'`, while hiding `.rk-nums` on registering tournaments.
 *   2. On running tournaments, `.rk-nums .tl-num` fell back to 14px desktop /
 *      13px mobile (`tournament-lobby-3d.css`) and `.rk-nums .rk-bb` (plus
 *      `.rk-delta` and `.rk-won`) fell back to `.tl-sub`'s 10px — all rendered
 *      in ultra-narrow `'DIN Condensed'`.
 *   3. `TournamentLobbySmarterDesign.css` set `.tl-sub { color: #9fbacc; }` at
 *      high specificity, flattening `.rk-delta--up` (cyan) and `.rk-delta--down`
 *      (refusal red).
 *   4. `HeroPin.css` and `WatchModal` left `.tl-num` / `.tl-sub` at the same
 *      13px/10px fallbacks.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) =>
  readFileSync(resolve(__dirname, '../../', p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const TOKENS = read('src/styles/tournament-lobby-3d.css');
const RANKING = read('src/components/tournament/details/RankingTab.css');
const RANKING_TSX = read('src/components/tournament/details/RankingTab.tsx');
const HERO = read('src/components/tournament/details/HeroPin.css');
const CONSOLE = read('src/components/lobby/MttConsole.css');
const SKIN = read('src/pages/tournament/TournamentLobbySmarterDesign.css');
const TABLES = read('src/components/tournament/details/TablesTab.css');
const UNIONS = read('src/components/tournament/details/UnionsTab.css');
const REWARDS = read('src/components/tournament/details/RewardsTab.css');
const ENTRIES = read('src/components/tournament/details/EntriesTab.css');
const RESULTS = read('src/pages/tournament/TournamentResultsPage.css');

describe('ranking chip counts and BB counts stay readable across themes', () => {
  it('declares shared ranking numeral tokens alongside the player sizing tokens', () => {
    expect(TOKENS).toMatch(/--tl-ranking-chips-size:\s*20px;/);
    expect(TOKENS).toMatch(/--tl-ranking-bb-size:\s*15px;/);
  });

  it('sizes row chip stacks, BB counts, deltas, Won labels, rank, table label and WatchModal in RankingTab.css', () => {
    expect(RANKING).toMatch(/\.rk-nums\s*\{[\s\S]*?min-width:\s*var\(--rk-nums-min-w,\s*76px\)/);
    expect(RANKING).toMatch(/\.rk-nums\s+\.tl-num\s*\{[\s\S]*?var\(--tl-ranking-chips-size/);
    expect(RANKING).toMatch(
      /\.rk-nums\s+\.rk-bb,\s*\.rk-nums\s+\.rk-delta,\s*\.rk-nums\s+\.rk-won\s*\{[\s\S]*?var\(--tl-ranking-bb-size/
    );
    expect(RANKING).toMatch(
      /\.rk-nums\s+\.rk-bb--short\s*\{[\s\S]*?color:\s*var\(--tl-danger-soft\)/
    );
    expect(RANKING).toMatch(/\.rk-table-number\s*\{[\s\S]*?'Arial Narrow'/);
    expect(RANKING).toMatch(/\.rk-ctrl-btn\s*\{[\s\S]*?min-height:\s*44px/);
    expect(RANKING).toMatch(/\.rk-meter\s+\.tl-meter__mark\s*\{[\s\S]*?width:\s*3px/);
    expect(RANKING).toMatch(
      /\.rk-modal__stack\s+\.tl-num\s*\{[\s\S]*?var\(--tl-ranking-chips-size/
    );
    expect(RANKING).toMatch(/\.rk-modal__stack\s+\.tl-sub\s*\{[\s\S]*?var\(--tl-ranking-bb-size/);
    // Rank and avatar tracks stay flexible so 3-4 digit ranks and 36px console avatars never clip.
    expect(RANKING).toMatch(
      /grid-template-columns:\s*minmax\(28px,\s*auto\)\s+auto\s+minmax\(0,\s*1fr\)\s+auto;/
    );
    expect(RANKING).toMatch(
      /grid-template-columns:\s*minmax\(22px,\s*auto\)\s+auto\s+minmax\(0,\s*1fr\)\s+auto;/
    );
    // Dense content-visibility threshold and intrinsic row size match the enlarged row geometry.
    expect(RANKING_TSX).toMatch(/const DENSE_FIELD = 100;/);
    expect(RANKING).toMatch(/contain-intrinsic-size:\s*auto 76px;/);
    expect(RANKING).toMatch(/contain-intrinsic-size:\s*auto 72px;/);
  });

  it('scales pinned HeroPin figures to the ranking chip token and keeps short-stack red tint', () => {
    expect(HERO).toMatch(/\.rk-hero__figure\s+\.tl-num\s*\{[\s\S]*?var\(--tl-ranking-chips-size/);
    expect(HERO).toMatch(
      /\.rk-hero__figure\s+\.rk-bb--short\s*\{[\s\S]*?color:\s*var\(--tl-danger-soft\)/
    );
  });

  it('prevents MttConsole.css from letting Ranking or sibling tab numerals fall back to DIN Condensed', () => {
    expect(CONSOLE).toMatch(
      /\.tournament-details\s+\.rk-row\s+\.rk-nums\s+\.tl-num\s*\{[\s\S]*?var\(--tl-ranking-chips-size\)/
    );
    expect(CONSOLE).toMatch(
      /\.tournament-details\s+\.rk-row\s+\.rk-nums\s+\.rk-bb,[\s\S]*?\.rk-delta,[\s\S]*?\.rk-won\s*\{[\s\S]*?var\(--tl-ranking-bb-size\)/
    );
    expect(CONSOLE).toMatch(
      /\.tournament-details\s+\.un-player\s+\.tl-sub\s*\{[\s\S]*?'Arial Narrow'/
    );
    expect(CONSOLE).toMatch(
      /\.tournament-details\s+\.rw-row\s+\.rw-prize\s*\{[\s\S]*?'Arial Narrow'/
    );
    expect(CONSOLE).toMatch(
      /\.tournament-details\s+\.tt-row\s+\.tt-figvalue\s*\{[\s\S]*?'Arial Narrow'/
    );
    expect(CONSOLE).toMatch(
      /\.tournament-details\s+\.et-row\s+\.et-marks\s+\.tl-badge\s*\{[\s\S]*?'Arial Narrow'/
    );
  });

  it('preserves sibling tab and TournamentResultsPage readability and box-sizing containment', () => {
    expect(TABLES).toMatch(/\.tt-row\s*\{[\s\S]*?box-sizing:\s*border-box/);
    expect(TABLES).toMatch(/\.tt-figvalue\s*\{[\s\S]*?17px/);
    expect(UNIONS).toMatch(/\.un-player\s*\{[\s\S]*?box-sizing:\s*border-box/);
    expect(UNIONS).toMatch(/\.un-player__id\s+\.tl-sub\s*\{[\s\S]*?var\(--tl-player-detail-size/);
    expect(REWARDS).toMatch(/\.rw-row\s*\{[\s\S]*?box-sizing:\s*border-box/);
    expect(REWARDS).toMatch(/\.rw-row__mid\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
    expect(REWARDS).toMatch(/\.rw-row__mid:has\(\.rw-who\)\s*\{[\s\S]*?flex-direction:\s*column/);
    expect(REWARDS).toMatch(/\.rw-prize\s*\{[\s\S]*?19px/);
    expect(ENTRIES).toMatch(/\.et-row\s*\{[\s\S]*?box-sizing:\s*border-box/);
    expect(ENTRIES).toMatch(/grid-template-columns:\s*minmax\(34px,\s*auto\)/);
    expect(RESULTS).toMatch(/\.tr-standing-row\s*\{[\s\S]*?14px/);
    expect(RESULTS).toMatch(/\.tr-event__pool\s*\{[\s\S]*?18px/);
  });

  it('preserves BB contrast, short-stack tint, rank movement colours and 44px controls inside #SmarterDesign', () => {
    const flat = SKIN.replace(/\s+/g, ' ');
    expect(flat).toMatch(/\.details-content \.rk-nums \.rk-bb \{[^}]*color: #c2dced;/);
    expect(flat).toMatch(/\.details-content \.rk-nums \.rk-bb--short/);
    expect(flat).toMatch(/\.details-content \.rk-nums \.rk-delta--up \{[^}]*color: #74dfff;/);
    expect(flat).toMatch(/\.details-content \.rk-nums \.rk-delta--down \{[^}]*color: #ffb4b4;/);
    expect(flat).toMatch(/\.details-content \.rk-rank \.rk-rank__move--up \{[^}]*color: #74dfff;/);
    expect(flat).toMatch(
      /\.details-content \.rk-rank \.rk-rank__move--down \{[^}]*color: #ffb4b4;/
    );
    expect(flat).toMatch(/\.details-content \.rk-ctrl-btn,[\s\S]*?min-height: 44px;/);
  });
});
