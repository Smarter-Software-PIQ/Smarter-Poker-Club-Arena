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
  // Any file that writes the function, however it does it, so a patch made
  // without a full CREATE is not skipped over in favour of an older body.
  .find((sql) =>
    /@replaces-md5:\s*public\.hub_my_games\(|FUNCTION\s+"?(?:public"?\.)?"?hub_my_games"?\s*\(/i.test(
      sql
    )
  )!;
const body = /FUNCTION\s+public\.hub_my_games\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\1/i.exec(
  newest
)![2];

describe('the World Hub strip opens on the club you play in', () => {
  it('never sorts by a date that stops at the join', () => {
    expect(body).not.toContain('last_active');
  });
  it('counts the seat held now and the last tournament as play, not only seats that ended', () => {
    expect(body).toMatch(
      /SELECT s\.club_id, statement_timestamp\(\) FROM public\.table_seats s\s+WHERE s\.user_id = p_user_id AND s\.left_at IS NULL/
    );
    // Per club still joined: one newest entry overall may be from a club since left.
    expect(body).toMatch(
      /SELECT tp\.club_id, max\(tp\.registered_at\)[\s\S]*?tp\.club_id IN \(SELECT m\.club_id FROM public\.club_members m\s+WHERE m\.user_id = p_user_id AND m\.membership_lifecycle_status = 'active'\)\s+GROUP BY tp\.club_id/
    );
  });
  it('counts a game that names both its club and its union once', () => {
    const games = /games AS MATERIALIZED \(([\s\S]*?)\), open_tables/.exec(body)![1];
    expect(games).toMatch(/\bUNION\b(?!\s+ALL)/);
    expect(games).not.toMatch(/UNION\s+ALL/);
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
      /tp\.user_id = p_user_id AND tp\.status IN \('registered','playing'\)\s+AND \(t\.status IN \('RUNNING','BAGGED'\)\s+OR \(t\.status = 'REGISTERING'/
    );
    // Late entry keeps an event at REGISTERING while it is being played.
    expect(body).toMatch(/t\.status = 'RUNNING' OR tp\.status = 'playing'\) AS live/);
  });
  it('counts a cash out request only for its agent or for the management of that club', () => {
    // The decision card's rule (fn_notice_cashout_card): management, or an agent over
    // that player while the request is neither sent up nor for promo-only chips.
    expect(body).toMatch(
      /c\.role IN \('owner','co_owner','admin'\) OR \(\s+public\.fn_club_cashier_can_transact\(cr\.club_id, p_user_id, cr\.player_id\)\s+AND NOT EXISTS \(SELECT 1 FROM public\.club_cashout_escalations x WHERE x\.cashout_id = cr\.id\)\s+AND NOT public\.fn_ca_is_promo_only_player/
    );
    expect(body).toContain('cr.player_id <> p_user_id');
  });
  it('counts the cash outs of the one club the box opens', () => {
    expect(body).toMatch(
      /SELECT club_id, count\(\*\) FILTER \(WHERE mine\) AS to_me, count\(\*\) AS waiting\s+FROM pending GROUP BY club_id/
    );
    expect(body).toMatch(/FROM requests_club c LEFT JOIN requests r ON r\.club_id = c\.id/);
  });
  it('says who manages, and the agent screen opens on the queue the Hub links to', () => {
    expect(body).toContain("'staff', c.staff");
    const dashboard = readFileSync('src/pages/AgentDashboardPage.tsx', 'utf8');
    expect(dashboard).toMatch(
      /searchParams\.get\('tab'\) === 'cashouts' \? 'cashouts' : 'overview'/
    );
  });
  it('reads a bounded number of seat records for one player', () => {
    expect(body).toMatch(
      /ca_seat_stack_exits e\s+WHERE e\.user_id = p_user_id ORDER BY e\.occurred_at DESC LIMIT 200/
    );
  });
});
