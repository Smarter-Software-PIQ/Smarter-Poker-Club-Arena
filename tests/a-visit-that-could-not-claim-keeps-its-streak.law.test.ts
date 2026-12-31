// December 30, 2026: only an Arena claim paid a club member, World Hub had no claim button,
// and 69 members who visited it lost their streak. The next day a shield was on sale for it.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const folder = 'supabase/migrations/';
const files = readdirSync(folder).sort();
const newest = (definition: string) => {
  const name = files
    .filter((f) => f.endsWith('.sql') && readFileSync(folder + f, 'utf8').includes(definition))
    .pop();
  const sql = readFileSync(folder + name, 'utf8');
  const start = sql.indexOf(definition);
  return sql.slice(start, sql.indexOf('$function$;', start));
};
const repair = readFileSync(
  folder + '20261231040952_a_visit_that_could_not_claim_keeps_its_streak.sql',
  'utf8'
);

describe('a visit that could not claim keeps its streak', () => {
  it('starts on the first affected date and closes by itself', () => {
    expect(repair).toContain("VALUES('2026-12-30','2026-12-31')");
    expect(repair).toContain('ends_on date NOT NULL');
  });
  it('is never the one missed date in seven, in any later version of these rules', () => {
    expect(newest('FUNCTION smarter_private.daily_v1_forgives(')).toContain(
      "(f.source<>'make_good' OR f.missed_on=d-1)"
    );
    expect(newest('FUNCTION smarter_private.daily_v1_shield_offer(')).toMatch(
      /max\(f\.missed_on\)[^;]*f\.source<>'make_good'/
    );
  });
  it('is shown as what it was, apart from VIP and shield dates', () => {
    const protection = newest('FUNCTION smarter_private.daily_v1_protection(');
    expect(protection).toContain("'covered'");
    expect(protection).toMatch(/'dates'[\s\S]*f\.source<>'make_good'/);
    const card = readFileSync('src/components/member-rewards/MemberRewardCard.tsx', 'utf8');
    expect(card).toContain('shield?.covered');
    expect(card).toContain('Could Not Claim In World Hub');
  });
  it('needs no scheduled job and touches no wallet', () => {
    expect(repair).toContain('AFTER INSERT ON smarter_private.daily_v1_days');
    expect(repair).not.toMatch(/cron\.|award_diamonds|deduct_diamonds|diamond_transactions/);
  });
  it('is exercised on a real PostgreSQL by the streak suite', () => {
    expect(readFileSync('scripts/ci/test-streak-protection-postgres.mjs', 'utf8')).toContain(
      './test-streak-make-good-postgres.mjs'
    );
  });
});
