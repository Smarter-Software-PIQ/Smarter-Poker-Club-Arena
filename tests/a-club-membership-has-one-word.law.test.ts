/**
 * LAW: A CLUB MEMBERSHIP HAS ONE WORD FOR A MEMBER IN GOOD STANDING (2027-01-01).
 *
 * 499 memberships said `approved`, an older word for `active`, and every function
 * that asked for `active` alone left those members out. The rows were changed, a
 * Horse and a person alike, and the table now refuses the word.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

const NAME = '20270102030635_a_club_membership_has_one_word_for_a_member';
const sql = readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8');
const verify = readFileSync(`scripts/dev/rehearsals/${NAME}.verify.sql`, 'utf8');
const part = (from: string, to: string) =>
  sql.slice(sql.indexOf(from), sql.indexOf(to, sql.indexOf(from)) + to.length);
const block = part('DO $one_word$', '$one_word$;');
const rule = part(
  'ALTER TABLE public.club_members ADD CONSTRAINT',
  'VALIDATE CONSTRAINT club_members_status_words;'
);

it('the rehearsal plays the statements the migration installs', () => {
  expect(block.length).toBeGreaterThan(1000);
  expect(verify).toContain(`$mig$${block}$mig$`);
  expect(verify).toContain(`$rule$${rule}$rule$`);
});

it('changes every such row, never by who holds it', () => {
  expect(block).toContain("SET status = 'active' WHERE status = 'approved';");
  expect(block).not.toMatch(/is_horse|is_bot/);
});

it('the table takes the five words in use and not the old one', () => {
  expect([...rule.matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual([
    'active',
    'pending',
    'suspended',
    'banned',
    'automatic',
  ]);
  const later = readdirSync('supabase/migrations').filter((f) => f > `${NAME}.sql`);
  for (const f of later)
    expect(readFileSync(`supabase/migrations/${f}`, 'utf8'), f).not.toMatch(
      /DROP CONSTRAINT (?:IF EXISTS )?club_members_status_words/i
    );
});
