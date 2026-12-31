/**
 * A PERSONAL MISSION IS CHECKED BY THE SERVER, AND A PICKED DRILL HAS A MEASURED REASON.
 *
 * The behaviour is proved on PostgreSQL by scripts/ci/test-personal-missions-postgres.mjs. This pins what that
 * suite cannot see: the two repositories of the leak rules (the Smarter HUD's table and the SQL that picks a
 * drill) stay one set of numbers, and every mission and drill the server can name is one the page can draw.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { LEAK_RULES } from '../src/services/playerHud/leaks/detectLeaks';
import { campaigns } from '../src/components/member-rewards/missionDrills';

const dir = 'supabase/migrations/';
const named = (what: string) =>
  readFileSync(
    dir +
      readdirSync(dir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .reverse()
        .find((f) =>
          new RegExp('CREATE (OR REPLACE )?FUNCTION smarter_private\\.' + what + '\\(').test(
            readFileSync(dir + f, 'utf8')
          )
        )!,
    'utf8'
  );

it('picks a drill by the Smarter HUD’s own middles, margins and samples', () => {
  const sql = named('reward_brief_from_hands');
  const rows = [
    ...sql.matchAll(
      /\('(\w+)','([a-z]+-\d{3})',s\.\w+,s\.\w+,([\d.]+),[^,]+,\(.*?\)\/([\d.]+),(\d+)\)/g
    ),
  ];
  expect(rows.map((r) => r[1]).sort()).toEqual([
    'foldToThreeBetHigh',
    'passivePreflop',
    'showdownHigh',
    'showdownLow',
    'threeBetLow',
    'vpipHigh',
  ]);
  for (const [, id, game, typical, line, needs] of rows) {
    const rule = LEAK_RULES.find((r) => r.id === id)!;
    expect(Number(typical), id).toBe(rule.mid.nlh);
    expect(Number(line), id).toBe(rule.against?.gap.nlh ?? rule.margin);
    expect(Number(needs), id).toBe(rule.minOpportunities);
    expect(
      campaigns.some((c) => c.id === game),
      game
    ).toBe(true);
  }
  expect(sql).toContain('s.hands>=300');
});

it('never sends the right answer to the page', () => {
  expect(named('reward_tasks')).toContain("(b.personal->'steps'->step)-'answer'");
  expect(named('reward_step')).toContain("RETURN 'incorrect_answer'");
});

it('draws every activity the server can offer', () => {
  const page = readFileSync('src/components/member-rewards/MissionBoard.tsx', 'utf8');
  const allowed = named('reward_brief_from_hands').match(
    /reward_practice_activity_check CHECK \(activity IN \(([^)]+)\)\)/
  )![1];
  for (const [, activity] of allowed.matchAll(/'(\w+)'/g))
    expect(page, activity).toMatch(new RegExp('\\b' + activity + ': \\{'));
});
