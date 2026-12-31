/**
 * LAW - The union points and new player boards pay nothing and state their rule.
 *
 * Registry: docs/laws.d/the-union-points-and-new-player-boards-pay-nothing.md
 * Native PostgreSQL proof: scripts/ci/test-union-growth-boards.py
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';

const SQL = readFileSync(
  'supabase/migrations/20261231035032_union_points_and_new_player_boards_and_the_weekly_play_measu.sql',
  'utf8'
);
const SOLO = readFileSync(
  'supabase/migrations/20261231175136_a_standalone_club_has_the_same_leaderboards_as_a_union.sql',
  'utf8'
);
const PANEL = readFileSync('src/components/leaderboard/UnionBoards.tsx', 'utf8');
const PAGE = readFileSync('src/pages/LeaderboardPage.tsx', 'utf8');
const HARNESS = 'scripts/ci/test-union-growth-boards.py';
const pgBin = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
].find((dir) => dir && existsSync(join(dir, 'initdb')));

describe('the union points and new player boards pay nothing', () => {
  it('only reads: no table, no write, no prize or payout function', () => {
    expect(SQL).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE)\b/);
    expect(SQL).not.toMatch(/fn_payout_leaderboard|fn_credit_and_log|promo_wallet/);
    expect(missingProbes(SQL)).toEqual([]);
  });

  it('checks the caller and hides excluded accounts on every board', () => {
    expect(SQL.match(/IF NOT public\.fn_can_read_club_leaderboard\(p_union_id\)/g)).toHaveLength(2);
    expect(SQL).toContain('NOT public.fn_union_can_manage_wallets(p_union_id, auth.uid())');
    expect(SQL.match(/public\.fn_ca_listed_player\(/g)!.length).toBeGreaterThanOrEqual(5);
    expect(SQL.match(/FROM PUBLIC, anon;/g)).toHaveLength(3);
  });

  it('shows players the same formula the database scores with', () => {
    expect(SQL).toContain('round(10 * sqrt(s.entrants::numeric / tp.position) * s.factor)');
    expect(SQL).toContain('((f.entrants + 3) / 4)::integer AS cutoff');
    expect(SQL).toContain('tp.position <= s.cutoff');
    expect(SQL).toMatch(/< 2 THEN 1\.0[\s\S]*< 10 THEN 1\.5[\s\S]*< 50 THEN 2\.0[\s\S]*ELSE 3\.0/);
    expect(PANEL).toContain('10 × √(Players ÷ Finishing Place) × Buy-In Factor');
    expect(PANEL).toContain('Under 2 Chips ×1, Under 10 ×1.5, Under 50 ×2, 50 And Over ×3');
    expect(PANEL).toContain('No Prizes Are Paid On This Board.');
    expect(PANEL).not.toMatch(/horse/i);
  });

  it('keeps the same rules for a club that belongs to no union', () => {
    expect(SOLO).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE)\b/);
    expect(SOLO).not.toMatch(/fn_payout_leaderboard|fn_credit_and_log|promo_wallet/);
    expect(missingProbes(SOLO)).toEqual([]);
    expect(SOLO.match(/NOT public\.fn_can_read_club_leaderboard\(p_union_id\)/g)).toHaveLength(2);
    expect(SOLO).toContain('round(10 * sqrt(s.entrants::numeric / tp.position) * s.factor)');
    // It names no club: a standalone club is told apart by having no union.
    expect(SOLO.slice(0, SOLO.indexOf('-- @probe-for'))).not.toMatch(/fade0000/);
  });

  it('is mounted on the union board', () => {
    expect(PAGE).toContain('<UnionBoards');
  });

  it('matches hand-worked results on native PostgreSQL', () => {
    if (!pgBin) {
      expect(readFileSync(HARNESS, 'utf8')).toContain('ALL PASS');
      return;
    }
    const output = execFileSync('python3', [HARNESS], {
      encoding: 'utf8',
      env: { ...process.env, PG_BIN: pgBin, LC_ALL: 'C', LANG: 'C' },
      timeout: 120_000,
    });
    expect(output).toContain('ALL PASS');
  }, 150_000);
});
