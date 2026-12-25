import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The World Hub offered the retired "Lightning Internal Pilot" as the owner's
// club because the reader checked clubs.status, which retirement leaves
// 'active'. Read the newest body of each reader, so a later replacement that
// drops the rule fails here.
const DIR = 'supabase/migrations';
const READERS = ['hub_my_games', 'fn_list_my_post_targets', 'fn_my_club_welcome_messages'];
const files = readdirSync(DIR)
  .filter((name) => /^\d{14}_.*\.sql$/.test(name))
  .sort()
  .reverse();

function newestBody(fn: string): string {
  const head = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${fn}\\s*\\(`, 'i');
  for (const name of files) {
    const sql = readFileSync(`${DIR}/${name}`, 'utf8');
    const at = sql.search(head);
    if (at < 0) continue;
    return /\bAS\s+(\$\w*\$)([\s\S]*?)\1/.exec(sql.slice(at))?.[2] ?? '';
  }
  return '';
}

describe('a retired club is never one of your clubs', () => {
  it.each(READERS)('%s requires a club that is not retired', (fn) => {
    const body = newestBody(fn);
    expect(body).toContain("c.lifecycle_status = 'active'");
    expect(body).toContain('c.retired_at IS NULL');
  });
});
