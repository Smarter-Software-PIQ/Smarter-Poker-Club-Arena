import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The World Hub strip named the newest club a player joined, because it sorted
// by club_members.last_active, which nothing updates after the join. Read the
// newest body, so a later replacement that goes back to it fails here.
const DIR = 'supabase/migrations';
const newest = readdirSync(DIR)
  .filter((name) => /^\d{14}_.*\.sql$/.test(name))
  .sort()
  .reverse()
  .map((name) => readFileSync(`${DIR}/${name}`, 'utf8'))
  .find((sql) => /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.hub_my_games\s*\(/i.test(sql))!;
const body = /FUNCTION\s+public\.hub_my_games\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\1/i.exec(
  newest
)![2];

describe('the World Hub strip opens on the club you play in', () => {
  it('never sorts by a date that stops at the join', () => {
    expect(body).not.toContain('last_active');
  });
  it('opens on the last club played, then the newest joined', () => {
    expect(body).toMatch(
      /ORDER BY\s+played\.last_played DESC NULLS LAST, m\.joined_at DESC NULLS LAST, c\.id\) AS place/
    );
    expect(body).toMatch(/mine AS MATERIALIZED \(\s+SELECT id, name FROM my_clubs WHERE place = 1/);
  });
  it('counts only clubs the player belongs to, and asks each table for its seats once', () => {
    expect(body).toMatch(/SELECT c\.id FROM my_clubs c LEFT JOIN pref ON true/);
    expect(body).toMatch(/FROM \(SELECT DISTINCT id FROM games\) g CROSS JOIN LATERAL/);
    expect(body.match(/fn_cash_game_open_seats/g)).toHaveLength(1);
  });
  it('shows a tournament the player is still in and never one they are out of', () => {
    expect(body).toMatch(
      /tp\.user_id = p_user_id AND tp\.status IN \('registered','playing'\)\s+AND t\.status IN \('REGISTERING','RUNNING'\)/
    );
  });
  it('counts a cash out request only for its agent or for the management of that club', () => {
    expect(body).toMatch(
      /cr\.status = 'pending'\s+WHERE cr\.agent_id = p_user_id OR c\.role IN \('owner','co_owner','admin'\)/
    );
  });
  it('reads a bounded number of seat records for one player', () => {
    expect(body).toMatch(
      /ca_seat_stack_exits e\s+WHERE e\.user_id = p_user_id ORDER BY e\.occurred_at DESC LIMIT 200/
    );
  });
});
