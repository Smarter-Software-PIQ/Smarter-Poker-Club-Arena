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
const body = /FUNCTION\s+public\.hub_my_games\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\1/i.exec(newest)![2];

describe('the World Hub strip opens on the club you play in', () => {
  it('never sorts by a date that stops at the join', () => {
    expect(body).not.toContain('last_active');
  });
  it('puts a pinned club first, then the last club played, then the newest joined', () => {
    const order = ["->> 'left'", "->> 'right'", 'played.last_played DESC', 'm.joined_at DESC'];
    const at = order.map((part) => body.indexOf(part));
    expect(at.every((index) => index > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
  it('reads a bounded number of seat records for one player', () => {
    expect(body).toMatch(
      /ca_seat_stack_exits e\s+WHERE e\.user_id = p_user_id ORDER BY e\.occurred_at DESC LIMIT 200/
    );
  });
});
