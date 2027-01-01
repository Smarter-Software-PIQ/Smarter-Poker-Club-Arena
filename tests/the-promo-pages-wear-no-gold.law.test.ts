import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Dan, 2026-12-17: "we don't use yellow anywhere on smarter.poker". The pages
 * the Promotions cards open, the counters on the Club Operations bar and the
 * tournament lobby (its Final Table frame was gold until 2027-01-01) are read
 * by hue, so gold cannot return under a colour code nobody listed.
 */
const FILES = [
  'src/components/navigation/ClubOperationsRail.module.css',
  'src/components/ops/ArenaOps.css',
  'src/components/social/ReferralModal.css',
  'src/components/achievements/AchievementBadge.module.css',
  'src/components/achievements/AchievementBadge.tsx',
  'src/components/achievements/AchievementShareCard.tsx',
  'src/components/challenges/CasinoControlIcon.module.css',
  'src/components/member-rewards/memberRewards.css',
  'src/components/member-rewards/memberRewardsArena.css',
  'src/components/member-rewards/RewardStage.css',
  'src/components/lobby/ClubPromotions.css',
  'src/components/lobby/MicroTasksGuide.css',
  'src/components/lobby/EasyTaskOffer.css',
  'src/pages/PromotionsPage.css',
  'src/pages/AchievementsPage.css',
  'src/pages/BankrollChallengePage.css',
  'src/pages/DailyBonusPage.css',
  'src/pages/RakebackPage.css',
  'src/pages/tournament/TournamentLobbyPage.module.css',
  'src/pages/tournament/TournamentStartHere.css',
  'src/components/tournament/UpNextEvents.css',
];
const COLOUR = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/gi;

function channels(match: RegExpMatchArray): number[] {
  const hex = match[1]?.length < 6 ? [...match[1]].map((d) => d + d).join('') : match[1];
  return hex
    ? [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16))
    : [match[2], match[3], match[4]].map(Number);
}
const isGreen = (match: RegExpMatchArray) => {
  const [red, green, blue] = channels(match);
  return green > red * 1.12 && green > blue * 1.12;
};

function isGold(match: RegExpMatchArray): boolean {
  const [red, green, blue] = channels(match);
  const spread = red - Math.min(green, blue);
  if (red === 0 || red < green || red < blue || spread / red <= 0.12) return false;
  const hue = 60 * ((green - blue) / spread);
  return hue >= 35 && hue <= 70;
}
const golds = (source: string) => [...source.matchAll(COLOUR)].filter(isGold).map((m) => m[0]);

describe('the promo pages wear no gold', () => {
  it('knows gold from red, green and blue', () => {
    expect(golds('#ffd700 #ffd36b #fbbf24 rgb(255 184 0 / 18%)')).toHaveLength(4);
    expect(golds('#74dfff #f02849 #35d95a #f1f5fc #fff')).toEqual([]);
  });
  it.each(FILES)('%s', (file) => {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    expect(golds(source)).toEqual([]);
    expect(source).not.toMatch(/var\(--realism-gold/);
    // The console's gold ink is asked for by name, so no hex shows it.
    if (file.endsWith('.tsx'))
      expect(source).not.toMatch(/sc-ink--gold|(?:pill|ink|pillInk)[:=]\s*["']gold["']/);
  });
  it('draws club offers with chrome icons, not the gold throwables', () => {
    expect(readFileSync(join(process.cwd(), 'src/pages/PromotionsPage.tsx'), 'utf8')).not.toContain(
      'ThrowableImage'
    );
  });
  // docs/SMARTERDESIGN-TABLE-PALETTE.md: green is for a real success, never decoration.
  it('keeps green on the task pages for a payment that came and a request that was sent', () => {
    const green = ['ClubPromotions', 'MicroTasksGuide', 'EasyTaskOffer'].flatMap((name) => {
      const css = readFileSync(join(process.cwd(), `src/components/lobby/${name}.css`), 'utf8');
      return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, , body]) => [...body.matchAll(COLOUR)].some(isGreen))
        .map(([, selector]) => selector.replace(/\/\*[\s\S]*?\*\//g, '').trim());
    });
    expect(green).toEqual([
      '.micro-task-post-credit-toast',
      '.micro-task-post-credit-toast__head strong',
      '.micro-task-milestone__paid',
      '.micro-task-milestone--paid .micro-task-milestone__label > span:last-child',
      ".micro-stage[data-stage='paid'] b",
      '.arena-workspace .micro-help__said',
    ]);
  });
});
