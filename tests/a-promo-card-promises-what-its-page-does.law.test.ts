/**
 * Dan, 2026-12-24, on the audit of the pages behind the promotion cards. The
 * Daily Bonus card sold chests and a bonus spin from a program members no
 * longer see, Weekly Rakeback asked players to claim what the Monday job pays
 * by itself, and Club Trivia called its five minute start a five minute game.
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const cards = readFileSync('src/components/lobby/ClubPromotions.tsx', 'utf8').replace(/\s+/g, ' ');
const card = (key: string) => cards.match(new RegExp(`key="${key}".*?</(?:button|a)>`))?.[0] ?? '';

it('sells the check-in members get', () => {
  expect(card('daily_bonus')).toContain('Daily Check-In');
  expect(card('daily_bonus')).not.toMatch(/Spin/);
  // The manual 30-day calendar (2026-12-29) has a claim button and, since the
  // Day 3 chest (2026-12-31), six chests. The card
  // may name them only while the page members open still has them.
  expect(card('daily_bonus')).toContain('Six Mystery Chests In A 30-Day Collection');
  const calendar = readFileSync('src/components/member-rewards/RewardCalendar.tsx', 'utf8');
  const chests = calendar.match(/const chests[^{]*\{([^}]*)\}/)?.[1] ?? '';
  expect([...chests.matchAll(/^\s*(\d+):/gm)].map((m) => Number(m[1]))).toEqual([
    3, 7, 14, 21, 28, 30,
  ]);
  expect(readFileSync('src/components/member-rewards/MemberRewardCard.tsx', 'utf8')).toContain(
    'Claim Today’s Reward'
  );
  // If the check-in stops being what /bonuses shows members, this card must change with it.
  expect(existsSync('src/pages/DailyBonusPage.tsx')).toBe(true);
});

it('never asks a player to claim rakeback that is paid by itself', () => {
  expect(card('rakeback')).toContain('Paid Automatically Every Monday');
  expect(card('rakeback')).not.toMatch(/Claim/);
});

it('says nothing about how long a trivia game lasts', () => {
  expect(card('trivia')).toContain('Free To Enter');
  expect(card('trivia')).not.toMatch(/Minute/);
});

it('says only some badges pay', () => {
  expect(card('achievements')).toContain('Select Badges Pay Diamonds');
});

it('re-reads the tasks alone while a task is waited on, not the whole page', () => {
  expect(cards).toContain('onRefresh={reloadTasks}');
});
