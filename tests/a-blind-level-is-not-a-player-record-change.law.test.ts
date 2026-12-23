/**
 * LAW - A BLIND LEVEL IS NOT A PLAYER RECORD CHANGE (2026-12-22).
 *
 * Every level change published the record and wallet of every seated player while
 * it held the event's settlement lock. Nightly 35K could not save a hand for a minute.
 * docs/changelog/2026-12-22-a-blind-level-is-not-a-player-record-change.md
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const NAME = '20261223025218_a_blind_level_is_not_a_player_record_change.sql';

describe('a blind level is not a player record change', () => {
  it('no later migration writes the publish again without the rule', () => {
    const define =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_publish_member_record_context\s*\(/i;
    for (const file of readdirSync(DIR).filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > NAME)) {
      const body = readFileSync(join(DIR, file), 'utf8');
      if (define.test(body))
        expect(body, file).toContain('A BLIND LEVEL IS NOT A PLAYER RECORD CHANGE');
    }
  });

  it('a level change publishes nobody and every other change still does, on PostgreSQL', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-a-blind-level-is-not-a-player-record-change-postgres.py')],
      { encoding: 'utf8', timeout: 110_000 }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('blind level record: 13 named checks passed');
  }, 120_000);
});
