// Nine visible trophies had a definition, a browser handler and passing mock tests, and
// nothing in the app called the handler: nobody ever gained a step (December 30, 2026).
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ACHIEVEMENTS } from '../src/services/AchievementService';

const migration = readFileSync(
  'supabase/migrations/20261230231847_nine_trophies_record_from_the_servers_own_figures.sql',
  'utf8'
);
const counted = [
  ...migration.matchAll(/\('([a-z0-9_]+)',(?:friends|clubs|profit|pot|won|top3|played)\)/g),
]
  .map((m) => m[1])
  .sort();
const elsewhere = [
  /^hands_/, // AchievementTriggerService.onHandComplete, called by the table
  /^wins_/,
  /^streak_/, // fn_achievement_record_login
  /^(royal_flush|straight_flush|quads)$/, // the engine's hand record
];

it('every trophy a player can see is recorded by something that runs', () => {
  const orphans = ACHIEVEMENTS.filter(
    (a) => !a.hidden && !counted.includes(a.id) && !elsewhere.some((rule) => rule.test(a.id))
  ).map((a) => a.id);
  expect(orphans).toEqual([]);
});
it('the server counts nine, a browser cannot write them and none pays', () => {
  const named =
    migration.match(/SET evidence='server_record'\s+WHERE id IN \(([^)]*)\)/)?.[1] ?? '';
  expect([...named.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(counted);
  expect(counted).toHaveLength(9);
  for (const id of counted) {
    const trophy = ACHIEVEMENTS.find((a) => a.id === id);
    expect(trophy?.serverProved, id).toBe(true);
    expect(trophy?.diamondReward, id).toBe(0);
  }
});
it('the page asks the server before it reads, once a visit', () => {
  const page = readFileSync('src/pages/AchievementsPage.tsx', 'utf8');
  expect(page.indexOf('syncServerRecords()')).toBeGreaterThan(0);
  expect(page.indexOf('syncServerRecords()')).toBeLessThan(
    page.indexOf('getUserAchievements(userId')
  );
  expect(page).toContain('syncedOwner.current !== userId');
});
