import { expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

/**
 * LAW: A DISABLED TOURNAMENT TRIGGER SAYS WHY IT IS OFF (2027-01-02).
 *
 * Six guards on public.tournaments sat disabled for four months, waiting for a file that was never installed. Five of
 * them would now refuse every ordinary finish, and nothing on the trigger said so. Each one carries a comment now. A
 * migration that switches one on must first say what changed, and one that disables another says why in the same file.
 *
 * Registry: docs/laws.d/a-disabled-tournament-trigger-says-why-it-is-off.md
 */
const SAID = [
  'aa_guard_tournament_completing_claim',
  'aaa_guard_atomic_satellite_completion',
  'zzzz_tournaments_atomic_place_completion_guard',
  'zzzzz_tournaments_atomic_final_table_deal_completion_guard',
  'zzzzzz_tournaments_financial_certificate',
  'zzzz_tournament_pool_finalization_window_guard',
];
const plain = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');
const corpus = migrationCorpus();
const comments = corpus.find((m) =>
  m.name.endsWith('_a_disabled_tournament_trigger_says_why_it_is_off.sql')
)!;

it('each carries its reason', () => {
  const all = corpus
    .map((m) => (SAID.some((t) => m.sql.includes(t)) ? plain(m.sql) : ''))
    .join(' ');
  for (const trigger of SAID)
    expect(all, trigger).toMatch(
      new RegExp(`COMMENT ON TRIGGER ${trigger} ON public\\.tournaments IS '[^']*Keep DISABLED`)
    );
});

it('a later migration that switches a tournament trigger on or off says why on the trigger', () => {
  for (const later of corpus.filter((m) => m.name > comments.name)) {
    const sql = plain(later.sql);
    for (const [, trigger] of sql.matchAll(
      /ALTER TABLE (?:ONLY )?(?:public\.)?tournaments (?:ENABLE|DISABLE) (?:ALWAYS |REPLICA )?TRIGGER (\w+)/gi
    ))
      expect(sql, `${later.name} ${trigger}`).toContain(
        `COMMENT ON TRIGGER ${trigger} ON public.tournaments`
      );
  }
});
