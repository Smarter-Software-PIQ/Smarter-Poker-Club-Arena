/**
 * LAW - A union leaderboard's prizes go to real players, in one place, once.
 *
 * What broke before it, all found by reading the payout path on 2026-12-30:
 *   - the prize went to the wallet with the most chips, which could be at a
 *     club outside the union, because the credit door ignored the board;
 *   - a failed payout was written to a table nobody read and was not tried
 *     again for a week, because its cron runs once, on Monday;
 *   - a winner was never told, and an account under review was paid first.
 * scripts/ci/test-leaderboard-prize-rules-postgres.py settles whole weeks on a
 * real server; this file keeps the wiring from being removed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const NAME = '20261231034954_union_leaderboard_prizes_go_to_real_players_across_the_top_t.sql';
const SQL = readFileSync(DIR + NAME, 'utf8');
const LATER = readdirSync(DIR)
  .filter((name) => name.endsWith('.sql') && name > NAME)
  .map((name) => [name, readFileSync(DIR + name, 'utf8')] as const);
const PAGE = readFileSync('src/pages/LeaderboardPage.tsx', 'utf8');

describe('a union leaderboard pays real players', () => {
  it('keeps the exception in one function, for a union board and future rounds only', () => {
    expect(SQL).toContain("SELECT p_period_start >= DATE '2027-01-03'");
    expect(SQL).toContain('c.id = p_club_id AND COALESCE(c.is_union, false)');
    // Horse status is read once in the whole migration: in the field of players who may win.
    expect(SQL.replace(/--.*$/gm, '').match(/\bis_horse\b/g)).toHaveLength(1);
    expect(readFileSync('CLAUDE.md', 'utf8')).toContain('### The one prize exception');
  });

  it('pays 500 chips across ten places', () => {
    const prizes = JSON.parse(/weekly_prizes := '(\[.*?\])'::jsonb/.exec(SQL)![1]);
    expect(prizes).toHaveLength(10);
    expect(prizes.reduce((sum: number, prize: { amount: number }) => sum + prize.amount, 0)).toBe(
      500
    );
  });

  it('credits the board named by the key, holds a review, tells the winner, retries every hour', () => {
    expect(SQL).toContain("IF p_idempotency_key LIKE 'leaderboard:%' THEN");
    expect(SQL).toContain('smarter_private.leaderboard_prize_under_review');
    expect(SQL).toContain('CREATE TRIGGER ca_notify_leaderboard_prize AFTER INSERT');
    expect(SQL).toContain('CREATE TRIGGER ca_leaderboard_payout_failed AFTER INSERT OR UPDATE');
    expect(SQL).toContain("cron.schedule('ca-leaderboard-payout-watch-hourly', '25 * * * *'");
  });

  it('refuses a later migration that drops any of it without saying so here', () => {
    const wiring: [RegExp, RegExp][] = [
      [/CREATE OR REPLACE FUNCTION public\.fn_payout_leaderboard\(/i, /leaderboard_prize_field/],
      [
        /CREATE OR REPLACE FUNCTION public\.fn_credit_player_wallet_once\(/i,
        /leaderboard_prize_wallet_club/,
      ],
    ];
    const broken = LATER.flatMap(([name, text]) =>
      wiring.filter(([owner, need]) => owner.test(text) && !need.test(text)).map(() => name)
    );
    expect(broken).toEqual([]);
    const removed = LATER.filter(([, text]) =>
      /(DROP TRIGGER[^;]*ca_(notify_leaderboard_prize|leaderboard_payout_failed)|cron\.unschedule\([^)]*ca-leaderboard)/i.test(
        text
      )
    ).map(([name]) => name);
    expect(removed).toEqual([]);
  });

  it('settles whole weeks on a real server for every migration', () => {
    const workflow = readFileSync('.github/workflows/weekly-close-hour-guard.yml', 'utf8');
    expect(workflow).toContain('python3 -B scripts/ci/test-leaderboard-prize-rules-postgres.py');
    expect(workflow).toContain('supabase/migrations/**');
  });

  it('never promises a prize by board rank on a union board, and never shows a UTC time', () => {
    expect(PAGE).toContain('prizePlaces.places.map((place) => [place.userId, place.amount])');
    expect(PAGE).toContain('<LeaderboardPrizeRules');
    expect(PAGE).not.toMatch(/>[^<{]*\b00:00 UTC\b[^<]*</);
    // A start date is a UTC date; printed raw it names the wrong day in Chicago.
    expect(PAGE).not.toMatch(/\{(?:settings|entry)\.\w+_effective_from\}/);
  });
});
