import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

/**
 * LAW: THE RANK RECOUNT IS NOT A BROWSER DOOR (2027-01-02).
 *
 * recalculate_leaderboard_ranks writes promotion_leaderboards without asking who is calling. It stayed open to every
 * signed-in player because one browser method named it, and that method had no caller. Nothing in the browser calls it
 * now, and no later migration may open it again.
 *
 * Registry: docs/laws.d/the-rank-recount-is-not-a-browser-door.md
 */
const NAME = 'recalculate_leaderboard_ranks';
const plain = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
const corpus = migrationCorpus();
const closing = corpus.find((m) => m.name.endsWith('_the_rank_recount_is_not_a_browser_door.sql'))!;

it('the browser does not call it', () => {
  let found = '';
  try {
    found = execFileSync('git', ['grep', '-l', NAME, '--', 'src'], { encoding: 'utf8' });
  } catch (error) {
    // git grep answers 1 for no match; anything else is an unread tree, not a pass.
    expect((error as { status?: number }).status).toBe(1);
  }
  expect(found).toBe('');
});

it('it is closed to every browser role', () => {
  expect(plain(closing.sql)).toContain(
    `REVOKE ALL ON FUNCTION public.${NAME}(uuid) FROM PUBLIC, anon, authenticated;`
  );
});

it('no later migration opens it, or creates it again and leaves it open', () => {
  for (const later of corpus.filter((m) => m.name > closing.name && m.sql.includes(NAME))) {
    const sql = plain(later.sql);
    const grants = [...sql.matchAll(/GRANT [^;]*;/gi)].map((m) => m[0]);
    for (const grant of grants.filter((g) => g.includes(NAME)))
      expect(grant, later.name).not.toMatch(/\bTO\b[^;]*\b(PUBLIC|anon|authenticated)\b/i);
    if (/DROP FUNCTION[^;]*recalculate_leaderboard_ranks/i.test(sql) && /CREATE/i.test(sql))
      expect(sql, `${later.name} creates it again with PUBLIC execute`).toMatch(
        /REVOKE ALL ON FUNCTION public\.recalculate_leaderboard_ranks\([^)]*\) FROM PUBLIC, anon, authenticated/i
      );
  }
});
